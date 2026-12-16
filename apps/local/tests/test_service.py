import asyncio
import io
import sys
from time import sleep
from types import SimpleNamespace
from typing import ClassVar
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfWriter

from solvemate_local.acp import ConnectionError, launch_spec, safe_error
from solvemate_local.adapters import AdapterRegistry
from solvemate_local.adapters.base import acp_update
from solvemate_local.adapters.dsh import DshAcpAdapter as DshAdapter
from solvemate_local.adapters.hermes import HermesAdapter
from solvemate_local.main import create_app
from solvemate_local.store import Store

HEADERS = {"origin": "http://127.0.0.1:4173", "x-solvemate-client": "web"}
MODELS = [
    {
        "id": "model",
        "type": "select",
        "name": "Model",
        "currentValue": "opaque-model-a",
        "options": [
            {
                "group": "vendor",
                "name": "Test provider",
                "options": [
                    {"value": "opaque-model-a", "name": "Model A"},
                    {"value": "opaque-model-b", "name": "Model B"},
                ],
            }
        ],
    },
    {
        "id": "reasoning_effort",
        "type": "select",
        "name": "Reasoning",
        "currentValue": "off",
        "options": [{"value": "off", "name": "Off"}],
    },
]


class FakeAcp:
    calls: ClassVar[list] = []
    sessions: ClassVar[set] = set()

    def __init__(
        self,
        executable,
        workspace,
        on_update=None,
        on_permission=None,
        *,
        harness_home=None,
    ):
        self.executable, self.workspace = executable, workspace
        self.on_update, self.on_permission = on_update, on_permission
        self.process = SimpleNamespace(returncode=None)
        self.capabilities = {"sessionCapabilities": {"resume": {}}}
        self.waiters = {}

    def is_running(self):
        return self.process.returncode is None

    async def start(self):
        return {"protocolVersion": 1, "agentCapabilities": self.capabilities}

    async def call(self, method, params, timeout=40):
        self.calls.append((method, params))
        if method == "session/new":
            sid = str(uuid4())
            self.sessions.add(sid)
            return {"sessionId": sid, "configOptions": MODELS}
        if method == "session/resume":
            if params["sessionId"] not in self.sessions:
                raise ConnectionError(
                    "Harness 返回错误：session is not resumable: "
                    + params["sessionId"],
                    "harness_error",
                )
            return {"configOptions": MODELS}
        if method == "session/set_config_option":
            return {"configOptions": MODELS}
        if method == "session/prompt":
            sid = params["sessionId"]
            text = params["prompt"][0]["text"]
            self.emit(sid, "partial ")
            if "permission-test" in text:
                decision = await self.on_permission(
                    {
                        "sessionId": sid,
                        "toolCall": {"title": "Read one course file"},
                        "options": [
                            {"optionId": "once", "name": "Allow", "kind": "allow_once"},
                            {"optionId": "no", "name": "Reject", "kind": "reject_once"},
                            {
                                "optionId": "always",
                                "name": "Always",
                                "kind": "allow_always",
                            },
                        ],
                    }
                )
                self.emit(sid, decision["outcome"].get("optionId", "cancelled"))
            if "wait-test" in text:
                self.waiters[sid] = asyncio.Event()
                await self.waiters[sid].wait()
                return {"stopReason": "cancelled"}
            await asyncio.sleep(0.02)
            self.emit(sid, "answer")
            return {"stopReason": "end_turn"}
        return {}

    def emit(self, sid, text):
        if self.on_update:
            self.on_update(
                {
                    "sessionId": sid,
                    "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": {"type": "text", "text": text},
                    },
                }
            )

    async def notify(self, method, params):
        self.calls.append((method, params))
        if params.get("sessionId") in self.waiters:
            self.waiters[params["sessionId"]].set()

    async def close(self):
        self.process.returncode = 0
        for event in self.waiters.values():
            event.set()


@pytest.fixture(autouse=True)
def reset_fake(monkeypatch, tmp_path):
    monkeypatch.setenv("DSH_HOME", str(tmp_path / "harness"))
    FakeAcp.calls = []
    FakeAcp.sessions = set()


def connect(client):
    detected = client.post(
        "/local-api/v1/detect", json={"executablePath": sys.executable}
    )
    assert detected.status_code == 200, detected.text
    response = client.put(
        "/local-api/v1/settings",
        json={
            "executablePath": sys.executable,
            "model": "opaque-model-a",
            "reasoningEffort": "off",
        },
    )
    assert response.status_code == 200, response.text
    return response.json()


def payload(text="hello", conversation_id=None):
    return {
        "id": str(uuid4()),
        "conversationId": conversation_id or str(uuid4()),
        "userMessageId": str(uuid4()),
        "text": text,
        "teacher": {
            "id": "teacher",
            "name": "C 语言教师",
            "prompt": "Explain carefully.",
            "icon": "bot",
        },
    }


def settled(client, ident):
    for _ in range(150):
        value = client.get("/local-api/v1/turns/" + ident).json()
        if value["status"] != "running":
            return value
        sleep(0.01)
    pytest.fail("AI turn did not settle.")


