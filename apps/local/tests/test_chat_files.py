import asyncio
import json
import shutil
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from test_backups import BASE, exported, inspected
from test_note_images import BINARY
from test_prompting import request
from test_service import HEADERS

from solvemate_local.chat_files import ChatFiles
from solvemate_local.main import create_app
from solvemate_local.prompting import prepare_prompt
from solvemate_local.user_data import UserDataError

ENDPOINT = "/local-api/v1/user/chat-files"


def upload(client, name="附件 文件.txt", content=b"file contents"):
    result = client.post(
        ENDPOINT, params={"name": name}, content=content, headers=BINARY
    )
    assert result.status_code == 201, result.text
    return result.json()


def test_files_survive_restore_and_directory_move(tmp_path):
    root = tmp_path / "original"
    with TestClient(create_app(user_directory=root), headers=HEADERS) as client:
        attachment = upload(client)
        second = upload(client, content=b"different")
        assert attachment["id"] != second["id"]
        location = client.get(f"{ENDPOINT}/{attachment['id']}").json()["path"]
        assert Path(location).read_bytes() == b"file contents"
        assert upload(client, "空文件.txt", b"")["size"] == 0
        assert upload(client, "中" * 200 + ".txt")["name"].endswith(".txt")
        archive = exported(client)
        Path(location).unlink()
        assert client.get(f"{ENDPOINT}/{attachment['id']}").status_code == 404
        token = inspected(client, archive)
        restored = client.post(f"{BASE}/{token}/restore", json={})
        assert restored.status_code == 200, restored.text
        assert Path(location).is_file()
    moved = tmp_path / "moved"
    shutil.copytree(root / "uploads", moved / "uploads")
    files = ChatFiles(moved / "uploads/chat-files")
    resolved = files.resolve(attachment)
    assert str(moved) in resolved["path"]
    assert Path(resolved["path"]).read_bytes() == b"file contents"
    with pytest.raises(UserDataError):
        files.resolve({**attachment, "size": 5})
    with pytest.raises(UserDataError):
        files.resolve({"id": "../outside"})


def test_upload_failure_removes_partial_copy(tmp_path, monkeypatch):
    from solvemate_local import chat_files

    monkeypatch.setattr(chat_files, "MAX_BYTES", 4)

    class Interrupted:
        async def stream(self):
            yield b"12"
            raise ConnectionError("Upload interrupted")

    class Oversized:
        async def stream(self):
            yield b"12345"

    store = ChatFiles(tmp_path / "files")
    with pytest.raises(ConnectionError):
        asyncio.run(store.upload(Interrupted(), "test.txt"))
    with pytest.raises(UserDataError, match="100 MiB"):
        asyncio.run(store.upload(Oversized(), "test.txt"))
    assert list(store.directory.iterdir()) == []


def test_current_and_historical_paths_are_resolved_not_cached(tmp_path):
    with TestClient(create_app(user_directory=tmp_path), headers=HEADERS) as client:
        attachment = upload(client)
        store = ChatFiles(tmp_path / "uploads/chat-files")
        path = store.resolve(attachment)["path"]
        body = request(text="", files=[attachment])
        prompt = prepare_prompt(
            body, {"content": [], "message": []}, prepare_file=store.resolve
        )
        files_json = prompt.text.split("按需读取以下文件副本：\n", 1)[1].split("\n", 1)[
            0
        ]
        assert json.loads(files_json)[0]["path"] == path
        assert "用户发送了附件" in prompt.text
        assert "file contents" not in prompt.text
        # 历史附件丢失只标记不可用；本轮附件丢失必须报告，不能静默漏传。
        Path(path).unlink()
        with pytest.raises(UserDataError):
            prepare_prompt(
                body, {"content": [], "message": []}, prepare_file=store.resolve
            )
        history = request(
            history=[
                {"id": "old", "role": "user", "content": "上轮", "files": [attachment]}
            ]
        )
        prompt = prepare_prompt(
            history, {"content": [], "message": []}, prepare_file=store.resolve
        )
        assert "unavailable" in prompt.text
        assert attachment["name"] in prompt.text


def test_duplicate_attachments_are_rejected():
    attachment = {"id": "a" * 32, "name": "a.txt", "size": 1}
    with pytest.raises(ValueError, match="附件编号不能重复"):
        request(files=[attachment, attachment])


def test_consuming_sent_files_preserves_later_draft_attachments(tmp_path):
    from test_user_data import data

    from solvemate_local.user_data import UserData

    user = UserData(tmp_path)
    first = {"id": "a" * 32, "name": "a.txt", "size": 0}
    later = {"id": "b" * 32, "name": "b.txt", "size": 0}
    value = data()
    key = "conversation:test"
    value["drafts"] = {key: {"text": "", "references": [], "files": [first, later]}}
    user.save(value, 0)
    change = user.records.consume_draft(
        {"key": key, "text": "", "referenceIds": [], "fileIds": [first["id"]]}
    )
    assert change["after"]["value"] == {"text": "", "references": [], "files": [later]}
    with user.db:
        user.records.put(("drafts", "", key), change["after"])
    change = user.records.consume_draft(
        {"key": key, "text": "", "referenceIds": [], "fileIds": [later["id"]]}
    )
    assert change["after"] is None
    user.close()
