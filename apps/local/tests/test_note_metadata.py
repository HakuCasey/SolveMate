"""与网页使用相同样例核对来源转换、时间保留、备份与原子保存。"""

import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path

import pytest
from test_user_data import sparse_data as data

from solvemate_local.metadata import MAX_NOTE_TITLE_LENGTH
from solvemate_local.note_metadata import migrate_note_metadata
from solvemate_local.record_migration import RECORD_FORMAT, upgrade_records
from solvemate_local.user_data import UserData, UserDataError, encoded, validate_data

FIXTURES = json.loads(
    (
        Path(__file__).resolve().parents[3]
        / "packages/contracts/fixtures/note-metadata.json"
    ).read_text(encoding="utf-8")
)


@pytest.mark.parametrize("fixture", FIXTURES, ids=lambda value: value["name"])
def test_shared_note_migration(fixture):
    value = data()
    value["noteLibrary"]["notes"] = [fixture["note"]]
    original = deepcopy(value)
    changed = migrate_note_metadata(value)
    note = changed["noteLibrary"]["notes"][0]
    assert note == {
        **{
            key: fixture["note"][key]
            for key in ("id", "notebookId", "title", "content", "tagIds", "revision")
        },
        "title": fixture["note"]["title"][:MAX_NOTE_TITLE_LENGTH],
        "origins": fixture["origins"],
        "createdAt": None,
        "updatedAt": None,
    }
    validate_data(changed)
    assert value == original
    assert migrate_note_metadata(changed) is changed


def assert_preserved_with_new_defaults(actual, expected):
    from solvemate_local.builtin_content import CATALOG

    # 升级新增的安装内容单独核对；原笔记、草稿、会话及其他字段仍逐项完整比较。
    notes = [entry["value"] for entry in CATALOG if entry["kind"] == "notes"]
    skills = [entry["value"] for entry in CATALOG if entry["kind"] == "skills"]
    assert actual["noteLibrary"]["notes"][-len(notes) :] == notes
    assert actual["questionResearch"] == {
        "source": None,
        "conversationId": None,
        "skills": skills,
        "selectedSkillId": None,
    }
    retained = deepcopy(actual)
    retained["noteLibrary"]["notes"] = retained["noteLibrary"]["notes"][: -len(notes)]
    retained.pop("questionResearch")
    assert retained == expected


def legacy_database(root, value):
    value["schemaVersion"] = 3
    store = UserData(root)
    with store.db:
        store.db.execute("INSERT INTO state VALUES (1,?,7)", (encoded(value),))
    store.close()


def test_startup_migrates_once_and_retains_an_exact_backup(tmp_path):
    value = data()
    value["noteLibrary"]["notes"] = [deepcopy(entry["note"]) for entry in FIXTURES]
    for index, note in enumerate(value["noteLibrary"]["notes"]):
        note["id"] = f"note-{index}"
    value["drafts"] = {"chat:general": "尚未发送的草稿"}
    legacy_database(tmp_path, value)
    store = UserData(tmp_path)
    with pytest.raises(UserDataError, match="需要更新"):
        store.state()
    store.upgrade()
    current = store.state()
    assert current["revision"] == 8
    assert_preserved_with_new_defaults(current["value"], upgrade_records(value))
    backups = list(
        (tmp_path / "backups").glob(f"before-records-v{RECORD_FORMAT}-*.json")
    )
    assert len(backups) == 1
    assert json.loads(backups[0].read_text(encoding="utf-8"))["appData"] == value
    store.close()
    reopened = UserData(tmp_path)
    assert reopened.state() == current
    assert (
        list((tmp_path / "backups").glob(f"before-records-v{RECORD_FORMAT}-*.json"))
        == backups
    )
    reopened.close()


