"""内置内容升级使用正式存储，覆盖旧版、删除、用户修改及失败重试。"""

from copy import deepcopy

import pytest
from fastapi.testclient import TestClient
from test_service import HEADERS
from test_user_data import sparse_data as data

from solvemate_local import builtin_content as bundled
from solvemate_local.initial_assets import IMAGE_NAME, NOTE_IMAGE
from solvemate_local.main import create_app
from solvemate_local.user_data import UserData

NOTE = "builtin-note-svm"
PPT = "builtin-custom-ppt-generation"


def preset(ident):
    return deepcopy(
        next(e["value"] for e in bundled.CATALOG if e["value"]["id"] == ident)
    )


def old_directory(path, value=None):
    store = UserData(path)
    store.save(value or data(), 0)
    # 已发布旧版没有内置内容发放版本。只移除此字段，不伪造客户端数据。
    with store.db:
        store.db.execute("DELETE FROM metadata WHERE id=?", (bundled.RECEIPT,))
    return store


def skill_workspace(skills):
    return {
        "source": None,
        "conversationId": None,
        "skills": skills,
        "selectedSkillId": None,
    }


def test_old_install_adds_missing_content_and_image_once(tmp_path):
    store = old_directory(tmp_path)
    original = deepcopy(store.state()["value"])
    assert store.needs_upgrade()
    store.upgrade()
    saved = store.state()
    assert [n["id"] for n in saved["value"]["noteLibrary"]["notes"]] == [
        "note-original",
        NOTE,
    ]
    assert (
        saved["value"]["noteLibrary"]["notes"][0] == original["noteLibrary"]["notes"][0]
    )
    assert [s["id"] for s in saved["value"]["questionResearch"]["skills"]] == [
        PPT,
        "question-development",
        "question-explanation",
    ]
    assert (store.builtins.images / IMAGE_NAME).read_bytes() == NOTE_IMAGE.read_bytes()
    assert not store.needs_upgrade()
    store.upgrade()
    assert store.state() == saved
    store.close()
    store = UserData(tmp_path)
    assert not store.needs_upgrade()
    assert store.state() == saved
    store.close()


def test_different_ppt_keeps_original_without_another_version(tmp_path):
    initial = data()
    old = preset(PPT)
    old["instructions"]["content"] = "旧版技能要求"
    initial["questionResearch"] = skill_workspace([old])
    initial["questionResearch"]["selectedSkillId"] = PPT
    store = old_directory(tmp_path, initial)
    store.upgrade()
    result = store.state()["value"]
    assert (
        next(s for s in result["questionResearch"]["skills"] if s["id"] == PPT) == old
    )
    assert len(result["questionResearch"]["skills"]) == 3
    assert not any(
        s["id"].startswith(PPT + "-") for s in result["questionResearch"]["skills"]
    )
    assert result["questionResearch"]["selectedSkillId"] == PPT
    assert result["conversations"] == initial["conversations"]
    store.close()


@pytest.mark.parametrize("change", ["instructions", "template", "customTitle", "draft"])
def test_old_user_changes_and_draft_baseline_remain_unchanged(tmp_path, change):
    initial = data()
    old = preset(PPT)
    old["instructions"]["content"] = "旧版技能要求"
    if change in {"instructions", "template"}:
        old[change]["content"] = "用户自己的内容"
    elif change == "customTitle":
        old["customTitle"] = "用户自己的名称"
    else:
        initial["skillDrafts"] = {
            PPT: {
                "title": old["title"],
                "instructions": "未保存的修改",
                "template": old["template"]["content"],
                "baseUpdatedAt": old["updatedAt"],
                "baseTitle": old["title"],
            }
        }
    initial["questionResearch"] = skill_workspace([old])
    store = old_directory(tmp_path, initial)
    store.upgrade()
    result = store.state()["value"]
    assert (
        next(s for s in result["questionResearch"]["skills"] if s["id"] == PPT) == old
    )
    assert result.get("skillDrafts") == initial.get("skillDrafts")
    assert (
        len(
            [
                s
                for s in result["questionResearch"]["skills"]
                if s["id"].startswith(PPT + "-")
            ]
        )
        == 0
    )
    assert not store.needs_upgrade()
    store.close()