class FakeDshAdapter(DshAdapter):
    async def probe_options(self, process, model):
        # 模拟模型目录，不为连接检测创建原生会话或启动真实目录进程。
        return self.describe({"configOptions": MODELS})


def fake_registry(hermes_factory=None, dsh_factory=FakeAcp):
    adapters = [FakeDshAdapter(dsh_factory)]
    if hermes_factory:
        adapters.append(HermesAdapter(hermes_factory))
    return AdapterRegistry(adapters)


def client_for(path):
    return TestClient(create_app(path, registry=fake_registry()), headers=HEADERS)


def test_detection_does_not_invoke_model_and_settings_use_opaque_values(tmp_path):
    with client_for(tmp_path) as client:
        settings = connect(client)
        assert settings["config"]["model"] == "opaque-model-a"
        assert settings["detection"]["models"][1]["name"] == "Model B"
        assert not any(method == "session/prompt" for method, _ in FakeAcp.calls)
        failed = client.put(
            "/local-api/v1/settings",
            json={"executablePath": sys.executable, "model": "invented-model"},
        )
        assert failed.status_code == 422
        assert (
            client.get("/local-api/v1/settings").json()["config"] == settings["config"]
        )
        assert (
            client.request("DELETE", "/local-api/v1/settings", json={}).json()["config"]
            is None
        )


def test_real_text_reference_teacher_and_custom_model_are_sent(tmp_path):
    with client_for(tmp_path) as client:
        connect(client)
        body = payload("为什么这段代码输出 2.0？\n```c\ndouble b = 5 / 2;\n```")
        body["model"] = "opaque-model-b"
        body["reference"] = {
            "title": "C chapter",
            "content": "double b = a / 2;",
            "selection": {
                "courseId": "c-language",
                "kind": "textbooks",
                "itemId": "CB001",
                "version": "example-1",
                "pageNumber": 2,
            },
        }
        body["history"] = [{"role": "user", "content": "Earlier question"}]
        assert client.post("/local-api/v1/turns", json=body).status_code == 202
        result = settled(client, body["id"])
        assert result["status"] == "completed"
        assert result["content"] == "partial answer"
        assert result["model"] == "opaque-model-b"
        prompt = next(
            params["prompt"][0]["text"]
            for method, params in FakeAcp.calls
            if method == "session/prompt"
        )
        assert f"【用户消息】\n{body['text']}" in prompt
        assert prompt.count(body["text"]) == 1
        assert all(
            part in prompt
            for part in [
                "C 语言教师",
                "Explain carefully.",
                "double b = a / 2;",
                "Earlier question",
            ]
        )


def test_request_id_deduplicates_and_parallel_turn_in_same_session_is_rejected(
    tmp_path,
):
    with client_for(tmp_path) as client:
        connect(client)
        body = payload("wait-test")
        client.post("/local-api/v1/turns", json=body)
        assert client.post("/local-api/v1/turns", json=body).status_code == 202
        assert (
            client.post(
                "/local-api/v1/turns", json={**body, "text": "different"}
            ).status_code
            == 409
        )
        assert (
            client.post(
                "/local-api/v1/turns", json=payload("second", body["conversationId"])
            ).status_code
            == 409
        )
        assert (
            client.put(
                "/local-api/v1/settings",
                json={"executablePath": sys.executable, "model": "opaque-model-a"},
            ).status_code
            == 409
        )
        client.post(f"/local-api/v1/turns/{body['id']}/cancel", json={})
        result = settled(client, body["id"])
        assert result["status"] == "cancelled"
        assert sum(method == "session/prompt" for method, _ in FakeAcp.calls) <= 1


def test_resume_after_service_restart_uses_same_external_session_without_replaying_history(
    tmp_path,
):
    body = payload()
    with client_for(tmp_path) as client:
        connect(client)
        client.post("/local-api/v1/turns", json=body)
        first = settled(client, body["id"])
    with client_for(tmp_path) as client:
        follow = payload("follow-up", body["conversationId"])
        follow["history"] = [{"role": "user", "content": "DO_NOT_REPLAY"}]
        client.post("/local-api/v1/turns", json=follow)
        second = settled(client, follow["id"])
        assert second["externalSessionId"] == first["externalSessionId"]
        assert any(method == "session/resume" for method, _ in FakeAcp.calls)
        prompt = [
            params["prompt"][0]["text"]
            for method, params in FakeAcp.calls
            if method == "session/prompt"
        ][-1]
        assert f"【用户消息】\n{follow['text']}" in prompt
        assert "DO_NOT_REPLAY" not in prompt


def test_permission_requires_explicit_one_shot_choice(tmp_path):
    with client_for(tmp_path) as client:
        connect(client)
        body = payload("permission-test")
        client.post("/local-api/v1/turns", json=body)
        for _ in range(100):
            turn = client.get("/local-api/v1/turns/" + body["id"]).json()
            if turn["permissions"]:
                break
            sleep(0.01)
        permission = turn["permissions"][0]
        assert [option["optionId"] for option in permission["options"]] == [
            "once",
            "no",
        ]
        endpoint = f"/local-api/v1/turns/{body['id']}/permission"
        assert (
            client.post(
                endpoint, json={"requestId": permission["id"], "optionId": "always"}
            ).status_code
            == 422
        )
        assert (
            client.post(
                endpoint, json={"requestId": permission["id"], "optionId": "once"}
            ).status_code
            == 200
        )
        assert "once" in settled(client, body["id"])["content"]


