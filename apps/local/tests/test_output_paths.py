"""路径配置、系统打开及会话权限；不调用真实模型。"""

import asyncio
import os
import sys
from copy import deepcopy
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from solvemate_local import native_paths, output_paths, path_routes
from solvemate_local.adapters.codex import CodexAdapter
from solvemate_local.adapters.codex_process import CodexProcess
from solvemate_local.adapters.dsh_process import DshProcess
from solvemate_local.main import create_app
from solvemate_local.output_paths import OutputPaths
from solvemate_local.user_data import UserData, UserDataError


@pytest.fixture
def native_calls(monkeypatch):
    """拦截实际系统启动边界，保留宿主系统的路径及权限语义。"""
    calls = []

    async def launch(argv, timeout=15):
        calls.append(argv)
        return ""

    monkeypatch.setattr(native_paths, "command", launch)
    monkeypatch.setattr(
        native_paths,
        "windows_reveal_file",
        lambda path: calls.append(["shell-reveal", str(path)]),
    )
    monkeypatch.setattr(
        native_paths.os,
        "startfile",
        lambda target: calls.append(["startfile", target]),
        raising=False,
    )
    return calls


def open_arguments(target):
    launcher = {"darwin": "open", "win32": "startfile"}.get(sys.platform, "xdg-open")
    return [launcher, str(target)]


def reveal_arguments(path):
    if sys.platform == "darwin":
        return ["open", *([] if path.is_dir() else ["-R"]), str(path)]
    if sys.platform == "win32":
        return (
            ["startfile", str(path)] if path.is_dir() else ["shell-reveal", str(path)]
        )
    return ["xdg-open", str(path if path.is_dir() else path.parent)]


def test_configuration_is_one_row_and_rechecks_write_access(tmp_path, monkeypatch):
    monkeypatch.setattr(
        output_paths, "documents_directory", lambda: tmp_path / "Documents"
    )
    user = UserData(tmp_path / "data")
    paths = OutputPaths(user, tmp_path / "workspace")
    default = tmp_path / "Documents/SolveMate"
    assert paths.info()["output"] == str(default)
    assert not default.exists()
    assert paths.execution_directory() == default
    chosen = tmp_path / "输出 文件"
    chosen.mkdir()
    paths.save(str(chosen), None)
    assert (
        user.db.execute(
            "SELECT count(*) FROM metadata WHERE id='outputDirectory'"
        ).fetchone()[0]
        == 1
    )
    with pytest.raises(UserDataError, match="其他窗口"):
        paths.save(None, None)
    user.close()
    user = UserData(tmp_path / "data")
    paths = OutputPaths(user, tmp_path / "workspace")
    assert paths.info()["configured"] == str(chosen)
    original = paths.writable
    monkeypatch.setattr(
        paths, "writable", lambda _: (_ for _ in ()).throw(PermissionError("denied"))
    )
    with pytest.raises(UserDataError, match="不可写"):
        paths.execution_directory()
    with pytest.raises(UserDataError, match="不可写"):
        paths.save(str(chosen), str(chosen))
    assert paths.configured() == str(chosen)
    monkeypatch.setattr(paths, "writable", original)
    assert paths.save(None, str(chosen))["output"] == str(default)
    user.close()


def test_unavailable_system_directory_preserves_configuration(tmp_path, monkeypatch):
    from subprocess import TimeoutExpired

    user = UserData(tmp_path / "data")
    paths = OutputPaths(user, tmp_path / "workspace")
    monkeypatch.setattr(
        output_paths,
        "documents_directory",
        lambda: (_ for _ in ()).throw(TimeoutExpired("osascript", 8)),
    )
    with pytest.raises(UserDataError, match="系统文稿目录"):
        paths.info()
    assert paths.configured() is None
    user.close()


@pytest.mark.parametrize(
    "target",
    [
        "javascript:alert(1)",
        "data:text/html,x",
        "https://[broken",
        "https://user:pass@example.com",
        "file://remote/path",
        "//remote/path",
        "bad\x00file",
        "/tmp/bad%00file",
        "%2f%2fremote/path",
        "file:%5C%5Cremote/path",
        "/tmp/%FFfile",
    ],
)
def test_invalid_target_never_launches_a_process(tmp_path, target, monkeypatch):
    calls = []

    async def launch(*args):
        calls.append(args)

    monkeypatch.setattr(native_paths, "command", launch)
    with pytest.raises(UserDataError):
        asyncio.run(native_paths.open_target(target, tmp_path))
    assert not calls


