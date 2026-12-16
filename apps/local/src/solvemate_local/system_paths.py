import ctypes
import os
import subprocess
import sys
from pathlib import Path
from uuid import UUID


def windows_known_folder(identifier):
    """读取 Windows 用户目录，尊重系统重定向并释放 Shell 返回的内存。"""
    try:
        shell = ctypes.WinDLL("shell32", use_last_error=True)
        ole = ctypes.WinDLL("ole32", use_last_error=True)
        shell.SHGetKnownFolderPath.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint32,
            ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_void_p),
        ]
        shell.SHGetKnownFolderPath.restype = ctypes.c_int32
        ole.CoTaskMemFree.argtypes = [ctypes.c_void_p]
        ole.CoTaskMemFree.restype = None
        folder = (ctypes.c_byte * 16).from_buffer_copy(UUID(identifier).bytes_le)
        result = ctypes.c_void_p()
        try:
            status = shell.SHGetKnownFolderPath(
                ctypes.byref(folder), 0, None, ctypes.byref(result)
            )
            if status == 0 and result.value:
                return ctypes.wstring_at(result.value)
        finally:
            if result.value:
                ole.CoTaskMemFree(result)
    except (AttributeError, OSError):
        pass
    return ""


def downloads_directory():
    if sys.platform == "win32":
        value = windows_known_folder("374DE290-123F-4565-9164-39C4925E467B")
        if value:
            return Path(value)
        # 系统 API 失败时不写入猜测目录，避免把成功文件保存到用户找不到的位置。
        raise OSError("Windows Downloads folder is unavailable.")
    if sys.platform == "linux":
        config = (
            Path(os.environ.get("XDG_CONFIG_HOME", str(Path.home() / ".config")))
            / "user-dirs.dirs"
        )
        if config.is_file():
            for line in config.read_text(encoding="utf-8").splitlines():
                if line.startswith('XDG_DOWNLOAD_DIR="') and line.endswith('"'):
                    value = Path(
                        line.split('"', 2)[1].replace("$HOME", str(Path.home()))
                    )
                    if value.is_absolute():
                        return value
    return Path.home() / "Downloads"


def documents_directory():
    """读取系统文稿目录；Windows 尊重重定向，macOS 由系统服务返回。"""
    if sys.platform == "win32":
        value = windows_known_folder("FDD39AD0-238F-46AF-ADB4-6C85480369C7")
        if not value:
            raise OSError("Windows Documents folder is unavailable.")
        return Path(value)
    if sys.platform == "darwin":
        result = subprocess.run(
            ["osascript", "-e", "POSIX path of (path to documents folder)"],
            capture_output=True,
            check=True,
            timeout=8,
            encoding="utf-8",
        )
        return Path(result.stdout.strip())
    return Path.home() / "Documents"


def _request_windows_reveal(path):
    """用完整 Unicode 路径定位文件；Shell API 的 HRESULT 表示请求是否成功。"""
    shell = ctypes.WinDLL("shell32", use_last_error=True)
    ole = ctypes.WinDLL("ole32", use_last_error=True)
    ole.CoInitializeEx.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    ole.CoInitializeEx.restype = ctypes.c_int32
    ole.CoUninitialize.argtypes = []
    ole.CoUninitialize.restype = None
    ole.CoTaskMemFree.argtypes = [ctypes.c_void_p]
    ole.CoTaskMemFree.restype = None
    shell.SHParseDisplayName.argtypes = [
        ctypes.c_wchar_p,
        ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.c_uint32,
        ctypes.POINTER(ctypes.c_uint32),
    ]
    shell.SHParseDisplayName.restype = ctypes.c_int32
    shell.ILFindLastID.argtypes = [ctypes.c_void_p]
    shell.ILFindLastID.restype = ctypes.c_void_p
    shell.ILClone.argtypes = [ctypes.c_void_p]
    shell.ILClone.restype = ctypes.c_void_p
    shell.ILRemoveLastID.argtypes = [ctypes.c_void_p]
    shell.ILRemoveLastID.restype = ctypes.c_int
    shell.ILFree.argtypes = [ctypes.c_void_p]
    shell.ILFree.restype = None
    shell.SHOpenFolderAndSelectItems.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint32,
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.c_uint32,
    ]
    shell.SHOpenFolderAndSelectItems.restype = ctypes.c_int32

    def checked(status, operation):
        if ctypes.c_int32(status).value < 0:
            raise OSError(f"{operation} failed (HRESULT 0x{status & 0xFFFFFFFF:08X})")

    status = ole.CoInitializeEx(None, 2)  # COINIT_APARTMENTTHREADED
    initialized = ctypes.c_int32(status).value >= 0
    # 工作线程已由其他组件初始化时沿用其 COM 上下文，只释放本函数取得的引用。
    if not initialized and status & 0xFFFFFFFF != 0x80010106:  # RPC_E_CHANGED_MODE
        checked(status, "CoInitializeEx")
    item = ctypes.c_void_p()
    folder = None
    try:
        checked(
            shell.SHParseDisplayName(str(path), None, ctypes.byref(item), 0, None),
            "SHParseDisplayName",
        )
        if not item.value:
            raise OSError("SHParseDisplayName returned an empty item identifier")
        # 明确指定父目录与选中项。子项借用完整 PIDL 的末段，只裁剪副本。
        child = shell.ILFindLastID(item)
        if not child:
            raise OSError("ILFindLastID returned no child")
        folder = shell.ILClone(item)
        if not folder:
            raise OSError("ILClone failed to copy the item identifier")
        if not shell.ILRemoveLastID(folder):
            raise OSError("ILRemoveLastID could not resolve the parent folder")
        children = (ctypes.c_void_p * 1)(child)
        checked(
            shell.SHOpenFolderAndSelectItems(folder, 1, children, 0),
            "SHOpenFolderAndSelectItems",
        )
    finally:
        if folder:
            shell.ILFree(folder)
        if item.value:
            ole.CoTaskMemFree(item)
        if initialized:
            ole.CoUninitialize()