def test_two_connections_upgrade_once_and_reject_old_writes(tmp_path):
    value = data()
    value["drafts"] = {"ordinary-chat": "保留两端的空格  "}
    legacy_database(tmp_path, value)
    stores = [UserData(tmp_path), UserData(tmp_path)]
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda store: store.upgrade(), stores))
        for store in stores:
            current = store.state()
            assert current["revision"] == 8
            assert current["value"]["drafts"]["ordinary-chat"] == {
                "text": "保留两端的空格  ",
                "references": [],
            }
            with pytest.raises(UserDataError) as error:
                store.save(value, current["revision"])
            assert error.value.code == "client_outdated"
        assert (
            len(
                list(
                    (tmp_path / "backups").glob(
                        f"before-records-v{RECORD_FORMAT}-*.json"
                    )
                )
            )
            == 1
        )
    finally:
        for store in stores:
            store.close()


def test_http_upgrade_waits_for_request_and_leaves_future_records_in_place(tmp_path):
    from fastapi.testclient import TestClient
    from test_service import HEADERS

    from solvemate_local.main import create_app

    value = data()
    legacy_database(tmp_path, value)
    # 资料目录已完成升级，只验证应用记录的独立升级入口。
    with sqlite3.connect(tmp_path / "app.sqlite3") as conn:
        conn.execute("INSERT INTO metadata VALUES ('unifiedMaterials', '1')")
    endpoint = "/local-api/v1/user/state"
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        pending = client.get(endpoint)
        assert (pending.status_code, pending.json()["code"]) == (
            409,
            "record_upgrade_required",
        )
        upgraded = client.post(endpoint + "/upgrade", json={})
        assert upgraded.status_code == 200
        assert_preserved_with_new_defaults(
            upgraded.json()["value"], upgrade_records(value)
        )
        assert client.post(endpoint + "/upgrade", json={}).json() == upgraded.json()
    future = {**value, "schemaVersion": 99}
    with sqlite3.connect(tmp_path / "app.sqlite3") as conn:
        conn.execute("UPDATE state SET value=?", (encoded(future),))
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        invalid = client.get(endpoint)
        assert (invalid.status_code, invalid.json()["code"]) == (
            409,
            "record_format_newer",
        )
        assert client.post(endpoint + "/upgrade", json={}).json() == invalid.json()
    with sqlite3.connect(tmp_path / "app.sqlite3") as conn:
        assert (
            json.loads(conn.execute("SELECT value FROM state").fetchone()[0]) == future
        )


def test_backup_failure_leaves_original_database_unchanged(tmp_path, monkeypatch):
    value = data()
    value["noteLibrary"]["notes"] = [FIXTURES[0]["note"]]
    legacy_database(tmp_path, value)
    from solvemate_local import user_data

    def fail(*_):
        raise OSError("test backup failure")

    monkeypatch.setattr(user_data, "atomic_write", fail)
    failed = UserData(tmp_path)
    with pytest.raises(OSError, match="test backup failure"):
        failed.upgrade()
    failed.close()
    with sqlite3.connect(tmp_path / "app.sqlite3") as db:
        raw, revision = db.execute("SELECT value,revision FROM state").fetchone()
        assert json.loads(raw) == value
        assert revision == 7


def test_bad_source_and_outdated_browser_write_cannot_replace_records(tmp_path):
    value = data()
    value["noteLibrary"]["notes"] = [deepcopy(FIXTURES[1]["note"])]
    value["noteLibrary"]["notes"][0]["source"]["pageNumber"] = 0
    legacy_database(tmp_path, value)
    failed = UserData(tmp_path)
    with pytest.raises(ValueError, match="Invalid MaterialLocation"):
        failed.upgrade()
    failed.close()
    with sqlite3.connect(tmp_path / "app.sqlite3") as db:
        assert json.loads(db.execute("SELECT value FROM state").fetchone()[0]) == value
    other = tmp_path / "valid"
    store = UserData(other)
    store.save(data(), 0)
    old = deepcopy(data())
    old["noteLibrary"]["notes"] = [FIXTURES[0]["note"]]
    with pytest.raises(UserDataError):
        store.save(old, 1)
    assert store.state()["value"] == data()
    store.close()