@pytest.mark.parametrize(
    "headers",
    [
        {"origin": "https://untrusted.example", "x-solvemate-client": "web"},
        {"origin": "http://127.0.0.1:4173"},
        {"x-solvemate-client": "web"},
        {
            "origin": "http://127.0.0.1:4173",
            "x-solvemate-client": "web",
            "host": "attacker.example",
        },
    ],
)
def test_untrusted_requests_cannot_start_a_program(tmp_path, headers):
    with client_for(tmp_path) as client:
        client.headers.clear()
        response = client.post(
            "/local-api/v1/detect",
            headers=headers,
            json={"executablePath": sys.executable},
        )
        assert response.status_code == 403
        assert not FakeAcp.calls


@pytest.mark.parametrize("watching", [False, True])
def test_interrupted_runs_are_preserved_on_restart(tmp_path, watching):
    store = Store(tmp_path)
    execution = store.start_turn(
        {
            "id": "run",
            "conversationId": "chat",
            "waitingForProgress": True,
            "status": "running",
            "content": "partial",
            "permissions": [],
            "text": "旧问题",
            "teacher": {"id": "teacher", "name": "教师", "prompt": ""},
            "model": "old-model",
            "startedAt": 1,
            "userMessageId": "user",
            "assistantMessageId": "answer",
            "error": "",
            "tools": [],
        }
    )
    if watching:
        observer = Store(tmp_path)
        assert observer.current_turn("run")["status"] == "running"
    store.close()
    execution.release()
    if watching:
        recovered = observer.current_turn("run")
        assert recovered["status"] == "interrupted"
        observer.close()
    store = Store(tmp_path)
    if watching:
        assert store.current_turn("run") == recovered
    assert store.turn("run")["status"] == "interrupted"
    assert store.turn("run")["content"] == "partial"
    assert store.turn("run")["phase"] == "finished"
    assert not store.turn("run").get("waitingForProgress")
    store.close()


def test_windows_desktop_launcher_handles_spaces_and_unicode_without_shell(tmp_path):
    root = tmp_path / "程序 空格"
    root.mkdir()
    exe = root / "DeepSeek Harness.exe"
    exe.touch()
    (root / "resources").mkdir()
    (root / "resources/app.asar").touch()
    argv, env = launch_spec(str(exe), "acp", platform="win32")
    assert argv[0] == str(exe)
    assert argv[-1] == "acp"
    assert argv[1] == "--expose-internals"
    assert env["ELECTRON_RUN_AS_NODE"] == "1"
    assert "cmd.exe" not in argv
    wrapper = root / "resources/runtime/cli/bin/dsh.cmd"
    wrapper.parent.mkdir(parents=True)
    wrapper.touch()
    assert launch_spec(str(wrapper), "--version", platform="win32")[0][0] == str(exe)
    (root / "resources/app.asar").unlink()
    with pytest.raises(ConnectionError) as missing:
        launch_spec(str(exe), "acp", platform="win32")
    assert missing.value.code == "runtime_missing"


def test_errors_redact_credentials():
    value = safe_error(
        "token=private-value api_key=secret-value Bearer hidden-value sk-secret-key"
    )
    assert all(
        secret not in value
        for secret in ["private-value", "secret-value", "hidden-value", "sk-secret-key"]
    )


def test_missing_external_session_is_reported_without_replacing_binding(tmp_path):
    body = payload()
    with client_for(tmp_path) as client:
        connect(client)
        client.post("/local-api/v1/turns", json=body)
        first = settled(client, body["id"])
    FakeAcp.sessions.clear()
    new_calls = len(FakeAcp.calls)
    with client_for(tmp_path) as client:
        follow = payload("follow-up", body["conversationId"])
        client.post("/local-api/v1/turns", json=follow)
        result = settled(client, follow["id"])
        assert result["status"] == "failed"
        assert result["errorCode"] == "session_missing"
        assert result["error"] == "第三方 Harness 中的会话无法匹配。"
        errors = client.get("/local-api/v1/user/diagnostics").json()["errors"]
        entry = next(error for error in errors if error.get("turnId") == follow["id"])
        assert (entry["action"], entry["code"]) == ("generate_reply", "session_missing")
        assert "follow-up" not in str(entry)
        assert not any(
            method == "session/new" for method, _ in FakeAcp.calls[new_calls:]
        )
        assert (
            client.get(
                "/local-api/v1/conversations/" + body["conversationId"] + "/turns"
            ).json()[0]["externalSessionId"]
            == first["externalSessionId"]
        )


def test_cancel_keeps_received_text(tmp_path):
    with client_for(tmp_path) as client:
        connect(client)
        body = payload("wait-test")
        client.post("/local-api/v1/turns", json=body)
        for _ in range(100):
            turn = client.get("/local-api/v1/turns/" + body["id"]).json()
            if turn["content"]:
                break
            sleep(0.01)
        assert turn["content"] == "partial "
        client.post(f"/local-api/v1/turns/{body['id']}/cancel", json={})
        result = settled(client, body["id"])
        assert result["status"] == "cancelled"
        assert result["content"] == "partial "


