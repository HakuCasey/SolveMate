"""目录选择与系统打开集中处理；路径始终作为参数，不作为命令执行。"""

import asyncio
import logging
import os
import re
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

from .processes import process_options, stop_process_tree
from .system_paths import windows_reveal_file
from .user_data import UserDataError

logger = logging.getLogger(__name__)


async def command(argv, timeout=15):
    process = await asyncio.create_subprocess_exec(
        *argv,
        **process_options(),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        async with asyncio.timeout(timeout):
            out, _ = await process.communicate()
        if process.returncode:
            raise UserDataError(
                "系统未能完成操作，请检查文件权限后重试。", "native_open_failed"
            )
        return out.decode("utf-8-sig").strip()
    finally:
        if process.returncode is None:
            import signal

            await stop_process_tree(process, getattr(signal, "SIGKILL", signal.SIGTERM))
            await process.wait()


async def choose_directory():
    if sys.platform == "darwin":
        # 用户取消返回空字符串，避免把正常退出记作失败。
        script = 'try\nreturn POSIX path of (choose folder with prompt "选择输出文件夹")\non error number -128\nreturn ""\nend try'
        return await command(["osascript", "-e", script], 180)
    if sys.platform == "win32":
        script = (
            "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new(); "
            "Add-Type -AssemblyName System.Windows.Forms; "
            "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog; "
            '$dialog.Description = "选择输出文件夹"; '
            'try { if ($dialog.ShowDialog() -eq "OK") { '
            "[Console]::Write($dialog.SelectedPath) } } finally { $dialog.Dispose() }"
        )
        return await command(
            ["powershell.exe", "-NoProfile", "-STA", "-Command", script], 180
        )
    raise UserDataError("当前系统不支持目录选择窗口。", "picker_unavailable")


def local_path(target, workspace=None):
    """接收本机 URL 引用，统一解码一次；文件系统路径须先转换为 URI。"""
    raw = target.strip()
    file_uri = raw.lower().startswith("file:")
    if file_uri:
        url = urlsplit(raw)
        if url.netloc not in {"", "localhost"} or url.query or url.fragment:
            raise UserDataError(
                "不支持此文件地址，请使用本机完整路径。", "invalid_file_url"
            )
        raw = url.path
    try:
        raw = unquote(raw, errors="strict")
    except UnicodeDecodeError as error:
        raise UserDataError("文件地址编码无效，请检查链接。", "invalid_path") from error
    if (
        file_uri
        and sys.platform == "win32"
        and len(raw) > 3
        and raw[0] == "/"
        and raw[2] == ":"
    ):
        raw = raw[1:]
    if raw.startswith(("//", "\\\\")):
        raise UserDataError("请使用本机文件路径。", "invalid_path")
    if not raw or any(ord(c) < 32 or ord(c) == 127 for c in raw):
        raise UserDataError("文件路径无效。", "invalid_path")
    path = Path(raw).expanduser()
    if not path.is_absolute():
        if not workspace:
            raise UserDataError(
                "无法确定这条回复的工作区，请使用完整文件路径。", "workspace_unknown"
            )
        path = Path(workspace) / path
    return path.resolve()


def target_url(target):
    try:
        return urlsplit(target)
    except ValueError as error:
        raise UserDataError("地址格式无效。", "invalid_url") from error


def resolve_file_target(target, workspace=None):
    parsed = target_url(target)
    # Windows 盘符不是 URI 协议，其他协议不能进入本机文件操作。
    if (
        parsed.scheme
        and parsed.scheme != "file"
        and not re.match(r"^[a-z]:(?:[/\\]|%2f|%5c)", target, re.IGNORECASE)
    ):
        raise UserDataError("不支持打开这种链接。", "unsupported_link")
    return local_path(target, workspace)


async def open_default(target):
    if sys.platform == "darwin":
        await command(["open", target])
    elif sys.platform == "win32":
        await asyncio.to_thread(os.startfile, target)
    else:
        await command(["xdg-open", target])


def check_document_open(path):
    # 消息里的程序和脚本仍只能定位；“打开文件”用于交付文档，不执行程序。
    executable_extensions = {
        ".exe",
        ".com",
        ".bat",
        ".cmd",
        ".ps1",
        ".vbs",
        ".vbe",
        ".js",
        ".jse",
        ".wsf",
        ".wsh",
        ".msi",
        ".msix",
        ".appx",
        ".scr",
        ".lnk",
        ".url",
        ".reg",
        ".app",
        ".command",
        ".sh",
        ".bash",
        ".zsh",
        ".py",
        ".pl",
        ".rb",
        ".workflow",
        ".scpt",
    }
    if path.suffix.lower() in executable_extensions or (
        sys.platform != "win32" and path.is_file() and os.access(path, os.X_OK)
    ):
        raise UserDataError(
            "此文件是程序或脚本，请使用「打开文件路径」查看。",
            "executable_open_blocked",
        )


async def open_target(target, workspace=None, action="reveal"):
    if action not in {"reveal", "open"}:
        raise UserDataError("不支持此文件操作。", "invalid_path_action")
    parsed = target_url(target)
    if parsed.scheme in {"http", "https"}:
        if (
            not parsed.hostname
            or parsed.username
            or parsed.password
            or any(ord(c) < 32 for c in target)
        ):
            raise UserDataError("网页地址无效。", "invalid_url")
        await open_default(target)
        return
    path = resolve_file_target(target, workspace)
    if not path.exists():
        raise UserDataError(
            "文件或文件夹已不存在，请确认是否移动或删除。", "path_missing"
        )
    if action == "open":
        check_document_open(path)
        await open_default(str(path))
    elif sys.platform == "darwin":
        await command(["open", *([] if path.is_dir() else ["-R"]), str(path)])
    elif sys.platform == "win32":
        if path.is_dir():
            await asyncio.to_thread(os.startfile, str(path))
        else:
            try:
                async with asyncio.timeout(15):
                    await asyncio.to_thread(windows_reveal_file, path)
            except (OSError, TimeoutError) as error:
                logger.exception("Windows file reveal failed.")
                raise UserDataError(
                    "无法在资源管理器中定位文件，请重试或复制文件路径手动打开。",
                    "native_reveal_failed",
                ) from error
    else:
        await command(["xdg-open", str(path if path.is_dir() else path.parent)])
