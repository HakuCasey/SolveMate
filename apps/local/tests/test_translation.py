import asyncio
import json
from types import SimpleNamespace
from unittest.mock import Mock

import httpx2
import pytest
from fastapi import Request
from fastapi.testclient import TestClient
from test_service import HEADERS

from solvemate_local import translation
from solvemate_local.main import create_app

REQUEST = {
    "text": "Uniform convergence preserves continuity.",
    "sourceLanguage": "auto",
    "targetLanguage": "zh",
    "mode": "ordinary",
}


def provider_response(text, finish="stop"):
    return httpx2.Response(
        200, json={"choices": [{"finish_reason": finish, "message": {"content": text}}]}
    )


def mock_upstream(monkeypatch, handler):
    client = httpx2.AsyncClient
    monkeypatch.setattr(
        translation.httpx2,
        "AsyncClient",
        lambda **options: client(transport=httpx2.MockTransport(handler), **options),
    )


def test_translation_uses_only_the_requested_text_and_model(tmp_path, monkeypatch):
    payloads = []

    def upstream(request):
        assert str(request.url) == translation.ENDPOINT
        payloads.append(json.loads(request.content))
        return provider_response("译文")

    mock_upstream(monkeypatch, upstream)
    with TestClient(create_app(user_directory=tmp_path), headers=HEADERS) as client:
        for changes in ({}, {"mode": "professional", "sourceLanguage": "en"}):
            response = client.post("/local-api/v1/translations", json=REQUEST | changes)
            assert response.status_code == 200
            assert response.json() == {"text": "译文"}
        for invalid in (
            {"text": "  "},
            {"text": "x" * 4001},
            {"targetLanguage": "auto"},
            {"sourceLanguage": "ko"},
            {"targetLanguage": "es"},
        ):
            response = client.post("/local-api/v1/translations", json=REQUEST | invalid)
            assert response.status_code == 422
    assert [item["model"] for item in payloads] == [
        "Index-Translate-2B",
        "Index-Translate-35B-A3B",
    ]
    assert all(item["stream"] is False for item in payloads)
    assert "以下文本翻译成简体中文" in payloads[0]["messages"][0]["content"]
    assert "以下英语文本翻译成简体中文" in payloads[1]["messages"][0]["content"]
    assert all(
        item["messages"][0]["content"].endswith(REQUEST["text"]) for item in payloads
    )


@pytest.mark.parametrize(
    ("failure", "status", "code", "message"),
    [
        (429, 429, "translation_rate_limited", "稍后再试"),
        (412, 502, "translation_access_denied", "拒绝访问"),
        (503, 502, "translation_upstream_error", "无法响应"),
        ("network", 502, "translation_network_error", "检查网络"),
        ("timeout", 504, "translation_timeout", "超时"),
        ("truncated", 502, "translation_truncated", "缩短"),
        ("empty", 502, "translation_invalid_response", "有效译文"),
    ],
)
def test_translation_reports_failures_without_an_automatic_retry(
    tmp_path, monkeypatch, failure, status, code, message
):
    count = 0

    def upstream(request):
        nonlocal count
        count += 1
        if count == 2:
            return provider_response("重试后的译文")
        if isinstance(failure, int):
            return httpx2.Response(failure)
        if failure == "network":
            raise httpx2.ConnectError("test connection", request=request)
        if failure == "timeout":
            raise httpx2.ReadTimeout("test timeout", request=request)
        if failure == "truncated":
            return provider_response("不完整", "length")
        return provider_response("")

    mock_upstream(monkeypatch, upstream)
    with TestClient(create_app(user_directory=tmp_path), headers=HEADERS) as client:
        response = client.post("/local-api/v1/translations", json=REQUEST)
        report = client.get("/local-api/v1/user/diagnostics").json()
        assert count == 1
        retry = client.post("/local-api/v1/translations", json=REQUEST)
        after_retry = client.get("/local-api/v1/user/diagnostics").json()
    assert response.status_code == status
    assert response.json()["code"] == code
    assert message in response.json()["detail"]
    errors = [row for row in report["errors"] if row["action"] == "translate_selection"]
    assert len(errors) == 1
    assert errors[0]["code"] == code
    assert errors[0]["upstreamStatus"] == (
        failure if isinstance(failure, int) else None
    )
    assert REQUEST["text"] not in json.dumps(errors)
    assert retry.json() == {"text": "重试后的译文"}
    assert after_retry["errors"] == report["errors"]
    assert count == 2


def test_same_inflight_translation_survives_one_waiter_closing(monkeypatch):
    async def run():
        gate = asyncio.Event()
        count = 0

        async def upstream(body):
            nonlocal count
            count += 1
            await gate.wait()
            return "译文"

        monkeypatch.setattr(translation, "_request_translation", upstream)
        service = translation.Translations()
        diagnostics = Mock()
        body = translation.TranslationInput(**REQUEST)
        first = asyncio.create_task(service.translate(body, diagnostics))
        await asyncio.sleep(0)
        second = asyncio.create_task(service.translate(body, diagnostics))
        await asyncio.sleep(0)
        first.cancel()
        with pytest.raises(asyncio.CancelledError):
            await first
        gate.set()
        assert await second == "译文"
        assert count == 1
        assert await service.translate(body, diagnostics) == "译文"
        assert count == 2

    asyncio.run(run())


def test_last_disconnected_waiter_cancels_upstream_without_logging_a_failure(
    monkeypatch,
):
    async def run():
        entered, disconnected, closed = (asyncio.Event() for _ in range(3))

        async def upstream(body):
            entered.set()
            try:
                await asyncio.Future()
            finally:
                closed.set()

        async def receive():
            await disconnected.wait()
            return {"type": "http.disconnect"}

        monkeypatch.setattr(translation, "_request_translation", upstream)
        diagnostics = Mock()
        request = Request(
            {
                "type": "http",
                "app": SimpleNamespace(
                    state=SimpleNamespace(
                        translations=translation.Translations(), diagnostics=diagnostics
                    )
                ),
            },
            receive,
        )
        route = asyncio.create_task(
            translation.translate_selection(
                translation.TranslationInput(**REQUEST), request
            )
        )
        await entered.wait()
        disconnected.set()
        assert (await route).status_code == 499
        assert closed.is_set()
        diagnostics.record.assert_not_called()

    asyncio.run(asyncio.wait_for(run(), timeout=2))


def test_total_timeout_closes_a_stalled_response_body(tmp_path, monkeypatch):
    class StalledBody(httpx2.AsyncByteStream):
        closed = False

        async def __aiter__(self):
            yield b"{"
            await asyncio.Future()

        async def aclose(self):
            self.closed = True

    stream = StalledBody()
    mock_upstream(monkeypatch, lambda _: httpx2.Response(200, stream=stream))
    monkeypatch.setattr(translation, "TOTAL_TIMEOUT", 0.05)
    with TestClient(create_app(user_directory=tmp_path), headers=HEADERS) as client:
        response = client.post("/local-api/v1/translations", json=REQUEST)
    assert response.status_code == 504
    assert stream.closed