def test_parallel_conversations_keep_independent_external_sessions(tmp_path):
    with client_for(tmp_path) as client:
        connect(client)
        first, second = payload("first"), payload("second")
        client.post("/local-api/v1/turns", json=first)
        client.post("/local-api/v1/turns", json=second)
        a, b = settled(client, first["id"]), settled(client, second["id"])
        assert a["content"] == b["content"] == "partial answer"
        assert a["externalSessionId"] != b["externalSessionId"]
        assert a["conversationId"] != b["conversationId"]


def test_auto_connection_keeps_discovery_mode_and_binds_actual_program(
    monkeypatch, tmp_path
):
    from solvemate_local.adapters.dsh import DshAcpAdapter as DshAdapter

    monkeypatch.setattr(
        DshAdapter, "resolve", staticmethod(lambda value="": sys.executable)
    )
    with client_for(tmp_path) as client:
        saved = client.put("/local-api/v1/settings", json={"model": "opaque-model-a"})
        assert saved.status_code == 200
        assert saved.json()["config"]["executablePath"] == ""
        body = payload()
        client.post("/local-api/v1/turns", json=body)
        assert settled(client, body["id"])["status"] == "completed"
    store = Store(tmp_path)
    assert store.binding(body["conversationId"])["executable"] == sys.executable
    assert store.binding(body["conversationId"])["harness_home"] == str(
        tmp_path / "harness"
    )
    store.close()


@pytest.mark.parametrize(
    "installation_path",
    ["", "/Applications/DeepSeek Harness.app", r"D:\Apps\DeepSeek Harness.exe"],
)
def test_default_then_save_preserves_installation_path_and_selected_model(
    tmp_path, installation_path
):
    from unittest.mock import AsyncMock

    from solvemate_local.models import ConnectionConfig, DetectRequest
    from solvemate_local.service import AiService

    async def exercise():
        store = Store(tmp_path)
        service = AiService(store, registry=fake_registry())
        # 模拟应用目录解析到内部程序；本用例不启动第三方进程。
        probe = AsyncMock(
            return_value={
                "executablePath": sys.executable,
                "models": [
                    {
                        "value": model,
                        "name": model,
                        "reasoningOptions": [{"value": "high", "name": "High"}],
                    }
                    for model in ("model-a", "model-b")
                ],
                "currentModel": "model-a",
                "currentReasoning": "high",
            }
        )
        service.connections.probe = probe
        try:
            await service.probe(DetectRequest(executablePath=installation_path))
            settings = service.settings()
            settings = await service.set_default(
                "deepseek-local", settings["preferencesRevision"], "model-b"
            )
            for _ in range(2):
                connection = settings["connections"][0]
                settings = await service.save_settings(
                    ConnectionConfig(
                        executablePath=installation_path,
                        model="model-b",
                        reasoningEffort="high",
                        makeDefault=False,
                        expectedRevision=connection["revision"],
                        expectedPreferencesRevision=settings["preferencesRevision"],
                    )
                )
                connection = settings["connections"][0]
                assert connection["state"] == "connected"
                assert connection["config"] == {
                    "provider": "deepseek-harness",
                    "executablePath": installation_path,
                    "model": "model-b",
                    "reasoningEffort": "high",
                }
                assert connection["detection"]["executablePath"] == sys.executable
                assert settings["defaultModel"] == {
                    "connectionId": "deepseek-local",
                    "modelId": "model-b",
                }
            assert probe.await_count == 1
        finally:
            await service.close()
            store.close()

    asyncio.run(exercise())


def test_stream_delivers_partial_reply_before_terminal_and_disconnect_preserves_job(
    tmp_path,
):
    import json

    from solvemate_local.models import ConnectionConfig, TurnRequest
    from solvemate_local.service import AiService

    async def exercise():
        store = Store(tmp_path)
        service = AiService(store, registry=fake_registry())
        try:
            await service.save_settings(
                ConnectionConfig(executablePath=sys.executable, model="opaque-model-a")
            )
            request = TurnRequest.model_validate(payload("wait-test"))
            service.create_turn(request)
            stream = service.stream(request.id)
            first = json.loads((await anext(stream)).split("data: ", 1)[1])
            assert first["status"] == "running" and "requestHash" not in first
            # 建连、恢复会话和选择模型都会产生运行状态；等待第一段正文，
            # 不把某个中间阶段恰好排在第二帧当作流式协议的一部分。
            while True:
                partial = json.loads(
                    (await asyncio.wait_for(anext(stream), 2)).split("data: ", 1)[1]
                )
                if partial["content"] or partial["status"] != "running":
                    break
            assert partial["content"] == "partial " and partial["status"] == "running"
            await stream.aclose()
            assert not service.listeners and request.id in service.jobs
            resumed = service.stream(request.id)
            assert "partial " in await anext(resumed)
            await service.cancel(request.id)
            async for frame in resumed:
                result = json.loads(frame.split("data: ", 1)[1])
                if result["status"] != "running":
                    assert result["status"] == "cancelled"
                    assert result["content"] == "partial "
            assert not service.listeners
            assert sum(method == "session/prompt" for method, _ in FakeAcp.calls) == 1
        finally:
            await service.close()
            store.close()

    asyncio.run(exercise())