def test_deleted_items_are_added_after_restart_with_the_same_ids(tmp_path, monkeypatch):
    store = old_directory(tmp_path)
    store.upgrade()
    value = store.state()["value"]
    value["noteLibrary"]["notes"] = []
    value["questionResearch"]["skills"] = []
    store.save(value, store.state()["revision"])
    store.close()
    catalog = deepcopy(bundled.CATALOG)
    for item in catalog:
        item["value"]["description" if item["kind"] == "skills" else "content"] += (
            "\n新版"
        )
    monkeypatch.setattr(bundled, "CATALOG", catalog)
    store = UserData(tmp_path)
    assert store.needs_upgrade()
    store.upgrade()
    assert [n["id"] for n in store.state()["value"]["noteLibrary"]["notes"]] == [NOTE]
    assert {s["id"] for s in store.state()["value"]["questionResearch"]["skills"]} == {
        PPT,
        "question-development",
        "question-explanation",
    }
    assert not store.needs_upgrade()
    store.close()


def test_old_deletion_history_does_not_prevent_missing_items(tmp_path):
    initial = data()
    initial["noteLibrary"]["notes"].append(preset(NOTE))
    initial["questionResearch"] = skill_workspace([preset(PPT)])
    store = old_directory(tmp_path, initial)
    changes = []
    for kind, ident in [("notes", NOTE), ("skills", PPT)]:
        key = (kind, "", ident)
        changes.append(
            {
                "kind": kind,
                "owner": "",
                "id": ident,
                "before": store.records.entry(key),
                "after": None,
            }
        )
    store.save_records(store.store_id, changes)
    store.upgrade()
    assert any(n["id"] == NOTE for n in store.state()["value"]["noteLibrary"]["notes"])
    assert any(
        s["id"] == PPT for s in store.state()["value"]["questionResearch"]["skills"]
    )
    store.close()


def test_modified_note_and_newer_download_remain_unchanged(tmp_path):
    initial = data()
    note = {**preset(NOTE), "content": "用户编辑的公式 $x^2$", "revision": 3}
    initial["noteLibrary"]["notes"].append(note)
    downloaded = {
        **preset("question-development"),
        "version": "a" * 64,
        "updatedAt": 9999999999999,
    }
    downloaded["instructions"]["content"] = "在线下载的新版本"
    initial["questionResearch"] = skill_workspace([downloaded])
    store = old_directory(tmp_path, initial)
    store.upgrade()
    value = store.state()["value"]
    assert next(n for n in value["noteLibrary"]["notes"] if n["id"] == NOTE) == note
    assert (
        next(
            s
            for s in value["questionResearch"]["skills"]
            if s["id"] == downloaded["id"]
        )
        == downloaded
    )
    store.close()


@pytest.mark.parametrize("phase", ["image", "records"])
def test_failed_upgrade_retains_data_and_retries(tmp_path, monkeypatch, phase):
    store = old_directory(tmp_path)
    original = store.state()
    with monkeypatch.context() as patch:

        def fail(*args, **kwargs):
            raise OSError("simulated upgrade failure")

        patch.setattr(
            store.builtins if phase == "image" else store.records,
            "prepare_assets" if phase == "image" else "replace",
            fail,
        )
        with pytest.raises(OSError, match="upgrade failure"):
            store.upgrade()
    assert store.state() == original
    assert store.builtins.receipts() == {}
    assert store.needs_upgrade()
    store.upgrade()
    assert not store.needs_upgrade()
    assert (
        len(
            [
                n
                for n in store.state()["value"]["noteLibrary"]["notes"]
                if n["id"] == NOTE
            ]
        )
        == 1
    )
    assert list((tmp_path / "backups").glob("before-records-*.json"))
    store.close()