def test_file_folder_uri_relative_and_web_use_native_arguments(tmp_path, native_calls):
    file = tmp_path / "结果 $(touch nope).pdf"
    file.write_text("test", encoding="utf-8")
    for target in (str(file), file.as_uri(), file.name):
        asyncio.run(native_paths.open_target(target, str(tmp_path)))
        assert native_calls[-1] == reveal_arguments(file)
    asyncio.run(native_paths.open_target(str(tmp_path)))
    assert native_calls[-1] == reveal_arguments(tmp_path)
    asyncio.run(native_paths.open_target("https://example.org/report?a=1"))
    assert native_calls[-1] == open_arguments("https://example.org/report?a=1")
    with pytest.raises(UserDataError, match="工作区"):
        asyncio.run(native_paths.open_target(file.name))
    with pytest.raises(UserDataError, match="不存在"):
        asyncio.run(native_paths.open_target(str(tmp_path / "missing")))


def test_directory_picker_cancel_and_windows_select(
    tmp_path, monkeypatch, native_calls
):
    for platform in ("darwin", "win32"):
        monkeypatch.setattr(native_paths, "sys", SimpleNamespace(platform=platform))
        assert asyncio.run(native_paths.choose_directory()) == ""
    file = tmp_path / "result.exe"
    file.write_text("never run", encoding="utf-8")
    asyncio.run(native_paths.open_target(str(file)))
    assert native_calls[-1] == ["shell-reveal", str(file)]


@pytest.mark.parametrize(
    "name", ["回答要求.pptx", "回答 要求.pptx", "结果%20文件.pdf", "结果#1&.pdf"]
)
def test_message_path_encoding_decodes_once(tmp_path, name, native_calls):
    from urllib.parse import quote

    file = tmp_path / name
    file.write_text("keep", encoding="utf-8")
    # 同时存在解码后近似名称时，含字面百分号的文件不能被错误定位。
    if "%20" in name:
        (tmp_path / name.replace("%20", " ")).write_text("different", encoding="utf-8")
    for target in (
        quote(str(file)),
        file.as_uri(),
        quote(name),
        "file:./" + quote(name),
    ):
        asyncio.run(native_paths.open_target(target, str(tmp_path)))
        assert native_calls[-1] == reveal_arguments(file)
    assert file.read_text(encoding="utf-8") == "keep"


def test_encoded_query_and_fragment_are_filename_characters(tmp_path):
    from urllib.parse import quote

    # URI 解码不要求文件存在；问号在 Windows 文件名中无效，但不能被当成 URI 查询吞掉。
    name = "结果#1?.pdf"
    expected = (tmp_path / name).resolve()
    assert (
        native_paths.resolve_file_target("file:./" + quote(name), tmp_path) == expected
    )
    for target in ("file:./结果.pdf?query", "file:./结果.pdf#fragment"):
        with pytest.raises(UserDataError, match="不支持此文件地址"):
            native_paths.resolve_file_target(target, tmp_path)


def test_deleted_document_can_be_resolved_but_not_opened(tmp_path, native_calls):
    file = tmp_path / "deleted.pdf"
    file.write_bytes(b"document")
    asyncio.run(native_paths.open_target(file.as_uri(), action="open"))
    assert native_calls == [open_arguments(file)]
    file.unlink()
    assert native_paths.resolve_file_target(file.as_uri()) == file
    for action in ("open", "reveal"):
        with pytest.raises(UserDataError, match="不存在"):
            asyncio.run(native_paths.open_target(file.as_uri(), action=action))
    assert len(native_calls) == 1


def test_dsh_hosts_get_separate_output_permissions(tmp_path):
    received = []

    class Host:
        def __init__(self, executable, workspace, home, rows):
            received.append(deepcopy(rows))

        async def start(self):
            pass

        async def close(self):
            pass

    async def scenario():
        process = DshProcess(
            "unused", str(tmp_path), harness_home=tmp_path, host_factory=Host
        )
        process.rows = [{"id": "other", "config": {"preserved": True}}]
        for directory in (tmp_path / "one", tmp_path / "two"):
            host = await process.host(str(tmp_path), directory)
            await host.close()
        assert process.rows == [{"id": "other", "config": {"preserved": True}}]

    asyncio.run(scenario())
    assert received[0][-1]["config"]["additionalWritableRoots"] == [
        str(tmp_path / "one")
    ]
    assert received[1][-1]["config"]["additionalWritableRoots"] == [
        str(tmp_path / "two")
    ]


def test_codex_preserves_native_policy_and_replaces_previous_output():
    async def scenario():
        process = CodexProcess("unused", "/workspace")
        policy = {
            "type": "workspaceWrite",
            "writableRoots": ["/workspace"],
            "networkAccess": True,
            "excludeTmpdirEnvVar": True,
        }
        process.sandbox_policies["sid"] = policy
        adapter = CodexAdapter()
        await adapter.configure_output(process, "sid", "/first")
        await adapter.configure_output(process, "sid", "/second")
        assert process.turn_sandbox["sid"] == {
            **policy,
            "writableRoots": ["/workspace", "/second"],
        }
        assert policy["writableRoots"] == ["/workspace"]
        process.sandbox_policies["sid"] = {"type": "readOnly"}
        await adapter.configure_output(process, "sid", "/output")
        assert "sid" not in process.turn_sandbox

    asyncio.run(scenario())