def test_shutdown_preserves_partial_reply_and_retry_resumes_native_session(tmp_path):
    from solvemate_local.models import ConnectionConfig, TurnRequest
    from solvemate_local.service import AiService

    class DisconnectingAcp(FakeAcp):
        async def call(self, method, params, timeout=40):
            if (
                method == "session/prompt"
                and "wait-test" in params["prompt"][0]["text"]
            ):
                self.calls.append((method, params))
                sid = params["sessionId"]
                self.emit(sid, "partial ")
                self.pending = asyncio.get_running_loop().create_future()
                return await self.pending
            return await super().call(method, params, timeout)

        async def close(self):
            # 模拟关闭 Harness 连接时，尚在等待的生成请求收到断线异常。
            pending = getattr(self, "pending", None)
            if pending is not None and not pending.done():
                pending.set_exception(
                    ConnectionError("native connection closed", "execution_unconfirmed")
                )
                await self.turn_finished.wait()
            await super().close()

    async def exercise():
        store = Store(tmp_path)
        service = AiService(store, registry=fake_registry(dsh_factory=DisconnectingAcp))
        try:
            await service.save_settings(
                ConnectionConfig(executablePath=sys.executable, model="opaque-model-a")
            )
            request = TurnRequest.model_validate(payload("wait-test"))
            service.create_turn(request)
            async with asyncio.timeout(2):
                while not store.turn(request.id)["content"]:
                    await asyncio.sleep(0.01)
            sid = store.turn(request.id)["externalSessionId"]
            runtime = service.connections.runtimes["deepseek-local"][1]
            runtime.turn_finished = asyncio.Event()
            service.jobs[request.id]["task"].add_done_callback(
                lambda _: runtime.turn_finished.set()
            )
            await asyncio.wait_for(service.close(), 2)
            interrupted = store.turn(request.id)
            assert interrupted["status"] == "interrupted"
            assert interrupted["phase"] == "finished"
            assert interrupted["content"] == "partial "
            assert interrupted["error"] == "本机服务已停止，已收到的内容仍保留。"
            assert interrupted.get("errorCode") != "execution_unconfirmed"
            assert not service.jobs and not service.connections.runtimes

            # 重启后读取同一个原生会话，不重新创建会话，也不覆盖中断正文。
            service = AiService(store, registry=fake_registry())
            retry = TurnRequest.model_validate(payload("retry", request.conversationId))
            service.create_turn(retry)
            async with asyncio.timeout(2):
                while retry.id in service.jobs:
                    await asyncio.sleep(0.01)
            assert store.turn(retry.id)["status"] == "completed"
            assert store.turn(retry.id)["externalSessionId"] == sid
            assert store.turn(request.id)["content"] == "partial "
            assert sum(method == "session/new" for method, _ in FakeAcp.calls) == 1
        finally:
            await service.close()
            store.close()

    asyncio.run(exercise())


def test_configuring_one_connection_does_not_block_another(tmp_path, monkeypatch):
    from solvemate_local.models import ConnectionConfig, TurnRequest
    from solvemate_local.service import AiService

    async def exercise():
        store = Store(tmp_path)
        service = AiService(store, registry=fake_registry(hermes_factory=FakeAcp))
        detecting, release = asyncio.Event(), asyncio.Event()
        try:
            await service.save_settings(
                ConnectionConfig(executablePath=sys.executable, model="opaque-model-a")
            )
            detection = store.connections()["deepseek-local"]["detection"]

            async def probe(config):
                assert config.provider == "hermes"
                detecting.set()
                await release.wait()
                return detection

            monkeypatch.setattr(service.connections, "probe", probe)
            saving = asyncio.create_task(
                service.save_settings(
                    ConnectionConfig(
                        provider="hermes",
                        executablePath=sys.executable,
                        model="opaque-model-a",
                        makeDefault=False,
                    )
                )
            )
            try:
                await asyncio.wait_for(detecting.wait(), 2)
                with pytest.raises(ConnectionError) as failure:
                    service.create_turn(
                        TurnRequest.model_validate(
                            {
                                **payload("same connection"),
                                "connectionId": "hermes-local",
                            }
                        )
                    )
                assert failure.value.code == "connection_busy"
                turn = service.create_turn(
                    TurnRequest.model_validate(payload("other connection"))
                )
                assert turn["connectionId"] == "deepseek-local"
                assert not saving.done()
            finally:
                release.set()
                await saving
        finally:
            await service.close()
            store.close()

    asyncio.run(exercise())


