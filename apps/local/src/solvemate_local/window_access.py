"""每个页面连接拥有一组已打开对象。文件句柄负责同一目录下不同服务间的互斥。"""

import hashlib
import threading
from contextlib import ExitStack, contextmanager, suppress
from secrets import token_urlsafe
from typing import Literal
from weakref import WeakValueDictionary

from fastapi import Request, WebSocketDisconnect
from filelock import FileLock, Timeout
from pydantic import Field, ValidationError

from .models import RequestModel
from .user_data import UserDataError

HEADER = "x-solvemate-window"
NAMES = {"notes": "笔记", "conversations": "对话", "robots": "机器人", "skills": "技能"}


class Item(RequestModel):
    kind: Literal["notes", "conversations", "robots", "skills"]
    id: str = Field(min_length=1, max_length=1024)


class OpenItems(RequestModel):
    storeId: str
    sequence: int
    items: list[Item]


def object_key(kind, owner, ident):
    if kind in NAMES:
        return kind, ident
    if kind in ("messages", "turns") or (
        kind == "order" and ident in ("messages", "turns")
    ):
        return "conversations", owner
    if kind == "drafts" and ident.startswith("conversation:"):
        return "conversations", ident.removeprefix("conversation:")
    if kind == "skillDrafts":
        return "skills", ident
    return None


def record_keys(changes, consume=None):
    keys = {object_key(c["kind"], c["owner"], c["id"]) for c in changes}
    if consume:
        keys.add(object_key("drafts", "", consume["key"]))
    return keys - {None}


class WindowAccess:
    def __init__(self, root):
        self.directory = root / ".open-items"
        self.windows = {}
        self.locks = WeakValueDictionary()
        self.mutex = threading.RLock()
        self.closed = False
        self.sockets = set()

    def _lock(self, token, key):
        # 页签和在途写入各持有一次。同一窗口无论先打开还是先写入，都复用同一把锁。
        # 弱引用只用于查找，不延长持有时间。没有窗口身份的请求之间不能复用。
        if token is not None and (lock := self.locks.get((token, key))) is not None:
            return lock
        digest = hashlib.sha256(":".join(key).encode()).hexdigest()
        lock = FileLock(self.directory / digest, thread_local=False, timeout=0)
        if token is not None:
            self.locks[token, key] = lock
        return lock

    def _window(self, token):
        if self.closed or (token is not None and token not in self.windows):
            raise UserDataError(
                "窗口连接已失效，请重新打开后重试。", "window_closed", 409
            )
        return self.windows.get(token, {})

    def sync(self, token, keys):
        with self.mutex:
            held = self._window(token)
            for key in held.keys() - keys:
                held.pop(key).release()
            for key in keys - held.keys():
                lock = self._lock(token, key)
                try:
                    lock.acquire()
                except Timeout:
                    continue
                held[key] = lock
            return keys - held.keys()

    @contextmanager
    def write(self, token, keys):
        # 列表操作只在提交期间持有锁。已打开的对象再持有一次，避免关页打断在途提交。
        stack = ExitStack()
        try:
            with self.mutex:
                self._window(token)
                for key in sorted(keys):
                    lock = self._lock(token, key)
                    try:
                        stack.enter_context(lock)
                    except Timeout as error:
                        raise UserDataError(
                            f"{NAMES[key[0]]}已在其他窗口打开，请先在该窗口关闭后再试。",
                            "item_in_use",
                            409,
                        ) from error
            yield
        finally:
            with self.mutex:
                stack.close()

    def release(self, token):
        with self.mutex:
            for lock in self.windows.pop(token, {}).values():
                lock.release()

    def close(self):
        with self.mutex:
            self.closed = True
            for token in list(self.windows):
                self.release(token)

    async def disconnect_all(self):
        # 恢复备份或切换目录时，同一个本机服务会重新打开数据库。
        self.close()
        for socket in tuple(self.sockets):
            with suppress(WebSocketDisconnect, RuntimeError, OSError):
                await socket.close(code=1012)

    async def serve(self, socket, store_id):
        token = token_urlsafe()
        await socket.accept()
        with self.mutex:
            if not self.closed:
                self.windows[token] = {}
                self.sockets.add(socket)
        if self.closed:
            await socket.close(code=1012)
            return
        try:
            while True:
                state = OpenItems.model_validate_json(await socket.receive_text())
                if state.storeId != store_id:
                    await socket.close(code=4001)
                    return
                busy = self.sync(token, {(item.kind, item.id) for item in state.items})
                await socket.send_json(
                    {
                        "token": token,
                        "sequence": state.sequence,
                        "busy": [{"kind": kind, "id": ident} for kind, ident in busy],
                    }
                )
        except WebSocketDisconnect:
            pass
        except (ValidationError, UserDataError):
            await socket.close(code=1008)
        finally:
            self.sockets.discard(socket)
            self.release(token)


def edit_conversation(request: Request, ident: str):
    return request.app.state.user.access.write(
        request.headers.get(HEADER), {("conversations", ident)}
    )
