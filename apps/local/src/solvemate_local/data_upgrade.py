"""启动升级的实际步骤与失败原因。工作区和队列共用同一个就绪条件。"""

import asyncio
import errno
import json
import logging
import sqlite3
from time import time

from .user_data import UserDataError, atomic_write

STEPS = ("checking", "backup", "converting", "saving")
logger = logging.getLogger(__name__)


class DataUpgrade:
    def __init__(self, root):
        self.receipt = root / "backups" / "data-upgrade.json"
        self.required = False
        self.task = None
        self.progress = None

    def status(self):
        if self.progress:
            return self.progress
        try:
            return json.loads(self.receipt.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None

    async def run(self, user, ai_path, activate):
        if not self.required:
            return
        if self.task is None or self.task.done():
            self.task = asyncio.create_task(self._run(user, ai_path, activate))
        await asyncio.shield(self.task)

    async def _run(self, user, ai_path, activate):
        started = int(time() * 1000)

        def report(step):
            self.progress = {
                "state": "running",
                "step": step,
                "completed": list(STEPS[: STEPS.index(step)]),
                "startedAt": started,
            }

        report("checking")
        try:
            await asyncio.to_thread(user.upgrade, report, ai_path)
            activate()
        except (
            ValueError,
            KeyError,
            TypeError,
            OSError,
            sqlite3.Error,
            UserDataError,
        ) as exc:
            logger.error("Local data upgrade failed (%s).", type(exc).__name__)
            error = upgrade_error(exc)
            self.progress = {**self.progress, "state": "failed", "error": error}
            raise UserDataError(error, "record_upgrade_failed", 503) from exc
        self.required = False
        self.progress = {
            "state": "completed",
            "completed": list(STEPS),
            "startedAt": started,
            "finishedAt": int(time() * 1000),
        }
        try:
            atomic_write(self.receipt, json.dumps(self.progress).encode("utf-8"))
        except OSError:
            logger.warning("Could not save the local data upgrade summary.")


def upgrade_error(error):
    code = (getattr(error, "sqlite_errorcode", 0) or 0) & 0xFF
    if getattr(error, "errno", None) == errno.ENOSPC or code == sqlite3.SQLITE_FULL:
        return "磁盘空间不足。请释放空间后重试。"
    if code in {sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED}:
        return "用户数据正在被另一个窗口使用。请关闭该窗口后重试。"
    if isinstance(error, PermissionError) or code == sqlite3.SQLITE_READONLY:
        return "无法写入用户数据目录。请检查目录权限后重试。"
    if isinstance(error, UserDataError):
        return str(error)
    if isinstance(error, (ValueError, KeyError, TypeError)):
        return "旧数据未通过校验。请通过「备份与恢复」检查用户数据或恢复备份。"
    return "无法读写用户数据。请检查数据磁盘是否连接，再重试。"