def test_thinking_updates_activity_without_saving_reasoning_text(tmp_path):
    from solvemate_local.models import ConnectionConfig, TurnRequest
    from solvemate_local.service import AiService

    async def exercise():
        store = Store(tmp_path)
        service = AiService(store, registry=fake_registry())
        try:
            await service.save_settings(
                ConnectionConfig(executablePath=sys.executable, model="opaque-model-a")
            )
            request = TurnRequest.model_validate(payload("wait-test"))
            service.create_turn(request)
            while not service.store.turn(request.id).get("externalSessionId"):
                await asyncio.sleep(0.01)
            sid = service.store.turn(request.id)["externalSessionId"]
            acp_update(lambda event: service.update(event, "deepseek-local"))(
                {
                    "sessionId": sid,
                    "update": {
                        "sessionUpdate": "agent_thought_chunk",
                        "content": {
                            "type": "text",
                            "text": "private reasoning must not be saved",
                        },
                    },
                }
            )
            value = store.turn(request.id)
            assert value["phase"] == "thinking"
            assert "private reasoning" not in str(value)
            await service.cancel(request.id)
        finally:
            await service.close()
            store.close()

    asyncio.run(exercise())


def test_event_endpoint_requires_client_header_and_sends_finished_record(tmp_path):
    with client_for(tmp_path) as client:
        connect(client)
        body = payload()
        client.post("/local-api/v1/turns", json=body)
        settled(client, body["id"])
        response = client.get(f"/local-api/v1/turns/{body['id']}/events")
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        assert "event: turn" in response.text and "requestHash" not in response.text
        assert '"phase": "finished"' in response.text
        client.headers.pop("x-solvemate-client")
        assert client.get(f"/local-api/v1/turns/{body['id']}/events").status_code == 403


def test_multiple_reference_fragments_keep_text_and_page_in_prompt(tmp_path):
    with client_for(tmp_path) as client:
        connect(client)
        writer = PdfWriter()
        writer.add_blank_page(width=600, height=800)
        writer.add_blank_page(width=600, height=800)
        stream = io.BytesIO()
        writer.write(stream)
        imported = client.post(
            "/local-api/v1/materials",
            params={"filename": "lesson.pdf"},
            content=stream.getvalue(),
            headers={"content-type": "application/octet-stream"},
        )
        assert imported.status_code == 202
        for _ in range(200):
            material = next(
                item
                for item in client.get("/local-api/v1/materials").json()
                if item["id"] == imported.json()["id"]
            )
            if material["version"]["status"] != "processing":
                break
            sleep(0.01)
        assert material["version"]["status"] == "ready"
        body = payload("比较两个代码片段")
        body["references"] = [
            {
                "title": f"C textbook · 第 {page} 页",
                "content": text,
                "selection": None,
                "material": {
                    "materialId": material["id"],
                    "contentVersion": material["currentVersion"],
                    "pageNumber": page,
                },
                "quoteKind": "selection",
            }
            for page, text in [(1, "int a = 5 / 2;"), (2, "double b = 5.0 / 2;")]
        ]
        assert client.post("/local-api/v1/turns", json=body).status_code == 202
        turn = settled(client, body["id"])
        assert turn["status"] == "completed"
        assert turn["references"] == body["references"]
        prompt = next(
            params["prompt"][0]["text"]
            for method, params in FakeAcp.calls
            if method == "session/prompt"
        )
        assert f"【用户消息】\n{body['text']}" in prompt
        for reference in body["references"]:
            assert prompt.count(reference["content"]) == 1
            assert f"关注页码：第 {reference['material']['pageNumber']} 页" in prompt
        from copy import deepcopy

        bad = deepcopy(body)
        bad["id"] = str(uuid4())
        bad["references"][1]["material"]["pageNumber"] = 3
        assert client.post("/local-api/v1/turns", json=bad).status_code == 422
        # 相同编号重试不重复执行；更改引用后重用编号必须拒绝。
        assert client.post("/local-api/v1/turns", json=body).status_code == 202
        assert sum(method == "session/prompt" for method, _ in FakeAcp.calls) == 1
        body["references"].pop()
        assert client.post("/local-api/v1/turns", json=body).status_code == 409


def test_reference_list_rejects_excess_content_and_ambiguous_legacy_field(tmp_path):
    with client_for(tmp_path) as client:
        body = payload("引用校验")
        reference = {
            "title": "课程",
            "content": "a" * 60000,
            "selection": {
                "courseId": "c-language",
                "kind": "textbooks",
                "itemId": "CB001",
                "version": "example-1",
                "pageNumber": 2,
            },
        }
        body["references"] = [reference, reference]
        assert client.post("/local-api/v1/turns", json=body).status_code == 422
        body["references"] = [{**reference, "content": "片段"}] * 5
        assert client.post("/local-api/v1/turns", json=body).status_code == 422
        body["references"] = [{**reference, "content": "片段"}]
        body["reference"] = reference
        assert client.post("/local-api/v1/turns", json=body).status_code == 422
        assert not any(method == "session/prompt" for method, _ in FakeAcp.calls)


