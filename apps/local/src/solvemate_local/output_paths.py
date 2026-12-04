"""输出目录属于本机用户数据；修改只写一个配置条目，不重写对话。"""

import json
from pathlib import Path
from subprocess import SubprocessError
from tempfile import TemporaryFile

from .system_paths import documents_directory
from .user_data import UserDataError


class OutputPaths:
    def __init__(self, user, workspace):
        self.user = user
        self.workspace = Path(workspace).resolve()

    def configured(self):
        with self.user.lock:
            row = self.user.db.execute(
                "SELECT value FROM metadata WHERE id='outputDirectory'"
            ).fetchone()
        if row is None:
            return None
        try:
            value = json.loads(row[0])
        except ValueError as error:
            raise UserDataError(
                "输出路径配置无效，请恢复备份或重新设置。", "invalid_output_settings"
            ) from error
        if (
            not isinstance(value, dict)
            or set(value) != {"version", "path"}
            or value.get("version") != 1
            or not isinstance(value.get("path"), str)
            or any(ord(c) < 32 for c in value["path"])
            or not Path(value["path"]).is_absolute()
        ):
            raise UserDataError(
                "输出路径配置无效，请恢复备份或重新设置。", "invalid_output_settings"
            )
        return value["path"]

    def default(self):
        try:
            return documents_directory() / "SolveMate"
        except (OSError, SubprocessError) as error:
            raise UserDataError(
                "无法读取系统文稿目录，请检查系统权限后重试。", "documents_unavailable"
            ) from error

    def info(self):
        configured = self.configured()
        default = str(self.default())
        return {
            "output": configured or default,
            "configured": configured,
            "default": default,
            "workspace": str(self.workspace),
        }

    @staticmethod
    def writable(path):
        path.mkdir(parents=True, exist_ok=True)
        if not path.is_dir():
            raise UserDataError("请选择文件夹。", "output_not_directory")
        # 检查真实写入权限，不能只依赖权限位；临时文件关闭后即删除。
        with TemporaryFile(dir=path):
            pass
        return path.resolve()

    def execution_directory(self):
        try:
            return self.writable(Path(self.configured() or self.default()))
        except OSError as error:
            raise UserDataError(
                "输出文件夹不可写，请在通用设置中重新选择。", "output_unavailable"
            ) from error

    def save(self, path, expected):
        try:
            configured = None
            if path is not None:
                candidate = Path(path).expanduser()
                if not candidate.is_absolute() or any(ord(c) < 32 for c in path):
                    raise UserDataError(
                        "请输入完整的输出文件夹路径。", "invalid_output_path"
                    )
                if not candidate.is_dir():
                    raise UserDataError(
                        "所选文件夹不存在，请重新选择。", "output_missing"
                    )
                configured = str(self.writable(candidate))
            else:
                self.writable(self.default())
        except OSError as error:
            raise UserDataError(
                "输出文件夹不可写，请检查权限或重新选择。", "output_unavailable"
            ) from error
        with self.user.lock, self.user.db:
            if self.configured() != expected:
                raise UserDataError(
                    "输出路径已在其他窗口更改，请重新打开设置后再试。",
                    "output_conflict",
                    409,
                )
            if configured is None:
                self.user.db.execute("DELETE FROM metadata WHERE id='outputDirectory'")
            else:
                self.user.db.execute(
                    "INSERT OR REPLACE INTO metadata VALUES ('outputDirectory',?)",
                    (
                        json.dumps(
                            {"version": 1, "path": configured}, ensure_ascii=False
                        ),
                    ),
                )
        return self.info()
