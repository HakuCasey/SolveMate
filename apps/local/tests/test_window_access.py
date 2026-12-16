"""两个服务共用目录，窗口退出、写到一半和失效身份的交接。"""

import os
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect
from test_service import HEADERS
from test_user_data import data

from solvemate_local.main import create_app
from solvemate_local.user_data import UserDataError
from solvemate_local.window_access import HEADER, WindowAccess, record_keys

PATH = "/local-api/v1/user"
NOTE = {"kind": "notes", "id": "note-original"}
CHAT = {"kind": "conversations", "id": NOTE["id"]}


def sync(ws, store, *items):
    ws.send_json({"sequence": 1, "storeId": store, "items": list(items)})
    return ws.receive_json()


def test_handoff_between_services_and_reject_expired_window(tmp_path):
    with TestClient(create_app(user_directory=tmp_path)) as a:
        user = a.app.state.user
        initial = data()
        user.save(initial, 0)
        store = user.store_id
        note = initial["noteLibrary"]["notes"][0]
        write = {
            "storeId": store,
            "changes": [
                {
                    **NOTE,
                    "owner": "",
                    "before": {"position": 0, "value": note},
                    "after": {
                        "position": 0,
                        "value": {**note, "revision": 2, "content": "窗口甲保存"},
                    },
                }
            ],
        }
        with (
            TestClient(create_app(user_directory=tmp_path)) as b,
            b.websocket_connect(PATH + "/window", headers=HEADERS) as second,
        ):
            with a.websocket_connect(PATH + "/window", headers=HEADERS) as first:
                grant = sync(first, store, NOTE, NOTE)
                assert not grant["busy"]
                result = sync(second, store, NOTE, CHAT)
                assert result["busy"] == [NOTE]
                owner = {**HEADERS, HEADER: grant["token"]}
                reader = {**HEADERS, HEADER: result["token"]}
                for headers in [HEADERS, reader]:
                    denied = b.put(PATH + "/records", headers=headers, json=write)
                    assert denied.json()["code"] == "item_in_use"
                assert a.put(PATH + "/records", headers=owner, json=write).is_success
                assert (
                    a.post(
                        PATH + "/send-queue/" + CHAT["id"] + "/resume",
                        headers=owner,
                        json={},
                    ).json()["code"]
                    == "item_in_use"
                )
                assert not sync(first, store)["busy"]
                assert not sync(second, store, NOTE, CHAT)["busy"]
                assert sync(first, store, NOTE)["busy"] == [NOTE]
            assert (
                a.put(PATH + "/records", headers=owner, json=write).json()["code"]
                == "window_closed"
            )
            assert (
                user.state()["value"]["noteLibrary"]["notes"][0]["content"]
                == "窗口甲保存"
            )
        with a.websocket_connect(PATH + "/window", headers=HEADERS) as new:
            assert not sync(new, store, NOTE, CHAT)["busy"]


def test_close_during_commit_and_partial_batch_failure(tmp_path):
    with TestClient(create_app(user_directory=tmp_path)) as client:
        user = client.app.state.user
        access = user.access
        key = ("skills", "s")
        with client.websocket_connect(PATH + "/window", headers=HEADERS) as second:
            with client.websocket_connect(PATH + "/window", headers=HEADERS) as first:
                skill = {"kind": "skills", "id": "s"}
                owner = sync(first, user.store_id, skill)["token"]
                with access.write(owner, {key}):
                    sync(first, user.store_id)
                    assert sync(second, user.store_id, skill)["busy"] == [skill]
                assert not sync(second, user.store_id, skill)["busy"]

                with (
                    pytest.raises(UserDataError, match="其他窗口"),
                    access.write(owner, {("notes", "n"), key}),
                ):
                    pytest.fail("Batch must not start")
                assert not sync(first, user.store_id, {"kind": "notes", "id": "n"})[
                    "busy"
                ]
            with pytest.raises(WebSocketDisconnect):
                sync(second, "replaced-directory", skill)
        with access.write(None, {key}):
            pass


def test_process_crash_does_not_leave_lock(tmp_path):
    code = """
import sys
from pathlib import Path
from solvemate_local.window_access import WindowAccess
with WindowAccess(Path(sys.argv[1])).write(None,{("robots","id")}):
    print("held",flush=True)
    sys.stdin.read()
"""
    proc = subprocess.Popen(
        [sys.executable, "-c", code, str(tmp_path)],
        env={**os.environ, "PYTHONPATH": os.pathsep.join(sys.path)},
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
    )
    access = WindowAccess(tmp_path)
    try:
        assert proc.stdout.readline().strip() == b"held"

        with (
            pytest.raises(UserDataError, match="其他窗口"),
            access.write(None, {("robots", "id")}),
        ):
            pytest.fail("Already locked")
    finally:
        proc.kill()
        proc.wait(timeout=5)
    with access.write(None, {("robots", "id")}):
        pass


def test_record_ownership_excludes_order_and_unrelated_drafts():
    assert record_keys(
        [
            {"kind": kind, "owner": owner, "id": ident}
            for kind, owner, ident in [
                ("messages", "a", "msg"),
                ("turns", "b", "turn"),
                ("drafts", "", "conversation:c"),
                ("skillDrafts", "", "s"),
                ("order", "", "robots"),
                ("drafts", "", "ordinary-chat"),
            ]
        ],
        {"key": "conversation:d"},
    ) == {("skills", "s"), *(("conversations", c) for c in "abcd")}


def test_open_during_own_write_keeps_other_windows_out(tmp_path):
    with (
        TestClient(create_app(user_directory=tmp_path)) as client,
        client.websocket_connect(PATH + "/window", headers=HEADERS) as first,
        client.websocket_connect(PATH + "/window", headers=HEADERS) as second,
    ):
        user = client.app.state.user
        store = user.store_id
        token = sync(first, store)["token"]
        with user.access.write(token, {("notes", NOTE["id"])}):
            # 列表保存尚未结束即打开，关闭页签后又打开，仍是同一个窗口。
            assert not sync(first, store, NOTE)["busy"]
            sync(first, store)
            assert sync(second, store, NOTE)["busy"] == [NOTE]
            assert not sync(first, store, NOTE)["busy"]
        assert sync(second, store, NOTE)["busy"] == [NOTE]
        sync(first, store)
        assert not sync(second, store, NOTE)["busy"]