# 首次打开目录时，Shell 可能在文件列表就绪前接受定位请求。只在目标目录的
# 视图中补选一次，随后只读核对，避免反复抢回用户的选择。
_CONFIRM_SELECTION = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$path = $env:SOLVEMATE_REVEAL_FILE
$directory = [IO.Path]::GetDirectoryName($path)
$name = [IO.Path]::GetFileName($path)
$shell = New-Object -ComObject Shell.Application
$watch = [Diagnostics.Stopwatch]::StartNew()
$requested = $false
do {
    $views = [Collections.Generic.List[object]]::new()
    foreach ($window in $shell.Windows()) {
        $view = $window.Document
        if (!$window.Busy -and $view.Folder.Self.Path -eq $directory) { $views.Add($view) }
    }
    foreach ($view in $views) {
        $selected = $view.SelectedItems()
        if ($selected.Count -eq 1) {
            $actual = $selected.Item(0).Path
            if ($actual -eq $path) {
                [Console]::Write($actual)
                return
            }
        }
        if ($requested -or $views.Count -ne 1 -or $selected.Count -ne 0) { continue }
        $item = $view.Folder.ParseName($name)
        if ($item.Path -eq $path -and $view.Folder.Self.Path -eq $directory) {
            # SVSI_SELECT | SVSI_DESELECTOTHERS | SVSI_ENSUREVISIBLE | SVSI_FOCUSED
            $view.SelectItem($item, 1 -bor 4 -bor 8 -bor 16)
            $requested = $true
        }
    }
    Start-Sleep -Milliseconds 75
} while ($watch.ElapsedMilliseconds -lt 8000)
throw "Explorer selection not confirmed. Views: $($views.Count), requested: $requested"
"""


def windows_reveal_file(path):
    """请求定位后按完整路径核对资源管理器实际选中的文件。"""
    _request_windows_reveal(path)
    powershell = (
        Path(os.environ["SystemRoot"])
        / "System32"
        / "WindowsPowerShell"
        / "v1.0"
        / "powershell.exe"
    )
    try:
        # 文件路径仅作为数据传给系统自带的 PowerShell，不拼入命令。
        result = subprocess.run(
            [
                str(powershell),
                "-NoProfile",
                "-NonInteractive",
                "-STA",
                "-Command",
                _CONFIRM_SELECTION,
            ],
            env={**os.environ, "SOLVEMATE_REVEAL_FILE": str(path)},
            creationflags=subprocess.CREATE_NO_WINDOW,
            capture_output=True,
            check=False,
            timeout=12,
        )
    except subprocess.TimeoutExpired as error:
        raise TimeoutError("Explorer selection check timed out") from error
    actual = result.stdout.decode("utf-8", errors="replace")
    if result.returncode or os.path.normcase(actual) != os.path.normcase(str(path)):
        detail = result.stderr.decode("utf-8", errors="replace").strip()
        raise OSError(f"Explorer did not confirm file selection. {detail}")
