"""桌面清理与卸载共用的目录核验和文件删除。"""

import json
import shutil
import sqlite3
import stat
from contextlib import closing, contextmanager
from pathlib import Path

from filelock import FileLock, Timeout

from .data_location import location_file
from .user_data import UserDataError, atomic_write

LOCK_NAME = ".solvemate-data.lock"
MANAGED_DIRS = ("uploads", "community", "backups", "logs", "ai", ".open-items")
SIDECARS = ("app.sqlite3-wal", "app.sqlite3-shm", "app.sqlite3-journal")


def is_link(path):
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


class DataLease:
    """日常读写共享目录，删除或整库替换时才需要其他服务释放连接。"""

    def __init__(self, root, *, exclusive=False):
        self.path = root / LOCK_NAME
        with self._transition():
            self.handle = self._open(exclusive)

    @contextmanager
    def _transition(self):
        # 切换共享锁与独占锁时不能让另一个服务抢先打开、删除或替换数据库。
        guard = FileLock(self.path.with_suffix(".switch.lock"), timeout=1)
        try:
            guard.acquire()
        except Timeout as error:
            raise UserDataError(
                "正在维护用户数据，请稍后重试。", "data_busy", 409
            ) from error
        try:
            yield
        finally:
            guard.release()

    def _open(self, exclusive):
        if (self.path.exists() or self.path.is_symlink()) and is_link(self.path):
            raise OSError("Unexpected data lock link.")
        handle = self.path.open("a+b")
        try:
            lock_file(handle.fileno(), exclusive)
        except OSError as error:
            handle.close()
            raise UserDataError(
                "用户数据正在使用。请关闭 SolveMate 和本机网页服务后重试。",
                "data_busy",
                409,
            ) from error
        return handle

    @contextmanager
    def replacing(self):
        with self._transition():
            self.handle.close()
            try:
                try:
                    self.handle = self._open(True)
                except UserDataError as error:
                    raise UserDataError(
                        "另一个客户端正在使用这份数据。请退出另一端的桌面版或停止网页版的本机服务后重试。",
                        "data_busy",
                        409,
                    ) from error
                yield
            finally:
                self.handle.close()
                self.handle = self._open(False)

    def close(self):
        self.handle.close()


def lock_file(fd, exclusive):
    import os

    if os.name != "nt":
        import fcntl

        fcntl.flock(fd, (fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH) | fcntl.LOCK_NB)
        return

    import ctypes
    import msvcrt
    from ctypes import wintypes

    class Overlapped(ctypes.Structure):
        _fields_ = [
            ("Internal", ctypes.c_size_t),
            ("InternalHigh", ctypes.c_size_t),
            ("Offset", wintypes.DWORD),
            ("OffsetHigh", wintypes.DWORD),
            ("hEvent", wintypes.HANDLE),
        ]

    function = ctypes.WinDLL("kernel32", use_last_error=True).LockFileEx
    function.argtypes = [
        wintypes.HANDLE,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.POINTER(Overlapped),
    ]
    function.restype = wintypes.BOOL
    flags = 1 | (2 if exclusive else 0)  # FAIL_IMMEDIATELY / EXCLUSIVE_LOCK
    if not function(
        msvcrt.get_osfhandle(fd), flags, 0, 1, 0, ctypes.byref(Overlapped())
    ):
        raise ctypes.WinError(ctypes.get_last_error())


def configured_directory(default):
    default = Path(default).resolve()
    settings = location_file(default)
    if not settings.is_file():
        return default, None
    value = json.loads(settings.read_text(encoding="utf-8"))
    root = Path(value["current"])
    if not root.is_absolute():
        raise ValueError("Configured user directory must be absolute.")
    return root, value


def read_store_id(root):
    database = root / "app.sqlite3"
    if not database.is_file() or is_link(database):
        return None
    try:
        with closing(
            sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=1)
        ) as db:
            row = db.execute("SELECT value FROM metadata WHERE id='storeId'").fetchone()
        return row[0] if row and row[0] else None
    except sqlite3.Error:
        return None


def inspect_cleanup(default):
    root, _ = configured_directory(default)
    available = root.is_dir() and root == root.resolve() and root != root.parent
    return {
        "directory": str(root),
        "storeId": read_store_id(root) if available else None,
    }


def remove_user_data(default, directory, store_id):
    root, config = configured_directory(default)
    if not store_id or inspect_cleanup(default) != {
        "directory": directory,
        "storeId": store_id,
    }:
        raise UserDataError("用户数据目录已变化或不可用，请重新确认。")
    with closing(DataLease(root, exclusive=True)):
        if inspect_cleanup(default) != {"directory": directory, "storeId": store_id}:
            raise UserDataError("用户数据目录已变化，请重新确认。")
        paths = [root / name for name in (*MANAGED_DIRS, *SIDECARS, "app.sqlite3")]
        if (root / "backups/uploads-migration.json").is_file():
            paths.insert(0, root / "materials")
        for path in paths:
            if (path.exists() or path.is_symlink()) and is_link(path):
                raise UserDataError(f"用户数据中有链接「{path.name}」，请移出后重试。")
        if config:
            # 用户主动清空后，下次在原选定目录初始化，避免回到可能仍有旧副本的默认目录。
            atomic_write(
                location_file(Path(default).resolve()),
                json.dumps(
                    {
                        "current": directory,
                        "pending": None,
                        "error": "",
                        "initialize": True,
                    }
                ).encode(),
            )
        for path in paths:
            try:
                if path.is_dir():
                    shutil.rmtree(path)
                else:
                    path.unlink(missing_ok=True)
            except OSError as error:
                raise UserDataError(
                    f"未能删除「{path.name}」，请检查权限或占用后重试。"
                ) from error


def run_cleanup_command(values):
    try:
        plan = inspect_cleanup(values.data_directory)
        if values.delete_data:
            remove_user_data(values.data_directory, values.delete_data, values.store_id)
        elif values.location_output:
            Path(values.location_output).write_text(
                f"{plan['directory']}\n{plan['storeId'] or ''}\n",
                encoding="utf-16",
                newline="\r\n",
            )
        else:
            print(json.dumps(plan, ensure_ascii=True))
    except (OSError, UserDataError, ValueError, KeyError, sqlite3.Error) as error:
        message = (
            str(error)
            if isinstance(error, UserDataError)
            else "无法读取或删除用户数据，请检查目录权限。"
        )
        if values.location_output:
            Path(values.location_output).write_text(
                message + "\n", encoding="utf-16", newline="\r\n"
            )
        else:
            print(message)
        return 1
    return 0
