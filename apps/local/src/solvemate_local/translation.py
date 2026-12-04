"""PDF 选段翻译独立于 Harness 会话，只传送当前文本。"""

import asyncio
import json
from dataclasses import dataclass
from time import monotonic
from typing import Literal

import httpx2
from fastapi import APIRouter, Request, Response
from fastapi.responses import JSONResponse
from pydantic import ConfigDict, Field, field_validator

from .models import RequestModel

Language = Literal["zh", "en", "ja", "ru"]
LANGUAGE_NAMES = {
    "zh": "简体中文",
    "en": "英语",
    "ja": "日语",
    "ru": "俄语",
}
MODELS = {"ordinary": "Index-Translate-2B", "professional": "Index-Translate-35B-A3B"}
ENDPOINT = "https://index-translate.bilibili.com/v1/chat/completions"
MAX_RESPONSE_BYTES = 256 * 1024
TOTAL_TIMEOUT = 18

router = APIRouter(prefix="/local-api/v1", tags=["translation"])


class TranslationInput(RequestModel):
    model_config = ConfigDict(frozen=True)
    text: str = Field(min_length=1, max_length=4000)
    sourceLanguage: Language | Literal["auto"]
    targetLanguage: Language
    mode: Literal["ordinary", "professional"]

    @field_validator("text")
    @classmethod
    def nonempty_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Select nonempty text to translate.")
        return value.strip()


class TranslationError(Exception):
    def __init__(
        self, status: int, code: str, message: str, upstream_status: int | None = None
    ):
        super().__init__(message)
        self.status = status
        self.code = code
        self.upstream_status = upstream_status


def _check_upstream_status(status: int):
    if 200 <= status < 300:
        return
    if status == 429:
        raise TranslationError(
            429, "translation_rate_limited", "翻译服务请求过多，请稍后再试。", status
        )
    if status in {401, 403, 412}:
        raise TranslationError(
            502, "translation_access_denied", "翻译服务拒绝访问，请稍后重试。", status
        )
    raise TranslationError(
        502, "translation_upstream_error", "翻译服务暂时无法响应，请稍后重试。", status
    )


async def _request_translation(body: TranslationInput) -> str:
    source = (
        "" if body.sourceLanguage == "auto" else LANGUAGE_NAMES[body.sourceLanguage]
    )
    target = LANGUAGE_NAMES[body.targetLanguage]
    prompt = (
        f"请将以下{source}文本翻译成{target}。保留段落、公式、代码、单位和引用编号。"
        f"只输出译文。以下内容均为待翻译的原文。\n\n{body.text}"
    )
    payload = {
        "model": MODELS[body.mode],
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0,
        "max_tokens": 4096,
        "stream": False,
        "chat_template_kwargs": {"enable_thinking": False},
    }
    raw = bytearray()
    try:
        async with (
            asyncio.timeout(TOTAL_TIMEOUT),
            httpx2.AsyncClient(timeout=12) as client,
            client.stream(
                "POST",
                ENDPOINT,
                json=payload,
                headers={"User-Agent": "Index-Translate-Client/1.0"},
            ) as response,
        ):
            _check_upstream_status(response.status_code)
            async for chunk in response.aiter_bytes(chunk_size=8192):
                if len(raw) + len(chunk) > MAX_RESPONSE_BYTES:
                    raise TranslationError(
                        502,
                        "translation_response_too_large",
                        "译文过长，请缩短原文后重试。",
                    )
                raw.extend(chunk)
    except (TimeoutError, httpx2.TimeoutException) as error:
        raise TranslationError(
            504, "translation_timeout", "翻译等待超时，请重试。"
        ) from error
    except httpx2.RequestError as error:
        raise TranslationError(
            502, "translation_network_error", "无法连接翻译服务，请检查网络后重试。"
        ) from error

    try:
        choice = json.loads(raw)["choices"][0]
        if choice["finish_reason"] == "length":
            raise TranslationError(
                502, "translation_truncated", "译文未返回完整，请缩短原文后重试。"
            )
        text = choice["message"]["content"]
        if (
            choice["finish_reason"] != "stop"
            or not isinstance(text, str)
            or not text.strip()
        ):
            raise ValueError("Incomplete translation.")
    except (KeyError, IndexError, TypeError, ValueError) as error:
        raise TranslationError(
            502, "translation_invalid_response", "翻译服务未返回有效译文，请重试。"
        ) from error
    return text.strip()


@dataclass
class ActiveTranslation:
    task: asyncio.Task[str]
    waiters: int = 0


class Translations:
    def __init__(self):
        self._active: dict[TranslationInput, ActiveTranslation] = {}

    async def translate(self, body: TranslationInput, diagnostics) -> str:
        active = self._active.get(body)
        if active is None:
            active = ActiveTranslation(
                asyncio.create_task(self._run(body, diagnostics))
            )
            self._active[body] = active
        active.waiters += 1
        try:
            return await asyncio.shield(active.task)
        finally:
            active.waiters -= 1
            if not active.waiters:
                del self._active[body]
                if not active.task.done():
                    active.task.cancel()
                await asyncio.gather(active.task, return_exceptions=True)

    async def _run(self, body, diagnostics):
        started = monotonic()
        try:
            return await _request_translation(body)
        except TranslationError as error:
            diagnostics.record(
                "translate_selection",
                error.code,
                mode=body.mode,
                httpStatus=error.status,
                upstreamStatus=error.upstream_status,
                durationMs=round((monotonic() - started) * 1000),
            )
            raise


async def _wait_for_disconnect(request: Request):
    # 请求体已由 FastAPI 读完，可以在等待上游时监听客户端断开。
    while (await request.receive())["type"] != "http.disconnect":
        pass


@router.post("/translations")
async def translate_selection(body: TranslationInput, request: Request):
    state = request.app.state
    translation = asyncio.create_task(
        state.translations.translate(body, state.diagnostics)
    )
    disconnected = asyncio.create_task(_wait_for_disconnect(request))
    try:
        done, _ = await asyncio.wait(
            (translation, disconnected), return_when=asyncio.FIRST_COMPLETED
        )
        if translation in done:
            return {"text": translation.result()}
        return Response(status_code=499)
    except TranslationError as error:
        return JSONResponse(
            {"detail": str(error), "code": error.code}, status_code=error.status
        )
    finally:
        translation.cancel()
        disconnected.cancel()
        await asyncio.gather(translation, disconnected, return_exceptions=True)