def test_app_startup_upgrades_existing_directory_and_uses_image_route(tmp_path):
    store = old_directory(tmp_path)
    store.close()
    with TestClient(create_app(user_directory=tmp_path), headers=HEADERS) as client:
        assert client.get("/local-api/v1/user/state").status_code == 409
        response = client.post("/local-api/v1/user/state/upgrade", json={})
        assert response.status_code == 200, response.text
        value = response.json()["value"]
        assert any(n["id"] == NOTE for n in value["noteLibrary"]["notes"])
        image = client.get("/local-api/v1/user/note-images/" + IMAGE_NAME)
        assert image.content == NOTE_IMAGE.read_bytes()


def test_backup_restore_adds_missing_items_and_restart_is_idempotent(tmp_path):
    from test_backups import BASE, STATE, exported, inspected

    with TestClient(create_app(user_directory=tmp_path), headers=HEADERS) as client:
        value = data()
        value["noteLibrary"]["notes"] = [preset(NOTE)]
        value["questionResearch"] = skill_workspace([preset(PPT)])
        assert (
            client.put(STATE, json={"value": value, "expectedRevision": 0}).status_code
            == 200
        )
        current = client.get(STATE).json()
        current["value"]["noteLibrary"]["notes"] = []
        current["value"]["questionResearch"]["skills"] = []
        assert (
            client.put(
                STATE,
                json={
                    "value": current["value"],
                    "expectedRevision": current["revision"],
                },
            ).status_code
            == 200
        )
        archive = exported(client)
        token = inspected(client, archive)
        assert client.post(f"{BASE}/{token}/restore", json={}).status_code == 200
        result = client.get(STATE).json()["value"]
        assert [n["id"] for n in result["noteLibrary"]["notes"]] == [NOTE]
        assert {s["id"] for s in result["questionResearch"]["skills"]} == {
            PPT,
            "question-development",
            "question-explanation",
        }
    with TestClient(create_app(user_directory=tmp_path), headers=HEADERS) as client:
        result = client.get(STATE).json()
        assert result["value"]["noteLibrary"]["notes"][0]["id"] == NOTE
        assert len(result["value"]["questionResearch"]["skills"]) == 3


def test_unchanged_note_updates_in_place_without_another_id(tmp_path, monkeypatch):
    initial = data()
    initial["noteLibrary"]["notes"] = [preset(NOTE)]
    store = UserData(tmp_path)
    store.save(initial, 0)
    store.close()
    catalog = deepcopy(bundled.CATALOG)
    entry = next(e for e in catalog if e["kind"] == "notes")
    entry["value"]["content"] += "\n新增正文"
    monkeypatch.setattr(bundled, "CATALOG", catalog)
    store = UserData(tmp_path)
    store.upgrade()
    notes = store.state()["value"]["noteLibrary"]["notes"]
    assert len(notes) == 1
    updated = notes[0]
    assert updated["content"].endswith("新增正文")
    assert updated["id"] == NOTE
    assert updated["title"] == preset(NOTE)["title"]
    assert updated["notebookId"] == "notebook-unclassified"
    assert updated["revision"] == 2
    assert updated["createdAt"] == initial["noteLibrary"]["notes"][0]["createdAt"]
    saved = store.state()
    assert not store.needs_upgrade()
    store.upgrade()
    assert store.state() == saved
    store.close()