def test_restore_old_backup_keeps_note_content_and_source_ids(tmp_path):
    import hashlib

    from fastapi.testclient import TestClient
    from test_backups import BASE, STATE, exported, inspected, rewrite
    from test_service import HEADERS

    from solvemate_local.main import create_app

    with TestClient(create_app(tmp_path / "live" / "ai"), headers=HEADERS) as client:
        saved = client.put(STATE, json={"value": data(), "expectedRevision": 0})
        assert saved.status_code == 200
        archive = exported(client)
        old = data()
        old["schemaVersion"] = 3
        old["noteLibrary"]["notes"] = [deepcopy(FIXTURES[4]["note"])]

        def replace(entries):
            file = tmp_path / "old-app.sqlite3"
            file.write_bytes(entries["app.sqlite3"])
            with sqlite3.connect(file) as db:
                db.execute("UPDATE state SET value=?", (encoded(old),))
            db.close()
            raw = file.read_bytes()
            entries["app.sqlite3"] = raw
            manifest = json.loads(entries["manifest.json"])
            manifest["files"]["app.sqlite3"] = {
                "size": len(raw),
                "sha256": hashlib.sha256(raw).hexdigest(),
            }
            entries["manifest.json"] = json.dumps(manifest).encode()

        token = inspected(client, rewrite(archive, replace))
        restored = client.post(f"{BASE}/{token}/restore", json={})
        assert restored.status_code == 200, restored.text
        assert_preserved_with_new_defaults(
            client.get(STATE).json()["value"], upgrade_records(old)
        )


def test_note_update_time_cannot_precede_creation_time(tmp_path):
    store = UserData(tmp_path)
    value = data()
    note = value["noteLibrary"]["notes"][0]
    note.update(createdAt=100, updatedAt=99)
    with pytest.raises(UserDataError):
        store.save(value, 0)
    assert store.state()["value"] is None
    store.close()


def test_imported_source_labels_move_out_of_body_in_one_upgrade(tmp_path):
    from fastapi.testclient import TestClient
    from test_service import HEADERS

    from solvemate_local.main import create_app

    endpoint = "/local-api/v1/user/state"
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        assert client.get(endpoint).json()["value"] is None

    original = data()
    note = original["noteLibrary"]["notes"][0]
    body = "  正文\n\n$ x + 2 $\n"
    note["content"] = (
        '<!-- solvemate-note:v1 {"sourceLabels":["原书第 2 页","原书第 2 页"]} -->\n'
        + body
    )
    malformed = {
        **note,
        "id": "note-malformed",
        "content": '<!-- solvemate-note:v1 {"sourceLabels":"说明"} -->\n正文',
    }
    original["noteLibrary"]["notes"].append(malformed)
    store = UserData(tmp_path)
    raw = encoded(original)
    with store.db:
        store.db.execute("INSERT INTO state VALUES (1,?,7)", (raw,))
    store.close()

    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        plan = client.get(endpoint)
        assert (plan.status_code, plan.json()["code"]) == (
            409,
            "record_upgrade_required",
        )
        upgraded = client.post(endpoint + "/upgrade", json={}).json()
        assert upgraded["revision"] == 8
        expected = deepcopy(original)
        expected["noteLibrary"]["notes"][0].update(
            content=body, sourceLabels=["原书第 2 页"]
        )
        assert_preserved_with_new_defaults(upgraded["value"], expected)
        assert client.post(endpoint + "/upgrade", json={}).json() == upgraded
        assert client.get(endpoint).json() == upgraded
    backups = list(
        (tmp_path / "backups").glob(f"before-records-v{RECORD_FORMAT}-*.json")
    )
    assert len(backups) == 1
    assert encoded(json.loads(backups[0].read_text(encoding="utf-8"))["appData"]) == raw