def test_paths_api_uses_local_data_and_validates_writes(tmp_path, monkeypatch):
    from test_service import HEADERS

    monkeypatch.setattr(
        output_paths, "documents_directory", lambda: tmp_path / "Documents"
    )
    opened = []

    async def open_target(target, workspace=None, action="reveal"):
        opened.append((target, workspace, action))

    monkeypatch.setattr(path_routes, "open_target", open_target)
    monkeypatch.setattr(
        path_routes, "choose_directory", lambda: asyncio.sleep(0, result="")
    )
    app = create_app(tmp_path / "ai", user_directory=tmp_path / "user")
    with TestClient(app, headers=HEADERS) as client:
        first = client.get("/local-api/v1/user/paths")
        assert first.status_code == 200
        info = first.json()
        assert client.post("/local-api/v1/user/paths/choose", json={}).json() == {
            "path": None
        }
        assert (
            client.put(
                "/local-api/v1/user/paths", json={"workspace": "/wrong"}
            ).status_code
            == 422
        )
        chosen = tmp_path / "chosen"
        chosen.mkdir()
        assert (
            client.put(
                "/local-api/v1/user/paths", json={"path": str(chosen), "expected": None}
            ).status_code
            == 200
        )
        assert (
            client.get("/local-api/v1/user/paths").json()["workspace"]
            == info["workspace"]
        )
        assert (
            client.post(
                "/local-api/v1/user/paths/open", json={"kind": "output"}
            ).status_code
            == 200
        )
        assert opened[-1][0] == chosen.as_uri()
        assert (
            client.post(
                "/local-api/v1/user/open", json={"target": "https://example.org"}
            ).status_code
            == 200
        )
        assert opened[-1] == ("https://example.org", None, "reveal")

        async def unavailable_picker():
            raise TimeoutError("dialog timeout")

        monkeypatch.setattr(path_routes, "choose_directory", unavailable_picker)
        failure = client.post("/local-api/v1/user/paths/choose", json={})
        assert failure.json()["code"] == "directory_picker_failed"
        assert client.get("/local-api/v1/user/paths").json()["configured"] == str(
            chosen
        )


def test_relative_message_path_uses_original_execution_not_current_workspace(tmp_path):
    import json
    from types import SimpleNamespace

    from solvemate_local.store import Store

    user = UserData(tmp_path / "user")
    store = Store(tmp_path / "ai")
    app = SimpleNamespace(
        state=SimpleNamespace(user=user, ai=SimpleNamespace(store=store))
    )
    turn = {
        "id": "t",
        "conversationId": "c",
        "assistantMessageId": "reply",
        "userMessageId": "question",
        "dispatch": {"workingDirectory": str(tmp_path / "original")},
    }
    with store.db:
        store.db.execute(
            "INSERT INTO turns VALUES (?,?,?)", ("t", "c", json.dumps(turn))
        )
    assert path_routes.message_workspace(app, "c", "reply") == str(
        tmp_path / "original"
    )
    assert path_routes.message_workspace(app, "other", "reply") is None
    assert path_routes.message_workspace(app, "c", "unknown") is None
    store.close()
    user.close()


def test_native_command_timeout_stops_child_and_nonzero_reports_failure(monkeypatch):
    import sys

    spawned = []
    original = asyncio.create_subprocess_exec

    async def capture(*args, **kwargs):
        process = await original(*args, **kwargs)
        spawned.append(process)
        return process

    monkeypatch.setattr(asyncio, "create_subprocess_exec", capture)

    async def scenario():
        with pytest.raises(TimeoutError):
            await native_paths.command(
                [sys.executable, "-c", "import time; time.sleep(60)"], 0.05
            )
        assert spawned[0].returncode is not None
        with pytest.raises(UserDataError, match="系统未能完成"):
            await native_paths.command([sys.executable, "-c", "raise SystemExit(1)"])

    asyncio.run(scenario())