def test_linked_page_snapshot_and_followup_keep_one_native_session(tmp_path):
    with client_for(tmp_path) as client:
        connect(client)
        first = payload("解释当前页的代码")
        first["readingContext"] = {
            "title": "C 语言课本 · 第 20 页",
            "content": "int a = 1;",
            "selection": {
                "courseId": "c-language",
                "version": "example-1",
                "kind": "textbooks",
                "itemId": "CB001",
                "pageNumber": 20,
            },
            "quoteKind": "page",
        }
        assert client.post("/local-api/v1/turns", json=first).status_code == 202
        completed = settled(client, first["id"])
        assert completed["status"] == "completed"
        assert completed["readingContext"] == first["readingContext"]
        second = payload("再看看下一页", first["conversationId"])
        second["readingContext"] = {
            **first["readingContext"],
            "title": "C 语言课本 · 第 21 页",
            "content": "int *p = &a;",
            "selection": {**first["readingContext"]["selection"], "pageNumber": 21},
        }
        assert client.post("/local-api/v1/turns", json=second).status_code == 202
        followed = settled(client, second["id"])
        assert followed["externalSessionId"] == completed["externalSessionId"]
        assert (
            client.get(f"/local-api/v1/turns/{first['id']}").json()["readingContext"]
            == first["readingContext"]
        )
        prompts = [
            params["prompt"][0]["text"]
            for method, params in FakeAcp.calls
            if method == "session/prompt"
        ]
        assert "int a = 1;" in prompts[0] and "第 20 页" in prompts[0]
        assert "int *p = &a;" in prompts[1] and "第 21 页" in prompts[1]
        assert client.post("/local-api/v1/turns", json=first).status_code == 202
        assert (
            len([method for method, _ in FakeAcp.calls if method == "session/prompt"])
            == 2
        )


def test_switching_notes_and_sending_explicit_snapshots_keep_one_native_session(
    tmp_path,
):
    def note(ident, body):
        return {
            "title": ident,
            "content": body,
            "selection": None,
            "quoteKind": "selection",
            "note": {"noteId": ident, "revision": 1},
        }

    note_a = note("note-a", "发送时的 A 正文")
    note_b = note("note-b", "发送时的 B 正文")
    with client_for(tmp_path) as client:
        connect(client)
        first = payload("讨论笔记 A")
        first["readingContext"] = note_a
        next_note = payload("换成笔记 B", first["conversationId"])
        next_note["readingContext"] = note_b
        explicit = payload("再看 A 的选段", first["conversationId"])
        explicit["references"] = [note_a]
        sessions = set()
        for turn in (first, next_note, explicit):
            assert client.post("/local-api/v1/turns", json=turn).status_code == 202
            result = settled(client, turn["id"])
            assert result["status"] == "completed"
            assert result.get("readingContext") == turn.get("readingContext")
            if turn.get("references"):
                assert result["references"] == turn["references"]
            sessions.add(result["externalSessionId"])
        assert len(sessions) == 1 and None not in sessions
        prompts = [
            params["prompt"][0]["text"]
            for method, params in FakeAcp.calls
            if method == "session/prompt"
        ]
        assert note_a["content"] in prompts[0]
        assert note_b["content"] in prompts[1]
        assert "本轮指定的笔记内容" in prompts[2]
        assert note_b["content"] not in prompts[2]


def test_unsupported_reading_mode_is_reported_before_any_harness_request(tmp_path):
    with client_for(tmp_path) as client:
        connect(client)
        before = len(FakeAcp.calls)
        body = payload("旧位置引用")
        body["readingContext"] = {
            "title": "旧章节",
            "content": "原正文",
            "selection": {
                "courseId": "calculus",
                "version": "example-1",
                "kind": "textbooks",
                "itemId": "B001",
                "chapterIndex": 0,
            },
        }
        response = client.post("/local-api/v1/turns", json=body)
        assert response.status_code == 422
        assert "当前版本已不支持该引用方式" in response.text
        assert len(FakeAcp.calls) == before


def test_delayed_probe_failure_does_not_damage_reconfigured_connection(
    tmp_path, monkeypatch
):
    from solvemate_local.models import ConnectionConfig
    from solvemate_local.service import AiService

    async def exercise():
        store = Store(tmp_path)
        service = AiService(store, registry=fake_registry())
        try:
            config = ConnectionConfig(
                executablePath=sys.executable, model="opaque-model-a"
            )
            await service.save_settings(config)
            ident = "deepseek-local"
            store.set_connection_state(
                ident, False, store.connections()[ident]["revision"]
            )

            async def delayed_failure(request):
                # 另一个窗口在等待检测时恢复了连接，路径和模型都没变。
                store.set_connection_state(
                    ident, True, store.connections()[ident]["revision"]
                )
                raise ConnectionError("Probe failed.", "detection_timeout")

            monkeypatch.setattr(service.connections, "probe", delayed_failure)
            with pytest.raises(ConnectionError, match="Probe failed"):
                await service.save_settings(config)
            assert service.settings()["connections"][0]["state"] == "connected"
            assert service.can_change_connection(ident)
        finally:
            await service.close()
            store.close()

    asyncio.run(exercise())


