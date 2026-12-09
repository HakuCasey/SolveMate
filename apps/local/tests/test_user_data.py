"""本机用户数据、课程版本和目录升级的故障恢复验证。"""

import base64
import hashlib
import io
import json
import shutil
import sqlite3
import zipfile
from copy import deepcopy
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from test_service import HEADERS

from solvemate_local import user_data
from solvemate_local.application_records import ApplicationRecords
from solvemate_local.builtin_content import CATALOG
from solvemate_local.main import create_app
from solvemate_local.note_metadata import reading_origins
from solvemate_local.record_migration import RECORD_FORMAT
from solvemate_local.user_data import UserData, UserDataError, migrate_uploads


def sparse_data():
    return {
        "schemaVersion": RECORD_FORMAT,
        "robots": [],
        "defaultRobotId": None,
        "conversations": [],
        "settings": {"fontSize": 14, "appearance": "light", "globalModel": ""},
        "selection": {
            "courseId": "c-language",
            "kind": "textbooks",
            "pageNumber": 1,
            "itemId": "B001",
            "chapterIndex": 0,
        },
        "noteLibrary": {
            "notebooks": [
                {"id": "notebook-unclassified", "title": "未分类", "revision": 1}
            ],
            "notes": [
                {
                    "id": "note-original",
                    "notebookId": "notebook-unclassified",
                    "title": "笔记",
                    "content": "原笔记",
                    "createdAt": None,
                    "updatedAt": None,
                    "origins": [
                        {
                            "kind": "document",
                            "materialId": "c-language:textbooks:B001",
                            "version": "example-1",
                            "pageNumber": 1,
                        }
                    ],
                    "revision": 1,
                    "tagIds": [],
                }
            ],
            "customTags": [],
        },
    }


def data():
    # 通用样本代表完成首次安装的目录；缺少内置项的升级用例显式使用 sparse_data。
    value = sparse_data()
    value["noteLibrary"]["notes"] += [
        deepcopy(e["value"]) for e in CATALOG if e["kind"] == "notes"
    ]
    value["questionResearch"] = {
        "skills": [deepcopy(e["value"]) for e in CATALOG if e["kind"] == "skills"],
        "selectedSkillId": None,
        "source": None,
        "conversationId": None,
    }
    return value


def test_scoped_note_and_draft_writes_do_not_load_workspace(tmp_path, monkeypatch):
    store = UserData(tmp_path)
    initial = sparse_data()
    store.save(initial, 0)
    notebook = initial["noteLibrary"]["notes"][0]
    revised = {**notebook, "content": "只改这一篇", "revision": 2}

    def reject_full_read():
        pytest.fail("Scoped writes must not load the workspace snapshot")

    with monkeypatch.context() as scoped:
        scoped.setattr(store.records, "read", reject_full_read)
        note = {
            "kind": "notes",
            "owner": "",
            "id": notebook["id"],
            "before": {"position": 0, "value": notebook},
            "after": {"position": 0, "value": revised},
        }
        assert store.save_records(store.store_id, [note])["revision"] == 2
        draft_data = {
            "kind": "drafts",
            "owner": "",
            "id": "ordinary-chat",
            "before": None,
            "after": {"position": 0, "value": {"text": "草稿", "references": []}},
        }
        empty_drafts = {
            "kind": "root",
            "owner": "",
            "id": "drafts",
            "before": None,
            "after": {"position": 0, "value": {}},
        }
        assert (
            store.save_records(store.store_id, [empty_drafts, draft_data])["revision"]
            == 3
        )
        with pytest.raises(UserDataError) as error:
            store.save_records(
                store.store_id,
                [
                    {
                        **note,
                        "after": {
                            **note["after"],
                            "value": {**revised, "content": "旧版本覆盖"},
                        },
                    }
                ],
            )
        assert error.value.code == "revision_conflict"
    state = store.state()["value"]
    assert state["noteLibrary"]["notes"] == [revised]
    assert state["drafts"]["ordinary-chat"]["text"] == "草稿"
    assert state["settings"] == initial["settings"]
    store.close()


def test_note_contents_and_order_have_independent_revisions(tmp_path, monkeypatch):
    store = UserData(tmp_path)
    original = sparse_data()
    template = original["noteLibrary"]["notes"][0]
    store.save(original, 0)
    store_id = store.store_id

    def note_change(ident, before=None, **fields):
        return {
            "kind": "notes",
            "owner": "",
            "id": ident,
            "before": before,
            "after": {"position": 0, "value": {**template, "id": ident, **fields}},
        }

    first = note_change("note-a")
    second = note_change("note-b")
    with monkeypatch.context() as scoped:
        scoped.setattr(
            store.records, "read", lambda: pytest.fail("Whole state was read")
        )
        store.save_records(store_id, [{**first, "placement": "first"}])
        saved = store.save_records(store_id, [{**second, "placement": "first"}])
        assert [item["kind"] for item in saved["changes"]] == ["notes", "order"]
        assert [item["id"] for item in saved["changes"] if item["kind"] == "notes"] == [
            "note-b"
        ]
        revised = note_change(
            "note-a", first["after"], content="编辑旧页面的位置也可以保存", revision=2
        )
        store.save_records(store_id, [revised])
        increment = store.records_since(store_id, saved["revision"])
        assert [item["id"] for item in increment["changes"]] == ["note-a"]
        ordered = ["note-b", "note-a", template["id"]]
        order = {
            "kind": "order",
            "owner": "",
            "id": "notes",
            "before": {"position": 0, "value": ordered},
            "after": {"position": 0, "value": ordered[::-1]},
        }
        updated = store.save_records(store_id, [order])
        assert [
            item["kind"]
            for item in store.records_since(store_id, increment["revision"])["changes"]
        ] == ["order"]
        assert store.records_since(store_id, updated["revision"])["changes"] == []
    assert [
        note["id"] for note in store.state()["value"]["noteLibrary"]["notes"]
    ] == ordered[::-1]
    store.close()