@pytest.mark.parametrize("platform", ["darwin", "win32", "linux"])
def test_file_menu_distinguishes_open_and_reveal(tmp_path, monkeypatch, platform):
    file = tmp_path / "结果%20 文件.pptx"
    file.write_bytes(b"presentation")
    calls = []

    async def launch(argv, timeout=15):
        calls.append(argv)

    # 此用例验证各系统启动参数；真实 URI/权限规则由宿主平台的集成用例验证。
    monkeypatch.setattr(native_paths, "local_path", lambda target, workspace=None: file)
    monkeypatch.setattr(
        native_paths,
        "os",
        SimpleNamespace(
            X_OK=os.X_OK,
            access=lambda path, mode: False,
        ),
    )
    monkeypatch.setattr(native_paths, "sys", SimpleNamespace(platform=platform))
    monkeypatch.setattr(native_paths, "command", launch)
    monkeypatch.setattr(
        native_paths,
        "windows_reveal_file",
        lambda path: calls.append(["shell-reveal", str(path)]),
    )
    monkeypatch.setattr(
        native_paths.os,
        "startfile",
        lambda target: calls.append(["startfile", target]),
        raising=False,
    )
    asyncio.run(native_paths.open_target(file.as_uri()))
    assert (
        calls[-1]
        == {
            "darwin": ["open", "-R", str(file)],
            "win32": ["shell-reveal", str(file)],
            "linux": ["xdg-open", str(tmp_path)],
        }[platform]
    )
    asyncio.run(native_paths.open_target(file.as_uri(), action="open"))
    assert calls[-1] == [
        {"darwin": "open", "win32": "startfile", "linux": "xdg-open"}[platform],
        str(file),
    ]
    assert native_paths.resolve_file_target(file.as_uri()) == file
    file.unlink()
    assert native_paths.resolve_file_target(file.as_uri()) == file
    before = len(calls)
    for action in ("open", "reveal"):
        with pytest.raises(UserDataError, match="不存在"):
            asyncio.run(native_paths.open_target(file.as_uri(), action=action))
    assert len(calls) == before


def test_open_program_is_rejected_but_reveal_and_copy_remain_available(
    tmp_path, native_calls
):
    names = ["program.exe", "script.command"]
    # 无扩展名文件仅在 POSIX 系统通过执行位识别；Windows 没有此权限语义。
    if os.name == "posix":
        names.append("tool")
    for name in names:
        file = tmp_path / name
        file.write_text("do not execute", encoding="utf-8")
        if name == "tool":
            file.chmod(0o755)
        with pytest.raises(UserDataError, match="程序或脚本"):
            asyncio.run(native_paths.open_target(file.as_uri(), action="open"))
        assert native_paths.resolve_file_target(file.as_uri()) == file
        asyncio.run(native_paths.open_target(file.as_uri()))
        assert native_calls[-1] == reveal_arguments(file)
    assert len(native_calls) == len(names)


def test_file_actions_api_resolves_original_workspace_and_reports_failures(
    tmp_path, monkeypatch, native_calls
):
    from test_service import HEADERS

    original = tmp_path / "原工作区"
    original.mkdir()
    file = original / "结果%20 文件.pptx"
    file.write_bytes(b"presentation")
    seen = []

    def workspace(app, conversation_id, message_id):
        seen.append((conversation_id, message_id))
        return str(original) if (conversation_id, message_id) == ("c", "m") else None

    monkeypatch.setattr(path_routes, "message_workspace", workspace)
    calls = native_calls
    app = create_app(tmp_path / "ai", user_directory=tmp_path / "user")
    with TestClient(app, headers=HEADERS) as client:
        body = {
            "target": "./%E7%BB%93%E6%9E%9C%2520%20%E6%96%87%E4%BB%B6.pptx",
            "conversationId": "c",
            "messageId": "m",
        }
        response = client.post("/local-api/v1/user/paths/resolve", json=body)
        assert response.status_code == 200
        assert response.json() == {"path": str(file)}
        assert not calls
        assert (
            client.post(
                "/local-api/v1/user/open", json={**body, "action": "open"}
            ).status_code
            == 200
        )
        assert calls[-1] == open_arguments(file)
        assert client.post("/local-api/v1/user/open", json=body).status_code == 200
        assert calls[-1] == reveal_arguments(file)
        assert all(pair == ("c", "m") for pair in seen)
        assert (
            client.post(
                "/local-api/v1/user/open", json={**body, "action": "execute"}
            ).status_code
            == 422
        )
        assert (
            client.post(
                "/local-api/v1/user/paths/resolve",
                json={**body, "messageId": "missing"},
            ).json()["code"]
            == "workspace_unknown"
        )
        for target in (
            "https://example.org",
            "javascript:alert(1)",
            "file://remote/path",
        ):
            assert (
                client.post(
                    "/local-api/v1/user/paths/resolve", json={"target": target}
                ).status_code
                == 422
            )

        async def fail(*args):
            raise OSError("cannot launch")

        def fail_startfile(*args):
            raise OSError("cannot launch")

        with monkeypatch.context() as unavailable:
            unavailable.setattr(native_paths, "command", fail)
            unavailable.setattr(
                native_paths.os, "startfile", fail_startfile, raising=False
            )
            assert (
                client.post(
                    "/local-api/v1/user/open", json={**body, "action": "open"}
                ).json()["code"]
                == "native_open_failed"
            )
        assert client.post(
            "/local-api/v1/user/open", json={**body, "action": "open"}
        ).json() == {"opened": True}
