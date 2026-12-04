"""对话附件保存自己的副本，发送时按当前数据目录解析路径。"""

import json
import os
import re
import shutil
import tempfile
import uuid
from pathlib import Path

from fastapi import APIRouter, Request
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect

from .user_data import UserDataError, atomic_write

MAX_BYTES = 100 * 1024 * 1024
FILE_ID = re.compile(r"[0-9a-f]{32}")
router = APIRouter(prefix="/local-api/v1/user/chat-files")


class ChatFiles:
    def __init__(self, directory: Path):
        self.directory = directory

    async def upload(self, request: Request, name: str):
        if not name or len(name) > 255 or any(ord(c) < 32 for c in name):
            raise UserDataError("文件名无效，请重新选择文件。", "chat_file_name", 422)
        self.directory.mkdir(parents=True, exist_ok=True)
        temporary = Path(tempfile.mkdtemp(prefix=".upload-", dir=self.directory))
        # 前缀同时避开 Windows 设备名；保留扩展名供 Harness 识别格式。
        filename = "file-" + re.sub(r'[<>:"/\\|?*]', "_", name).rstrip(" .")
        suffix = Path(filename).suffix
        stem = filename[: -len(suffix)] if suffix else filename
        if len(suffix.encode("utf-8")) > 40:
            suffix = ""
        while len((stem + suffix).encode("utf-8")) > 220:
            stem = stem[:-1]
        filename = stem + suffix
        size = 0
        try:
            with (temporary / filename).open("wb") as output:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > MAX_BYTES:
                        raise UserDataError(
                            "单个文件不能超过 100 MiB。", "chat_file_too_large", 413
                        )
                    await run_in_threadpool(output.write, chunk)
                output.flush()
                await run_in_threadpool(os.fsync, output.fileno())
            ident = uuid.uuid4().hex
            metadata = {"id": ident, "name": name, "size": size}
            atomic_write(
                temporary / "metadata.json",
                json.dumps(
                    {**metadata, "filename": filename}, ensure_ascii=False
                ).encode("utf-8"),
            )
            temporary.rename(self.directory / ident)
            return metadata
        except ClientDisconnect as error:
            raise UserDataError(
                "附件没有传完，请重新添加文件。", "chat_file_incomplete", 400
            ) from error
        finally:
            if temporary.exists():
                await run_in_threadpool(shutil.rmtree, temporary)

    def resolve(self, attachment):
        ident = attachment["id"]
        if not FILE_ID.fullmatch(ident):
            raise UserDataError("附件编号无效。", "chat_file_invalid", 422)
        folder = self.directory / ident
        try:
            metadata = json.loads(
                (folder / "metadata.json").read_text(encoding="utf-8")
            )
            path = folder / metadata["filename"]
            if (
                path.resolve().parent != folder.resolve()
                or not path.is_file()
                or path.stat().st_size != metadata["size"]
                or any(
                    metadata[k] != attachment[k]
                    for k in ("id", "name", "size")
                    if k in attachment
                )
            ):
                raise ValueError("Attachment metadata does not match its file")
        except (OSError, ValueError, KeyError, TypeError) as error:
            raise UserDataError(
                "附件副本已丢失或损坏，请重新添加文件。", "chat_file_missing", 404
            ) from error
        return {
            "id": ident,
            "name": metadata["name"],
            "size": metadata["size"],
            "path": str(path.resolve()),
        }


@router.post("", status_code=201)
async def upload(request: Request, name: str):
    return await request.app.state.chat_files.upload(request, name)


@router.get("/{ident}")
def read(ident: str, request: Request):
    return request.app.state.chat_files.resolve({"id": ident})
