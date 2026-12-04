"""保存笔记与对话中引用的本机图片。"""

import base64
import hashlib
import re
from io import BytesIO
from pathlib import Path

from fastapi import APIRouter, Request, Response
from PIL import Image
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from .user_data import UserDataError, atomic_write

MAX_BYTES = 10 * 1024 * 1024
MAX_PIXELS = 40_000_000
EXTENSIONS = {"PNG": "png", "JPEG": "jpeg", "WEBP": "webp", "GIF": "gif"}
IMAGE_NAME = re.compile(r"[0-9a-f]{64}\.(png|jpeg|webp|gif)")


def encoded_images(paths, media_field):
    return [
        {
            "type": "image",
            media_field: f"image/{path.suffix[1:]}",
            "data": base64.b64encode(path.read_bytes()).decode("ascii"),
        }
        for path in paths
    ]


def save_image(directory: Path, content: bytearray) -> str:
    try:
        with Image.open(BytesIO(content), formats=tuple(EXTENSIONS)) as image:
            if image.width * image.height > MAX_PIXELS:
                raise ValueError("Image pixel count exceeds the limit")
            extension = EXTENSIONS[image.format]
            image.verify()
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as error:
        raise UserDataError(
            "无法读取图片，请选择有效的 PNG、JPEG、WebP 或 GIF 图片。",
            "note_image_invalid",
            422,
        ) from error

    # 正文引用由内容决定，同一图片可被多篇笔记共享。
    name = f"{hashlib.sha256(content).hexdigest()}.{extension}"
    target = directory / name
    if not target.is_file():
        atomic_write(target, content)
    return name


async def upload_image(directory, request: Request):
    content = bytearray()
    try:
        async for chunk in request.stream():
            if len(content) + len(chunk) > MAX_BYTES:
                raise UserDataError(
                    "单张图片不能超过 10 MiB。", "note_image_too_large", 413
                )
            content.extend(chunk)
    except ClientDisconnect as error:
        raise UserDataError(
            "图片没有传完，请重试。", "note_image_incomplete", 400
        ) from error
    name = await run_in_threadpool(save_image, directory, content)
    return {"name": name}


def read_image(directory, name: str):
    match = IMAGE_NAME.fullmatch(name)
    if not match:
        raise UserDataError("找不到图片。", "note_image_missing", 404)
    try:
        content = (directory / name).read_bytes()
    except FileNotFoundError as error:
        raise UserDataError("找不到图片。", "note_image_missing", 404) from error
    return Response(
        content,
        media_type=f"image/{match[1]}",
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"},
    )


def image_router(kind):
    router = APIRouter(prefix=f"/local-api/v1/user/{kind}")
    directory = kind.replace("-", "_") + "_directory"

    @router.post("", status_code=201)
    async def upload(request: Request):
        return await upload_image(getattr(request.app.state, directory), request)

    @router.get("/{name}")
    def read(name: str, request: Request):
        return read_image(getattr(request.app.state, directory), name)

    return router


router = image_router("note-images")
chat_images_router = image_router("chat-images")