def test_second_service_follows_active_reply_without_sending_or_stopping_it(tmp_path):
    path = tmp_path / "ai"
    with client_for(path) as first:
        connect(first)
        question = payload("wait-test")
        url = "/local-api/v1/turns/" + question["id"]
        assert first.post("/local-api/v1/turns", json=question).status_code == 202
        for _ in range(100):
            current = first.get(url).json()
            if current["content"]:
                break
            sleep(0.01)
        assert current["content"] == "partial "
        with client_for(path) as other:
            assert other.get(url).json() == current
            assert first.get(url).json() == current
            assert other.post("/local-api/v1/turns", json=question).json() == current
            competing = payload("different", question["conversationId"])
            assert other.post("/local-api/v1/turns", json=competing).status_code == 409
            assert other.post(url + "/cancel", json={}).status_code == 409
            assert first.get(url).json()["status"] == "running"
            first.post(url + "/cancel", json={})
            result = settled(first, question["id"])
            assert result["status"] == "cancelled"
            assert other.get(url).json() == result
        assert sum(method == "session/prompt" for method, _ in FakeAcp.calls) == 1


def test_other_service_stream_gets_final_text_after_permission(tmp_path):
    import json

    path = tmp_path / "ai"
    with client_for(path) as first:
        connect(first)
        question = payload("permission-test")
        ident = question["id"]
        url = "/local-api/v1/turns/" + ident
        first.post("/local-api/v1/turns", json=question)
        for _ in range(100):
            turn = first.get(url).json()
            if turn["permissions"]:
                break
            sleep(0.01)
        decision = {"requestId": turn["permissions"][0]["id"], "optionId": "once"}
        with client_for(path) as other:
            assert other.get("/local-api/v1/settings").json()["busy"]
            assert other.post(url + "/permission", json=decision).status_code == 409
            stream = other.app.state.ai.stream(ident)
            assert other.portal.call(anext, stream).startswith("event: turn")
            assert first.post(url + "/permission", json=decision).status_code == 200
            result = settled(first, ident)
            assert result["status"] == "completed" and "once" in result["content"]

            async def read_end():
                async with asyncio.timeout(3):
                    async for event in stream:
                        if event.startswith("event: turn"):
                            return json.loads(event.split("data: ", 1)[1])

            assert other.portal.call(read_end) == result
            other.portal.call(stream.aclose)
            assert not other.get("/local-api/v1/settings").json()["busy"]


@pytest.mark.parametrize(
    "mode", ["complete", "unavailable", "running", "wrong_binding"]
)
def test_restart_queries_exact_native_turn_without_resubmitting(
    tmp_path, monkeypatch, mode
):
    from contextlib import asynccontextmanager

    from solvemate_local.adapters.types import HarnessTurn

    body = payload("wait-test")
    ident = body["id"]
    with client_for(tmp_path) as client:
        connect(client)
        assert client.post("/local-api/v1/turns", json=body).status_code == 202
        for _ in range(100):
            partial = client.get("/local-api/v1/turns/" + ident).json()
            if partial["content"]:
                break
            sleep(0.01)
        assert partial["content"] == "partial "
        directory = client.app.state.ai.store.directory

    # 还原进程退出前已落盘的运行中快照，不执行正常退出时的取消流程。
    store = Store(directory)
    partial["externalTurnId"] = "native-1"
    if mode == "wrong_binding":
        partial["externalSessionId"] = "another-session"
    store.save_turn(partial)
    store.close()
    calls = []
    closed = []

    @asynccontextmanager
    async def reader(self, executable, workspace, sid, native_id, request_id):
        async def read():
            calls.append((sid, native_id, request_id))
            if mode == "unavailable" and len(calls) == 1:
                raise ConnectionError("Unavailable", "session_missing")
            if mode == "running" and len(calls) == 1:
                return HarnessTurn("native-1", "running", "partial answer")
            return HarnessTurn("native-1", "completed", "final answer")

        try:
            yield read
        finally:
            closed.append(sid)

    monkeypatch.setattr(FakeDshAdapter, "turn_reader", reader, raising=False)
    history = f"/local-api/v1/conversations/{body['conversationId']}/turns"
    with client_for(tmp_path) as client:
        if mode == "running":
            with client_for(tmp_path) as observer:
                stream = observer.get(f"/local-api/v1/turns/{ident}/events")
                assert "partial answer" in stream.text and "final answer" in stream.text
        result = settled(client, ident)
        if mode in {"wrong_binding", "unavailable"}:
            assert result["submissionStatus"] == "accepted"
            assert result["content"] == "partial "
            assert result["status"] == "unconfirmed"
            assert client.get(history).json()[-1]["revision"] == result["revision"]
            if mode == "wrong_binding":
                assert not calls
                return
            assert (
                client.get(history, params={"recheck": ident}).json()[-1]["status"]
                == "running"
            )
            result = settled(client, ident)
        assert result["status"] == "completed"
        assert result["content"] == "final answer"
        assert result["submissionStatus"] == "accepted" and not result.get("errorCode")
        assert client.get(history).json()[-1] == result
    sid = partial["externalSessionId"]
    assert calls == [(sid, "native-1", ident)] * (1 if mode == "complete" else 2)
    assert closed == [sid] * (2 if mode == "unavailable" else 1)
    assert sum(method == "session/prompt" for method, _ in FakeAcp.calls) == 1
