"""Windows 文件定位的原生边界，不通过 Explorer 退出码推测结果。"""

import asyncio
import ctypes
import subprocess
from types import SimpleNamespace

import pytest

from solvemate_local import native_paths, system_paths
from solvemate_local.user_data import UserDataError


@pytest.fixture
def shell_api(monkeypatch):
    calls = []
    status = {"initialize": 0, "parse": 0, "select": 0, "item": 0x123456789AB}

    def initialize(*args):
        calls.append(("initialize", args))
        return status["initialize"]

    def parse(path, context, result, attrs, output):
        calls.append(("parse", path))
        ctypes.cast(result, ctypes.POINTER(ctypes.c_void_p))[0] = status["item"]
        return status["parse"]

    status.update(child=0x123456789CD, folder=0x223456789AB, remove=1)

    def select(item, count, children, flags):
        calls.append(("select", item, count, list(children), flags))
        return status["select"]

    def free(item):
        calls.append(("free", item.value))

    def uninitialize():
        calls.append(("uninitialize",))

    def shell_call(name, value):
        calls.append((name, value))
        return status.get(name)

    shell = SimpleNamespace(
        SHParseDisplayName=parse,
        ILFindLastID=lambda item: shell_call("child", item.value),
        ILClone=lambda item: shell_call("folder", item.value),
        ILRemoveLastID=lambda folder: shell_call("remove", folder),
        ILFree=lambda folder: shell_call("free_folder", folder),
        SHOpenFolderAndSelectItems=select,
    )
    ole = SimpleNamespace(
        CoInitializeEx=initialize, CoTaskMemFree=free, CoUninitialize=uninitialize
    )
    monkeypatch.setattr(
        system_paths.ctypes,
        "WinDLL",
        lambda name, **kwargs: shell if name == "shell32" else ole,
        raising=False,
    )

    def confirm(argv, *, env, creationflags, capture_output, check, timeout):
        path = env["SOLVEMATE_REVEAL_FILE"]
        assert all(path not in argument for argument in argv)
        assert creationflags == subprocess.CREATE_NO_WINDOW
        assert capture_output and not check and 0 < timeout < 15
        calls.append(("confirm", path))
        if status.get("timeout"):
            raise subprocess.TimeoutExpired(argv, timeout)
        return subprocess.CompletedProcess(
            argv, status.get("exit", 0), status.get("selected", path).encode(), b""
        )

    monkeypatch.setenv("SystemRoot", r"C:\Windows")
    monkeypatch.setattr(subprocess, "CREATE_NO_WINDOW", 0x08000000, raising=False)
    monkeypatch.setattr(subprocess, "run", confirm)
    return calls, status


@pytest.mark.parametrize(
    "name", ["Qwen-Drive-1.0 论文精读课件.pptx", "结果%20, 空格 & 括号(1).pptx"]
)
def test_full_unicode_path_reaches_shell_without_command_parsing(shell_api, name):
    calls, _ = shell_api
    path = "C:\\用户 文档\\SolveMate\\" + name
    system_paths.windows_reveal_file(path)
    assert calls == [
        ("initialize", (None, 2)),
        ("parse", path),
        ("child", 0x123456789AB),
        ("folder", 0x123456789AB),
        ("remove", 0x223456789AB),
        ("select", 0x223456789AB, 1, [0x123456789CD], 0),
        ("free_folder", 0x223456789AB),
        ("free", 0x123456789AB),
        ("uninitialize",),
        ("confirm", path),
    ]


@pytest.mark.parametrize(
    "response",
    [
        {"selected": ""},
        {"selected": r"C:\其他\课件.pptx"},
        {"exit": 1},
        {"timeout": True},
    ],
)
def test_shell_success_requires_confirmation_of_the_exact_file(shell_api, response):
    calls, status = shell_api
    status.update(response)
    path = r"C:\资料\课件.pptx"
    with pytest.raises(OSError, match="Explorer"):
        system_paths.windows_reveal_file(path)
    assert calls[-1] == ("confirm", path)


@pytest.mark.parametrize("phase", ["parse", "select"])
def test_hresult_failure_is_not_reported_as_success_and_resources_are_freed(
    shell_api, phase
):
    calls, status = shell_api
    status[phase] = -2147024891  # E_ACCESSDENIED
    with pytest.raises(OSError, match="0x80070005"):
        system_paths.windows_reveal_file(r"C:\资料\结果.pptx")
    assert calls[-2:] == [("free", 0x123456789AB), ("uninitialize",)]
    if phase == "parse":
        assert not any(c[0] == "select" for c in calls)
    else:
        assert calls[-3] == ("free_folder", status["folder"])


@pytest.mark.parametrize("phase", ["child", "folder", "remove"])
def test_invalid_shell_item_releases_only_owned_identifiers(shell_api, phase):
    calls, status = shell_api
    status[phase] = 0
    with pytest.raises(OSError):
        system_paths.windows_reveal_file(r"C:\资料\结果.pptx")
    assert not any(call[0] == "select" for call in calls)
    assert [call for call in calls if call[0].startswith("free")] == (
        ([("free_folder", status["folder"])] if phase == "remove" else [])
        + [("free", status["item"])]
    )
    assert calls[-1] == ("uninitialize",)


@pytest.mark.parametrize("code,uninitialize", [(1, True), (-2147417850, False)])
def test_existing_com_context_is_balanced(shell_api, code, uninitialize):
    calls, status = shell_api
    status["initialize"] = code
    system_paths.windows_reveal_file(r"C:\资料\结果.pptx")
    assert any(c[0] == "select" for c in calls)
    assert any(c[0] == "uninitialize" for c in calls) is uninitialize


def test_com_initialization_failure_stops_before_parse(shell_api):
    calls, status = shell_api
    status["initialize"] = -2147024891
    with pytest.raises(OSError, match="CoInitializeEx"):
        system_paths.windows_reveal_file(r"C:\结果.pptx")
    assert calls == [("initialize", (None, 2))]


def test_windows_reveal_keeps_failures_actionable(tmp_path, monkeypatch):
    file = tmp_path / "课件.pptx"
    file.write_bytes(b"pptx")
    monkeypatch.setattr(native_paths, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(native_paths, "local_path", lambda target, workspace=None: file)

    def fail(path):
        raise OSError("SHOpenFolderAndSelectItems failed (HRESULT 0x80004005)")

    monkeypatch.setattr(native_paths, "windows_reveal_file", fail)
    with pytest.raises(UserDataError, match="复制文件路径") as error:
        asyncio.run(native_paths.open_target(file.as_uri()))
    assert error.value.code == "native_reveal_failed"
    assert file.read_bytes() == b"pptx"