def test_template_copy_and_restored_skill_use_the_same_file(tmp_path):
    from solvemate_local.workspace_templates import PPT_TEMPLATE, PPT_TEMPLATE_SOURCE

    workspace = tmp_path / "ai/workspace"
    original = workspace / PPT_TEMPLATE
    original.parent.mkdir(parents=True)
    original.write_bytes(b"user template")
    store = old_directory(tmp_path)
    store.upgrade()
    skills = store.state()["value"]["questionResearch"]["skills"]
    skill = next(s for s in skills if s["id"] == PPT)
    relative = skill["template"]["content"].split("：", 1)[1].split("（", 1)[0]
    assert relative != PPT_TEMPLATE.as_posix()
    assert (workspace / relative).read_bytes() == PPT_TEMPLATE_SOURCE.read_bytes()
    assert original.read_bytes() == b"user template"
    before = sorted(str(p) for p in workspace.rglob("*.pptx"))
    store.upgrade()
    assert sorted(str(p) for p in workspace.rglob("*.pptx")) == before
    assert not store.needs_upgrade()
    store.close()


def test_legacy_deleted_receipt_is_removed_and_missing_item_restored(tmp_path):
    import json

    store = old_directory(tmp_path)
    with store.db:
        store.db.execute(
            "INSERT OR REPLACE INTO metadata VALUES (?,?)",
            (
                bundled.RECEIPT,
                json.dumps(
                    {
                        f"skills:{PPT}": {
                            "version": bundled.fingerprint("skills", preset(PPT)),
                            "deleted": True,
                        }
                    }
                ),
            ),
        )
        store.db.execute("DELETE FROM application_changes")
    store.upgrade()
    assert next(
        s
        for s in store.state()["value"]["questionResearch"]["skills"]
        if s["id"] == PPT
    )
    assert all(set(item) == {"version"} for item in store.builtins.receipts().values())
    assert not store.needs_upgrade()
    store.close()


@pytest.mark.parametrize("edited", [None, "instructions", "template", "title", "draft"])
def test_catalog_update_preserves_user_edits_and_updates_only_unchanged_skill(
    tmp_path, monkeypatch, edited
):
    store = old_directory(tmp_path)
    store.upgrade()
    value = store.state()["value"]
    skill = next(s for s in value["questionResearch"]["skills"] if s["id"] == PPT)
    if edited:
        if edited in {"instructions", "template"}:
            skill[edited]["content"] = "用户明确修改的内容"
        elif edited == "title":
            skill["title"] = "用户修改的技能名称"
        else:
            value["skillDrafts"] = {
                PPT: {
                    "title": skill["title"],
                    "instructions": "用户未保存的技能要求",
                    "template": skill["template"]["content"],
                    "baseUpdatedAt": skill["updatedAt"],
                    "baseTitle": skill["title"],
                }
            }
        store.save(value, store.state()["revision"])
    original = deepcopy(skill)
    catalog = deepcopy(bundled.CATALOG)
    next(e for e in catalog if e["value"]["id"] == PPT)["value"]["instructions"][
        "content"
    ] += "\n后续版本"
    monkeypatch.setattr(bundled, "CATALOG", catalog)
    store.upgrade()
    skills = store.state()["value"]["questionResearch"]["skills"]
    assert len(skills) == 3
    result = next(s for s in skills if s["id"] == PPT)
    if edited:
        assert result == original
        assert store.state()["value"].get("skillDrafts") == value.get("skillDrafts")
    else:
        assert result["instructions"]["content"].endswith("后续版本")
        assert result["updatedAt"] > original["updatedAt"]
    assert not store.needs_upgrade()
    saved = store.state()
    store.upgrade()
    assert store.state() == saved
    store.close()


def test_same_title_different_id_does_not_replace_missing_builtin(tmp_path):
    initial = data()
    other = {**preset(PPT), "id": "user-other"}
    initial["questionResearch"] = skill_workspace([other])
    store = old_directory(tmp_path, initial)
    store.upgrade()
    skills = store.state()["value"]["questionResearch"]["skills"]
    assert skills[0] == other
    assert len([s for s in skills if s["id"] == PPT]) == 1
    assert not any(s["id"].startswith(PPT + "-") for s in skills)
    store.close()