def test_course_package_preparation_does_not_block_notes(tmp_path, monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    store = UserData(tmp_path)
    initial = data()
    store.save(initial, 0)
    ready, finish = Event(), Event()
    prepare = store.prepare_package

    def slow_prepare(record):
        ready.set()
        assert finish.wait(5)
        return prepare(record)

    monkeypatch.setattr(store, "prepare_package", slow_prepare)
    note = initial["noteLibrary"]["notes"][0]
    change = {
        "kind": "notes",
        "owner": "",
        "id": note["id"],
        "before": {"position": 0, "value": note},
        "after": {"position": 0, "value": {**note, "title": "保存成功", "revision": 2}},
    }
    with ThreadPoolExecutor(max_workers=2) as pool:
        install = pool.submit(store.install, package(), None)
        try:
            assert ready.wait(5)
            assert (
                pool.submit(store.save_records, store.store_id, [change]).result(
                    timeout=2
                )["revision"]
                == 2
            )
            assert not install.done()
        finally:
            finish.set()
        install.result(timeout=5)
    store.close()


def package(text="课程"):
    payload = text.encode()
    files = [
        {
            "path": "textbook.md",
            "kind": "textbook",
            "size_bytes": len(payload),
            "sha256": hashlib.sha256(payload).hexdigest(),
        }
    ]
    course = {"id": "c-language", "title": "C 语言"}
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        archive.writestr("course.json", json.dumps({"course": course, "files": files}))
        archive.writestr("textbook.md", payload)
    raw = stream.getvalue()
    sha = hashlib.sha256(raw).hexdigest()
    return {
        "manifest": {
            "course": course,
            "version": sha,
            "sha256": sha,
            "size_bytes": len(raw),
            "files": files,
        },
        "archive": base64.b64encode(raw).decode(),
        "installedAt": 1,
    }


def test_rename_pet_on_existing_records(tmp_path):
    endpoint = "/local-api/v1/user/state"
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        original = data()
        assert "petName" not in original["settings"]
        saved = client.put(endpoint, json={"value": original, "expectedRevision": 0})
        assert saved.status_code == 200
        original["settings"]["petName"] = "墨团"
        renamed = client.put(
            endpoint,
            json={"value": original, "expectedRevision": saved.json()["revision"]},
        )
        assert renamed.status_code == 200
        assert client.get(endpoint).json()["value"] == original


def test_content_service_url_survives_reopening(tmp_path):
    endpoint = "/local-api/v1/user/state"
    value = data()
    value["settings"]["contentServiceUrl"] = "https://content.example.com/api/v1"
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        saved = client.put(endpoint, json={"value": value, "expectedRevision": 0})
        assert saved.status_code == 200, saved.text

    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as reopened:
        assert (
            reopened.get(endpoint).json()["value"]["settings"]["contentServiceUrl"]
            == "https://content.example.com/api/v1"
        )


def test_two_clients_share_state_and_reject_stale_writes(tmp_path):
    app = create_app(tmp_path / "ai")
    with (
        TestClient(app, headers=HEADERS) as first,
        TestClient(app, headers=HEADERS) as second,
    ):
        original = first.get("/local-api/v1/user/state").json()
        assert original["value"] is None
        saved = first.put(
            "/local-api/v1/user/state", json={"value": data(), "expectedRevision": 0}
        )
        assert saved.status_code == 200, saved.text
        assert second.get("/local-api/v1/user/state").json() == saved.json()
        changed = data()
        changed["noteLibrary"]["notes"][0]["content"] = "其他浏览器的修改"
        assert (
            second.put(
                "/local-api/v1/user/state",
                json={"value": changed, "expectedRevision": 1},
            ).status_code
            == 200
        )
        assert (
            first.put(
                "/local-api/v1/user/state",
                json={"value": data(), "expectedRevision": 1},
            ).status_code
            == 409
        )
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as reopened:
        assert reopened.get("/local-api/v1/user/state").json()["value"] == changed
        assert (
            reopened.get("/local-api/v1/user/state").json()["storeId"]
            == original["storeId"]
        )


def test_list_orders_survive_reopening_and_reject_stale_writes(tmp_path):
    path = "/local-api/v1/user/list-orders"
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        state = client.get("/local-api/v1/user/state").json()
        store_id = state["storeId"]
        assert client.get(path).json() == {"storeId": store_id, "orders": {}}
        change = {
            "scope": "conversations:active",
            "ids": ["second", "first"],
            "expected": None,
            "storeId": store_id,
        }
        assert client.put(path, json=change).status_code == 200
        assert client.put(path, json=change).status_code == 200
        assert (
            client.put(path, json={**change, "ids": ["first", "second"]}).status_code
            == 409
        )
        assert (
            client.put(
                path,
                json={**change, "scope": "conversations:archived", "ids": ["a", "b"]},
            ).status_code
            == 200
        )
        assert (
            client.put(path, json={**change, "storeId": "different-folder"}).status_code
            == 409
        )
        assert client.get("/local-api/v1/user/state").json() == state
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as reopened:
        assert reopened.get(path).json()["orders"] == {
            "conversations:active": ["second", "first"],
            "conversations:archived": ["a", "b"],
        }


def test_retry_after_lost_response_is_idempotent(tmp_path):
    store = UserData(tmp_path)
    first = store.save(data(), 0)
    assert store.save(data(), 0) == first
    store.close()


@pytest.mark.parametrize("theme_id", [None, "default", "sky", "rain", "grayscale"])
def test_theme_choice_survives_reopening_and_accepts_old_settings(tmp_path, theme_id):
    value = data()
    if theme_id is not None:
        value["settings"]["themeId"] = theme_id
    store = UserData(tmp_path)
    store.save(value, 0)
    store.close()
    reopened = UserData(tmp_path)
    assert reopened.state()["value"]["settings"] == value["settings"]
    reopened.close()


def test_invalid_write_does_not_replace_state(tmp_path):
    store = UserData(tmp_path)
    store.save(data(), 0)
    broken = data()
    broken["noteLibrary"]["notes"][0]["notebookId"] = "missing"
    with pytest.raises(UserDataError):
        store.save(broken, 1)
    assert store.state()["value"] == data()
    store.close()


def test_course_versions_are_retained_and_failed_updates_keep_head(
    tmp_path, monkeypatch
):
    store = UserData(tmp_path)
    first, second = package("旧版"), package("新版")
    old, new = first["manifest"]["version"], second["manifest"]["version"]
    store.install(first, None)
    corrupt = deepcopy(second)
    corrupt["archive"] = base64.b64encode(b"invalid").decode()
    with pytest.raises(UserDataError):
        store.install(corrupt, old)
    assert store.content()["heads"][0]["version"] == old
    store.install(second, old)
    assert len(store.content()["versions"]) == 2
    assert store.package_path("c-language", old).read_bytes() == base64.b64decode(
        first["archive"]
    )
    with pytest.raises(UserDataError):
        store.install(first, old)
    assert store.content()["heads"][0]["version"] == new
    store.close()


def test_upload_directory_copy_and_interrupted_receipt_are_recoverable(
    tmp_path, monkeypatch
):
    old = tmp_path / "materials" / "original-id"
    old.mkdir(parents=True)
    (old / "record.json").write_text('{"id":"original-id"}', encoding="utf-8")
    (old / "original.pdf").write_bytes(b"original")
    original = user_data.atomic_write
    monkeypatch.setattr(
        user_data,
        "atomic_write",
        lambda *args: (_ for _ in ()).throw(OSError("Disk full")),
    )
    with pytest.raises(OSError):
        migrate_uploads(tmp_path)
    assert old.exists()
    monkeypatch.setattr(user_data, "atomic_write", original)
    result = migrate_uploads(tmp_path)
    assert (result / "original-id/original.pdf").read_bytes() == b"original"
    assert (tmp_path / "backups/uploads-migration.json").exists()
    assert migrate_uploads(tmp_path) == result
    # 已迁移后重命名产生的新资料记录不会被旧副本覆盖。
    (result / "original-id/record.json").write_text("changed", encoding="utf-8")
    migrate_uploads(tmp_path)
    assert (result / "original-id/record.json").read_text(encoding="utf-8") == "changed"


def test_interrupted_copy_never_activates_partial_directory(tmp_path, monkeypatch):
    old = tmp_path / "materials"
    old.mkdir()
    (old / "a.pdf").write_bytes(b"a")
    monkeypatch.setattr(
        shutil,
        "copytree",
        lambda *args, **kwargs: (_ for _ in ()).throw(OSError("Disk full")),
    )
    with pytest.raises(OSError):
        migrate_uploads(tmp_path)
    assert not (tmp_path / "uploads").exists()
    assert (old / "a.pdf").read_bytes() == b"a"


def test_user_routes_apply_browser_boundary_and_safe_paths(tmp_path):
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        assert (
            client.put(
                "/local-api/v1/user/state",
                json={"value": data(), "expectedRevision": 0},
                headers={"origin": "https://other.test"},
            ).status_code
            == 403
        )
        assert (
            client.get(
                "/local-api/v1/user/state", headers={"x-solvemate-client": ""}
            ).status_code
            == 403
        )
        assert (
            client.post(
                "/local-api/v1/user/migrate", json={"value": data()}
            ).status_code
            == 404
        )
        assert client.get("/local-api/v1/user/content/not-valid!/bad").status_code in {
            404,
            422,
        }
        assert (
            client.put(
                "/local-api/v1/user/state",
                json={"value": data(), "expectedRevision": -1},
            ).status_code
            == 422
        )


def test_native_session_ids_messages_and_historical_references_survive_migration(
    tmp_path,
):
    from pathlib import Path

    fixtures = json.loads(
        (
            Path(__file__).resolve().parents[3]
            / "packages/contracts/fixtures/ai-metadata.json"
        ).read_text(encoding="utf-8")
    )
    conversation = deepcopy(
        next(
            item["value"]
            for item in fixtures
            if item["name"] == "ConversationMetadata" and item["valid"]
        )
    )
    conversation.update(
        binding={
            "conversationId": conversation["id"],
            "connectionId": "deepseek-local",
            "protocol": "acp",
            "externalSessionId": "original-native-session",
            "state": "bound",
            "revision": 1,
        },
        turns=[],
        messages=[{"id": "original-message", "role": "user", "content": "原问题"}],
        example=False,
    )
    value = data()
    value["conversations"] = [conversation]
    store = UserData(tmp_path)
    with store.db:
        store.db.execute(
            "INSERT INTO state VALUES (1, ?, 1)", (user_data.encoded(value),)
        )
    store.upgrade()
    upgraded = store.state()["value"]
    assert upgraded["noteLibrary"]["notes"][-1]["id"] == "builtin-note-svm"
    assert [s["id"] for s in upgraded["questionResearch"]["skills"]] == [
        "builtin-custom-ppt-generation",
        "question-development",
        "question-explanation",
    ]
    assert upgraded == value
    store.close()
    reopened = UserData(tmp_path)
    assert reopened.state()["value"]["conversations"][0] == conversation
    reopened.close()


def test_sqlite_failure_rolls_back_and_future_database_is_preserved(tmp_path):
    store = UserData(tmp_path)
    store.save(data(), 0)
    store.db.execute(
        "CREATE TRIGGER reject_change BEFORE INSERT ON state BEGIN SELECT RAISE(ABORT, 'test failure'); END;"
    )
    changed = data()
    changed["settings"]["fontSize"] = 20
    with pytest.raises(sqlite3.IntegrityError):
        store.save(changed, 1)
    assert store.state()["value"] == data()
    assert store.state()["revision"] == 1
    store.db.execute("PRAGMA user_version=99")
    store.close()
    with pytest.raises(UserDataError, match="较新版本"):
        UserData(tmp_path)
    with sqlite3.connect(tmp_path / "app.sqlite3") as database:
        assert database.execute("PRAGMA user_version").fetchone()[0] == 99
        assert (
            ApplicationRecords(database).load(
                database.execute("SELECT value FROM state").fetchone()[0]
            )
            == data()
        )


def test_deleted_shared_subject_cannot_receive_upload_from_stale_browser(tmp_path):
    from test_materials import pdf_bytes

    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        value = data()
        value["subjects"] = [
            {
                "id": "c-language",
                "title": "C 语言",
                "deleted": True,
                "materialsDeleted": True,
            }
        ]
        assert (
            client.put(
                "/local-api/v1/user/state", json={"value": value, "expectedRevision": 0}
            ).status_code
            == 200
        )
        response = client.post(
            "/local-api/v1/materials?filename=lesson.pdf&courseId=c-language",
            content=pdf_bytes(),
            headers={"content-type": "application/octet-stream"},
        )
        assert response.status_code == 409
        assert response.json()["code"] == "subject_unavailable"
        assert not any(
            item["source"] == "personal"
            for item in client.get("/local-api/v1/materials").json()
        )


def test_changed_directory_is_rejected_by_server(tmp_path):
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        assert (
            client.put(
                "/local-api/v1/user/state",
                json={
                    "value": data(),
                    "expectedRevision": 0,
                    "expectedStoreId": "another-directory",
                },
            ).status_code
            == 409
        )
        assert client.get("/local-api/v1/user/state").json()["value"] is None


def test_missing_course_file_does_not_delete_version_index_or_personal_records(
    tmp_path,
):
    store = UserData(tmp_path)
    original = data()
    store.save(original, 0)
    body = package()
    version = body["manifest"]["version"]
    store.install(body, None)
    path = store.package_path("c-language", version)
    raw = path.read_bytes()
    path.unlink()
    missing = store.content()
    assert missing["versions"][0]["available"] is False
    assert missing["heads"][0]["version"] == version
    assert store.state()["value"] == original
    path.write_bytes(raw)
    assert store.content()["versions"][0]["available"] is True
    assert store.state()["value"] == original
    store.close()


def test_official_material_metadata_survives_restart_and_stale_writes(tmp_path):
    value = data()
    value["officialMaterials"] = [
        {"id": "calculus:textbooks:B001", "subjectId": "calculus", "deletedAt": None}
    ]
    store = UserData(tmp_path)
    # 旧客户端保存的归属迁移后只存在统一资料表中。
    value["officialMaterials"][0].update(deletedAt=123, customTitle="我的高数课本")
    with store.db:
        store.db.execute("INSERT INTO state VALUES (1,?,1)", (json.dumps(value),))
    from solvemate_local.materials import Materials

    library = Materials(tmp_path / "uploads", user=store)
    assert library.get("calculus:textbooks:B001")["title"] == "我的高数课本"
    assert library.get("calculus:textbooks:B001")["deletedAt"] == 123
    with pytest.raises(UserDataError, match="页面版本已过期"):
        store.save(value, 1)
    assert "officialMaterials" not in store.state()["value"]
    store.close()
    reopened = UserData(tmp_path)
    library = Materials(tmp_path / "uploads", user=reopened)
    assert library.get("calculus:textbooks:B001")["title"] == "我的高数课本"
    reopened.close()


def test_official_material_metadata_rejects_duplicate_ids_without_replacing_state(
    tmp_path,
):
    store = UserData(tmp_path)
    value = data()
    store.save(value, 0)
    invalid = deepcopy(value)
    item = {"id": "calculus:questions", "subjectId": "calculus", "deletedAt": None}
    invalid["officialMaterials"] = [item, deepcopy(item)]
    with pytest.raises(UserDataError):
        store.save(invalid, 1)
    assert "officialMaterials" not in store.state()["value"]
    store.close()


@pytest.mark.parametrize(
    "source",
    [
        {
            "materialId": "11111111-1111-4111-8111-111111111111",
            "contentVersion": "a" * 64,
            "pageNumber": 3,
        },
        {
            "courseId": "calculus",
            "version": "example-1",
            "kind": "textbooks",
            "itemId": "B001",
            "pageNumber": 3,
        },
        None,
    ],
)
def test_note_source_roundtrip_preserves_old_notes_and_rejects_stale_edits(
    tmp_path, source
):
    store = UserData(tmp_path)
    initial = data()
    store.save(initial, 0)
    changed = deepcopy(initial)
    note = deepcopy(changed["noteLibrary"]["notes"][0])
    note.update(id="note-source", origins=reading_origins(source))
    changed["noteLibrary"]["notes"].append(note)
    saved = store.save(changed, 1)
    with pytest.raises(UserDataError):
        store.save(initial, 1)
    store.close()
    reopened = UserData(tmp_path)
    assert reopened.state()["revision"] == saved["revision"]
    assert reopened.state()["value"] == changed
    assert "source" not in reopened.state()["value"]["noteLibrary"]["notes"][0]
    reopened.close()


@pytest.mark.parametrize(
    "source",
    [
        {
            "materialId": "11111111-1111-4111-8111-111111111111",
            "contentVersion": "a" * 64,
            "pageNumber": 0,
        },
        {
            "courseId": "calculus",
            "kind": "textbooks",
            "itemId": "B001",
            "chapterIndex": -1,
        },
        {"path": "/tmp/unknown.pdf"},
    ],
)
def test_invalid_note_source_does_not_replace_old_state(tmp_path, source):
    store = UserData(tmp_path)
    initial = data()
    store.save(initial, 0)
    invalid = deepcopy(initial)
    invalid["noteLibrary"]["notes"][0]["origins"] = [
        {
            "kind": "document",
            "materialId": "11111111-1111-4111-8111-111111111111",
            "version": "a" * 64,
            "pageNumber": source.get("pageNumber", 0),
        }
    ]
    with pytest.raises(UserDataError):
        store.save(invalid, 1)
    assert store.state()["value"] == initial
    store.close()


def robot_record():
    robot = json.loads(
        (Path(__file__).resolve().parents[2] / "web/src/data/seed-data.json").read_text(
            encoding="utf-8"
        )
    )["robots"][0]
    robot.pop("modelSource", None)
    robot.pop("modelName", None)
    return {**robot, "schemaVersion": 3, "revision": 1, "aiDefaults": None}


def test_robot_rename_rejects_duplicate_and_keeps_original_data(tmp_path):
    from copy import deepcopy

    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        original = data()
        original["robots"] = [robot_record()]
        original["robots"].append(
            {
                **deepcopy(original["robots"][0]),
                "id": "another-robot",
                "name": "另一机器人",
            }
        )
        saved = client.put(
            "/local-api/v1/user/state", json={"value": original, "expectedRevision": 0}
        ).json()
        changed = deepcopy(original)
        changed["robots"][1]["name"] = " " + original["robots"][0]["name"] + " "
        response = client.put(
            "/local-api/v1/user/state",
            json={"value": changed, "expectedRevision": saved["revision"]},
        )
        assert response.status_code == 422
        assert response.json()["code"] == "robot_name_duplicate"
        assert client.get("/local-api/v1/user/state").json()["value"] == original


def test_robot_count_limit_allows_editing_nine_but_rejects_an_addition(tmp_path):
    robot = robot_record()
    original = data()
    original["robots"] = [
        {**deepcopy(robot), "id": f"robot-{i}", "name": f"机器人{i}"}
        for i in range(user_data.MAX_ROBOTS)
    ]
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        first = client.put(
            "/local-api/v1/user/state", json={"value": original, "expectedRevision": 0}
        )
        assert first.status_code == 200
        changed = deepcopy(original)
        changed["settings"]["fontSize"] = 15
        saved = client.put(
            "/local-api/v1/user/state",
            json={"value": changed, "expectedRevision": first.json()["revision"]},
        )
        assert saved.status_code == 200
        changed["robots"].append(
            {**deepcopy(robot), "id": "extra", "name": "额外机器人"}
        )
        response = client.put(
            "/local-api/v1/user/state",
            json={"value": changed, "expectedRevision": saved.json()["revision"]},
        )
        assert response.status_code == 422
        assert response.json()["code"] == "robot_limit_reached"
        assert (
            len(client.get("/local-api/v1/user/state").json()["value"]["robots"])
            == user_data.MAX_ROBOTS
        )


def test_note_discussion_reopens_the_saved_snapshot_after_edit_and_restart(tmp_path):
    fixtures = json.loads(
        (
            Path(__file__).resolve().parents[3]
            / "packages/contracts/fixtures/ai-metadata.json"
        ).read_text(encoding="utf-8")
    )
    context = {
        "title": "笔记",
        "content": "原笔记",
        "selection": None,
        "quoteKind": "selection",
        "note": {"noteId": "note-original", "revision": 1},
    }
    original = data()
    original["conversations"] = [
        {
            **next(
                item["value"]
                for item in fixtures
                if item["name"] == "ConversationMetadata"
            ),
            "noteId": "note-original",
            "selection": None,
            "robotId": None,
            "robotIdentity": None,
            "binding": None,
            "turns": [],
            "messages": [
                {
                    "id": "question-one",
                    "role": "user",
                    "content": "请解释",
                    "readingContext": context,
                }
            ],
            "example": False,
        }
    ]
    route = "/local-api/v1/user/state"
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        first = client.put(route, json={"value": original, "expectedRevision": 0})
        assert first.status_code == 200, first.text
        updated = first.json()["value"]
        updated["noteLibrary"]["notes"][0].update(
            {"content": "新版正文", "revision": 2}
        )
        second = client.put(
            route, json={"value": updated, "expectedRevision": first.json()["revision"]}
        )
        assert second.status_code == 200, second.text
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        value = client.get(route).json()["value"]
        assert value["noteLibrary"]["notes"][0]["content"] == "新版正文"
        saved = value["conversations"][0]
        assert saved["noteId"] == "note-original"
        assert saved["messages"][0]["readingContext"] == context


def test_conversation_group_limits_preserve_records_and_allow_cleanup(tmp_path):
    fixtures = json.loads(
        (
            Path(__file__).resolve().parents[3]
            / "packages/contracts/fixtures/ai-metadata.json"
        ).read_text(encoding="utf-8")
    )
    template = next(
        item["value"] for item in fixtures if item["name"] == "ConversationMetadata"
    )
    value = data()
    limits = user_data.CONVERSATION_LIMITS
    value["conversations"] = [
        {
            **deepcopy(template),
            "id": f"session-{i}",
            "status": "active" if i < limits["active"] else "archived",
            "binding": None,
            "turns": [],
            "messages": [],
            "example": False,
        }
        for i in range(limits["active"] + 80)
    ]
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        saved = client.put(
            "/local-api/v1/user/state", json={"value": value, "expectedRevision": 0}
        )
        assert saved.status_code == 200, saved.text
        for create_new in (False, True):
            changed = deepcopy(value)
            if create_new:
                changed["conversations"].append(
                    {
                        **deepcopy(value["conversations"][0]),
                        "id": "extra",
                        "status": "active",
                    }
                )
            else:
                changed["conversations"][-1]["status"] = "active"
            response = client.put(
                "/local-api/v1/user/state",
                json={"value": changed, "expectedRevision": saved.json()["revision"]},
            )
            assert response.status_code == 422, response.text
            assert response.json()["code"] == "conversation_limit_reached"
            assert response.json()["detail"] == limits["message"]
            assert client.get("/local-api/v1/user/state").json()["value"] == value
        # 归档没有上限；进行中已满时仍允许归档，随后可移回一条。
        archived = deepcopy(value)
        archived["conversations"][0]["status"] = "archived"
        response = client.put(
            "/local-api/v1/user/state",
            json={"value": archived, "expectedRevision": saved.json()["revision"]},
        )
        assert response.status_code == 200, response.text
        archived["conversations"][-1]["status"] = "active"
        restored = client.put(
            "/local-api/v1/user/state",
            json={"value": archived, "expectedRevision": response.json()["revision"]},
        )
        assert restored.status_code == 200, restored.text
        value = archived
        value["conversations"][-1]["status"] = "deleted"
        removed = client.put(
            "/local-api/v1/user/state",
            json={"value": value, "expectedRevision": restored.json()["revision"]},
        )
        assert removed.status_code == 200
        value["conversations"].append(
            {**deepcopy(value["conversations"][0]), "id": "extra", "status": "active"}
        )
        assert (
            client.put(
                "/local-api/v1/user/state",
                json={"value": value, "expectedRevision": removed.json()["revision"]},
            ).status_code
            == 200
        )


def test_unsubmitted_question_with_no_connection_is_saved_and_read_back(tmp_path):
    fixtures = json.loads(
        (
            Path(__file__).resolve().parents[3]
            / "packages/contracts/fixtures/ai-metadata.json"
        ).read_text(encoding="utf-8")
    )
    metadata = deepcopy(
        next(
            item["value"] for item in fixtures if item["name"] == "ConversationMetadata"
        )
    )
    turn = {
        "id": "local-attempt",
        "revision": 1,
        "connectionId": None,
        "status": "failed",
        "submissionStatus": "rejected",
        "startedAt": 1,
        "completedAt": 1,
        "userMessageId": "question",
        "error": "请先在系统设置中配置 AI。",
        "snapshot": None,
        "dispatch": None,
        "reportedModelId": None,
    }
    value = data()
    value["conversations"] = [
        {
            **metadata,
            "binding": None,
            "example": False,
            "turns": [turn],
            "messages": [
                {
                    "id": "question",
                    "turnId": turn["id"],
                    "role": "user",
                    "content": "已经输入的问题",
                    "createdAt": 1,
                }
            ],
        }
    ]
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as client:
        saved = client.put(
            "/local-api/v1/user/state", json={"value": value, "expectedRevision": 0}
        )
        assert saved.status_code == 200, saved.text
        assert client.get("/local-api/v1/user/state").json()["value"] == value
        invalid = deepcopy(value)
        invalid["conversations"][0]["turns"][0]["status"] = "running"
        rejected = client.put(
            "/local-api/v1/user/state",
            json={"value": invalid, "expectedRevision": saved.json()["revision"]},
        )
        assert rejected.status_code == 422
        assert client.get("/local-api/v1/user/state").json()["value"] == value


def test_merged_note_origins_roundtrip_and_invalid_origin_preserves_data(tmp_path):
    store = UserData(tmp_path)
    value = data()
    note = value["noteLibrary"]["notes"][0]
    note.update(
        origins=[
            {
                "kind": "document",
                "materialId": "11111111-1111-4111-8111-111111111111",
                "version": "a" * 64,
                "pageNumber": 3,
            },
            {
                "kind": "document",
                "materialId": "c-language:textbooks:B001",
                "version": "example-1",
                "pageNumber": 1,
            },
        ],
    )
    store.save(value, 0)
    store.close()
    store = UserData(tmp_path)
    assert store.state()["value"] == value
    for origins in [
        [{"kind": "invalid"}],
        [{"source": {"pageNumber": 0}}],
        [{"excerpt": {}}],
    ]:
        invalid = deepcopy(value)
        invalid["noteLibrary"]["notes"][0]["origins"] = origins
        with pytest.raises(UserDataError):
            store.save(invalid, 1)
        assert store.state()["value"] == value
    store.close()


def test_first_draft_write_creates_its_collection_atomically(tmp_path):
    store = UserData(tmp_path)
    store.save(data(), 0)
    assert store.records.entry(("root", "", "drafts")) is None
    draft = {"text": "保留未发送内容", "references": [], "research": None}
    change = {
        "kind": "drafts",
        "owner": "",
        "id": "question-research",
        "before": None,
        "after": {"position": 0, "value": draft},
    }
    saved = store.save_records(store.store_id, [change], draft_write_id="first-draft")
    assert saved["revision"] == 2
    assert {item["kind"] for item in saved["changes"]} == {"drafts", "root"}
    assert store.state()["value"]["drafts"] == {"question-research": draft}
    store.close()
    reopened = UserData(tmp_path)
    assert not reopened.needs_upgrade()
    assert reopened.state()["value"]["drafts"] == {"question-research": draft}
    reopened.close()


def test_invalid_first_draft_does_not_create_a_collection(tmp_path):
    store = UserData(tmp_path)
    store.save(data(), 0)
    with pytest.raises(UserDataError):
        store.save_records(
            store.store_id,
            [
                {
                    "kind": "drafts",
                    "owner": "",
                    "id": "invalid",
                    "before": None,
                    "after": {"position": 0, "value": {"text": "缺少引用字段"}},
                }
            ],
        )
    assert store.records.entry(("root", "", "drafts")) is None
    assert store.state()["revision"] == 1
    store.close()


@pytest.mark.parametrize("fail", [False, True])
def test_missing_draft_root_upgrade_preserves_entries_and_retries(
    tmp_path, monkeypatch, fail
):
    store = UserData(tmp_path)
    original = data()
    original["drafts"] = {
        "question-research": {"text": "旧库里的草稿", "references": []}
    }
    store.save(original, 0)
    with store.db:
        # 精确重现旧写入漏洞：条目已存在，但根容器从未建立。
        store.db.execute(
            "DELETE FROM application_records WHERE kind='root' AND id='drafts'"
        )
    before = store.db.execute(
        "SELECT * FROM application_records ORDER BY kind,owner,id"
    ).fetchall()
    assert store.needs_upgrade()
    with pytest.raises(UserDataError) as error:
        store.state()
    assert error.value.code == "record_upgrade_required"
    if fail:
        replace = store.records.replace

        def interrupted(*args, **kwargs):
            replace(*args, **kwargs)
            raise OSError("Simulated upgrade interruption")

        with monkeypatch.context() as patch:
            patch.setattr(store.records, "replace", interrupted)
            with pytest.raises(OSError):
                store.upgrade()
        assert (
            store.db.execute(
                "SELECT * FROM application_records ORDER BY kind,owner,id"
            ).fetchall()
            == before
        )
        assert store.needs_upgrade()
    store.upgrade()
    saved = store.state()
    assert saved["value"] == original
    assert saved["revision"] == 2
    assert not store.needs_upgrade()
    store.upgrade()
    assert store.state() == saved
    backup = tmp_path / "backups/before-question-retirement/app.sqlite3"
    with sqlite3.connect(backup) as old:
        assert (
            old.execute(
                "SELECT value FROM application_records WHERE kind='root' AND id='drafts'"
            ).fetchone()
            is None
        )
        assert old.execute(
            "SELECT value FROM application_records WHERE kind='drafts'"
        ).fetchone()
    store.close()
    reopened = UserData(tmp_path)
    assert reopened.state()["value"] == original
    reopened.close()


def test_cannot_remove_a_collection_while_its_entries_remain(tmp_path):
    store = UserData(tmp_path)
    original = data()
    original["drafts"] = {"kept": {"text": "不得丢失", "references": []}}
    store.save(original, 0)
    with pytest.raises(UserDataError, match="集合仍有条目"):
        store.save_records(
            store.store_id,
            [
                {
                    "kind": "root",
                    "owner": "",
                    "id": "drafts",
                    "before": {"position": 0, "value": {}},
                    "after": None,
                }
            ],
        )
    assert store.state()["value"] == original
    assert store.state()["revision"] == 1
    store.close()


def test_missing_draft_root_starts_service_and_uses_normal_upgrade(tmp_path):
    original = data()
    original["drafts"] = {"question-research": {"text": "重启保留", "references": []}}
    store = UserData(tmp_path)
    store.save(original, 0)
    with store.db:
        store.db.execute(
            "DELETE FROM application_records WHERE kind='root' AND id='drafts'"
        )
    with store.db:
        # 与出错原库一致：资料目录已完成统一，不由另一次资料迁移改写应用记录。
        store.db.execute(
            "INSERT OR REPLACE INTO metadata VALUES ('unifiedMaterials', '1')"
        )
    store.close()
    endpoint = "/local-api/v1/user/state"
    failures = []
    with TestClient(
        create_app(
            tmp_path / "ai", startup_failure=lambda *args: failures.append(args)
        ),
        headers=HEADERS,
    ) as client:
        assert client.get("/healthz").status_code == 200
        response = client.get(endpoint)
        assert response.status_code == 409
        assert response.json()["code"] == "record_upgrade_required"
        upgraded = client.post(f"{endpoint}/upgrade", json={})
        assert upgraded.status_code == 200, upgraded.text
        saved = client.get(endpoint).json()
        assert saved["value"]["drafts"] == original["drafts"]
    assert failures == []
    with TestClient(create_app(tmp_path / "ai"), headers=HEADERS) as reopened:
        assert reopened.get(endpoint).json()["value"]["drafts"] == original["drafts"]


def test_bad_collection_type_is_rejected_without_losing_drafts(tmp_path):
    store = UserData(tmp_path)
    original = data()
    original["drafts"] = {"kept": {"text": "保留", "references": []}}
    store.save(original, 0)
    with pytest.raises(UserDataError):
        store.save_records(
            store.store_id,
            [
                {
                    "kind": "root",
                    "owner": "",
                    "id": "drafts",
                    "before": {"position": 0, "value": {}},
                    "after": {"position": 0, "value": []},
                }
            ],
        )
    assert store.state()["value"] == original
    store.close()


@pytest.mark.parametrize("repair_old_data", [False, True])
def test_reading_progress_collections_preserve_both_maps(tmp_path, repair_old_data):
    store = UserData(tmp_path)
    store.save(data(), 0)
    position = {"scroll": {"top": 120, "left": 8}}
    document = {"zoom": 1.25, "continuous": False}
    saved = store.save_records(
        store.store_id,
        [
            {
                "kind": kind,
                "owner": "",
                "id": "reading-document",
                "before": None,
                "after": {"position": 0, "value": value},
            }
            for kind, value in (("positions", position), ("documents", document))
        ],
    )
    expected = {
        "positions": {"reading-document": position},
        "documents": {"reading-document": document},
    }
    assert store.state()["value"]["readingProgress"] == expected
    assert any(item["id"] == "readingProgress" for item in saved["changes"])
    if repair_old_data:
        with store.db:
            store.db.execute(
                "DELETE FROM application_records WHERE kind='root' AND id='readingProgress'"
            )
    store.close()
    reopened = UserData(tmp_path)
    assert reopened.needs_upgrade() is repair_old_data
    if repair_old_data:
        reopened.upgrade()
    assert reopened.state()["value"]["readingProgress"] == expected
    assert not reopened.needs_upgrade()
    reopened.close()
