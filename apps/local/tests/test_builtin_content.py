"""内置内容升级使用正式存储，覆盖旧版、删除、用户修改及失败重试。"""

from copy import deepcopy

import pytest
from fastapi.testclient import TestClient
from test_service import HEADERS
from test_user_data import data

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


def test_different_ppt_keeps_original_and_adds_distinct_version(tmp_path):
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
    skill = next(
        s for s in result["questionResearch"]["skills"] if s["id"].startswith(PPT + "-")
    )
    assert skill["instructions"]["content"] == preset(PPT)["instructions"]["content"]
    assert skill["template"]["content"] == preset(PPT)["template"]["content"]
    assert skill["title"] == "PPT 生成（新版）"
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
        == 1
    )
    assert not store.needs_upgrade()
    store.close()


def test_deleted_items_stay_deleted_after_new_catalog_and_restart(
    tmp_path, monkeypatch
):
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
    assert store.state()["value"]["noteLibrary"]["notes"] == []
    assert store.state()["value"]["questionResearch"]["skills"] == []
    assert not store.needs_upgrade()
    store.close()


def test_old_deleted_items_use_existing_deletion_evidence(tmp_path):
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
    assert not any(
        n["id"] == NOTE for n in store.state()["value"]["noteLibrary"]["notes"]
    )
    assert not any(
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


def test_first_install_and_user_deletions_survive_backup_restore(tmp_path):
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
        assert result["noteLibrary"]["notes"] == []
        assert result["questionResearch"]["skills"] == []
    with TestClient(create_app(user_directory=tmp_path), headers=HEADERS) as client:
        result = client.get(STATE).json()
        assert result["value"]["noteLibrary"]["notes"] == []
        assert result["value"]["questionResearch"]["skills"] == []


def test_note_content_update_keeps_user_location_and_changes_intact(
    tmp_path, monkeypatch
):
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
    assert notes[0] == initial["noteLibrary"]["notes"][0]
    updated = notes[1]
    assert updated["content"].endswith("新增正文")
    assert updated["id"].startswith(NOTE + "-")
    assert updated["title"] == "支持向量机：从间隔到分类（新版）"
    assert updated["notebookId"] == "notebook-unclassified"
    assert updated["revision"] == 1
    store.close()


def test_template_copy_and_new_skill_use_the_same_file(tmp_path):
    from solvemate_local.workspace_templates import PPT_TEMPLATE, PPT_TEMPLATE_SOURCE

    workspace = tmp_path / "ai/workspace"
    original = workspace / PPT_TEMPLATE
    original.parent.mkdir(parents=True)
    original.write_bytes(b"user template")
    initial = data()
    old = preset(PPT)
    old["instructions"]["content"] = "用户的原技能"
    initial["questionResearch"] = skill_workspace([old])
    store = old_directory(tmp_path, initial)
    store.upgrade()
    skills = store.state()["value"]["questionResearch"]["skills"]
    assert next(s for s in skills if s["id"] == PPT) == old
    new = next(s for s in skills if s["id"].startswith(PPT + "-"))
    relative = new["template"]["content"].split("：", 1)[1].split("（", 1)[0]
    assert relative != PPT_TEMPLATE.as_posix()
    assert (workspace / relative).read_bytes() == PPT_TEMPLATE_SOURCE.read_bytes()
    assert original.read_bytes() == b"user template"
    before = sorted(str(p) for p in workspace.rglob("*.pptx"))
    store.upgrade()
    assert sorted(str(p) for p in workspace.rglob("*.pptx")) == before
    assert not store.needs_upgrade()
    store.close()


def test_removed_new_copy_is_not_added_again_on_later_version(tmp_path, monkeypatch):
    initial = data()
    old = preset(PPT)
    old["instructions"]["content"] = "旧内容"
    initial["questionResearch"] = skill_workspace([old])
    store = old_directory(tmp_path, initial)
    store.upgrade()
    new = next(
        s
        for s in store.state()["value"]["questionResearch"]["skills"]
        if s["id"].startswith(PPT + "-")
    )
    key = ("skills", "", new["id"])
    store.save_records(
        store.store_id,
        [
            {
                "kind": "skills",
                "owner": "",
                "id": new["id"],
                "before": store.records.entry(key),
                "after": None,
            }
        ],
    )
    # 即使增量变更历史清理，删除选择仍在元数据中。
    with store.db:
        store.db.execute("DELETE FROM application_changes")
    catalog = deepcopy(bundled.CATALOG)
    next(e for e in catalog if e["value"]["id"] == PPT)["value"]["instructions"][
        "content"
    ] += "\n后续版本"
    monkeypatch.setattr(bundled, "CATALOG", catalog)
    store.upgrade()
    assert not any(
        s["id"].startswith(PPT + "-")
        for s in store.state()["value"]["questionResearch"]["skills"]
    )
    assert (
        next(
            s
            for s in store.state()["value"]["questionResearch"]["skills"]
            if s["id"] == PPT
        )
        == old
    )
    store.close()


def test_duplicate_skill_titles_get_distinct_new_names(tmp_path):
    initial = data()
    old = preset(PPT)
    old["instructions"]["content"] = "用户修改"
    other = {**preset(PPT), "id": "user-other", "title": "PPT 生成（新版）"}
    initial["questionResearch"] = skill_workspace([old, other])
    store = old_directory(tmp_path, initial)
    store.upgrade()
    skills = store.state()["value"]["questionResearch"]["skills"]
    assert (
        next(s for s in skills if s["id"].startswith(PPT + "-"))["title"]
        == "PPT 生成（新版 2）"
    )
    assert skills[:2] == [old, other]
    store.close()
