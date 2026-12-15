"""格式 5 的拆分存储升级，不覆盖技能，补回缺失的内置内容。"""

from copy import deepcopy

import pytest
from test_data_upgrade import CONTEXT, SKILL
from test_user_data import data

from solvemate_local.record_migration import PPT_SKILL, RECORD_FORMAT
from solvemate_local.user_data import UserData, encoded


@pytest.mark.parametrize("fail", [False, True])
def test_v5_split_store_upgrade_and_repeat(tmp_path, monkeypatch, fail):
    store = UserData(tmp_path)
    old = {
        **data(),
        "schemaVersion": 5,
        "questionResearch": {
            "source": None,
            "conversationId": None,
            "context": deepcopy(CONTEXT),
            "skills": [deepcopy(SKILL)],
            "selectedSkillId": SKILL["id"],
        },
    }
    with store.db:
        store.records.replace(old, 7)
        store.db.execute(
            "UPDATE state SET value=?",
            (encoded({"schemaVersion": 5, "recordStorage": 4}),),
        )
    assert store.needs_upgrade()
    if fail:
        original = store.records.replace

        def interrupted(*args, **kwargs):
            original(*args, **kwargs)
            raise OSError("simulated interruption")

        with monkeypatch.context() as patch:
            patch.setattr(store.records, "replace", interrupted)
            with pytest.raises(OSError):
                store.upgrade()
        assert store.needs_upgrade()
    steps = []
    store.upgrade(steps.append)
    assert steps == ["checking", "backup", "converting", "saving"]
    assert not store.needs_upgrade()
    result = store._state()["value"]
    assert result["schemaVersion"] == RECORD_FORMAT
    assert result["questionResearch"]["skills"][:2] == [PPT_SKILL, SKILL]
    assert [s["id"] for s in result["questionResearch"]["skills"][2:]] == [
        "question-development",
        "question-explanation",
    ]
    assert "context" not in result["questionResearch"]
    result["questionResearch"]["skills"] = [SKILL]
    store.save(result, store._state()["revision"])
    store.upgrade()
    assert store._state()["value"]["questionResearch"]["skills"] == [
        SKILL,
        *data()["questionResearch"]["skills"],
    ]
    assert list((tmp_path / "backups").iterdir())
    store.close()


def test_v6_authoring_contexts_become_ordinary_without_losing_content(tmp_path):
    from solvemate_local.record_migration import upgrade_records, upgrade_research_owner

    old = {**data(), "schemaVersion": 6}
    context = {
        "kind": "skill-authoring",
        "skillId": "kept-skill",
        "skillTitle": "草稿",
        "instructions": {},
        "template": {},
    }
    message = {
        "id": "message-kept",
        "role": "user",
        "content": "请分析这个技能",
        "research": context,
        "references": [],
    }
    old["conversations"] = [
        {
            "id": "conversation-kept",
            "research": context,
            "messages": [message],
            "turns": [],
        }
    ]
    old["skillDrafts"] = {
        "kept-skill": {"title": "草稿", "instructions": "保留指令", "template": ""}
    }
    new = upgrade_records(old)
    assert new["schemaVersion"] == RECORD_FORMAT
    assert new["conversations"][0] == {
        "id": "conversation-kept",
        "messages": [{k: v for k, v in message.items() if k != "research"}],
        "turns": [],
    }
    assert new["skillDrafts"] == old["skillDrafts"]
    assert upgrade_records(new) == new
    queued = {
        "id": "queued",
        "research": context,
        "history": [message],
        "conversationSnapshot": {"id": "c", "research": context},
    }
    migrated = upgrade_research_owner(queued)
    assert "research" not in migrated
    assert "research" not in migrated["history"][0]
    assert migrated["conversationSnapshot"] == {"id": "c"}
    assert upgrade_research_owner(migrated) is migrated


@pytest.mark.parametrize("fail", [False, True])
def test_unreachable_skill_chat_drafts_are_backed_up_and_recovered(
    tmp_path, monkeypatch, fail
):
    from solvemate_local.record_migration import upgrade_records

    store = UserData(tmp_path)
    old = data()
    old["questionResearch"] = {
        "source": None,
        "conversationId": None,
        "selectedSkillId": None,
        "skills": [deepcopy(SKILL)],
    }
    current = {"text": "当前输入", "references": []}
    attachment = {"text": "旧输入", "references": [], "imageIds": ["a" * 64 + ".png"]}
    previous = {"text": "暂存输入", "references": []}
    no_history = {"text": "没有历史返回入口", "references": []}
    removed = {"text": "技能已删除但输入保留", "references": []}
    old["drafts"] = {
        "robot:workspace": current,
        "skill:user-skill-fixture:skill-authoring": {
            **attachment,
            "savedDrafts": [previous],
        },
        "skill:user-skill-fixture:skill-trial": no_history,
        "skill:removed:skill-trial": removed,
    }
    before = deepcopy(old)
    with store.db:
        store.builtins.prepare_assets(old)
        store.records.replace(old, 7)
    assert store.needs_upgrade()
    if fail:
        original = store.records.replace

        def interrupted(*args, **kwargs):
            original(*args, **kwargs)
            raise OSError("simulated interruption")

        with monkeypatch.context() as patch:
            patch.setattr(store.records, "replace", interrupted)
            with pytest.raises(OSError):
                store.upgrade()
        assert store._record()[1] == old
    steps = []
    store.upgrade(steps.append)
    assert steps == ["checking", "backup", "converting", "saving"]
    result = store.state()["value"]
    assert result["drafts"] == {
        "robot:workspace": {
            **current,
            "savedDrafts": [removed, previous, attachment, no_history],
        }
    }
    assert result["questionResearch"] == {
        **old["questionResearch"],
        "skills": [SKILL, *data()["questionResearch"]["skills"]],
    }
    assert {
        k: v for k, v in result.items() if k not in {"drafts", "questionResearch"}
    } == {k: v for k, v in old.items() if k not in {"drafts", "questionResearch"}}
    assert old == before
    assert upgrade_records(result) is result
    revision = store.state()["revision"]
    store.upgrade()
    assert store.state()["revision"] == revision
    assert not store.needs_upgrade()
    assert list((tmp_path / "backups").glob("before-records-*.json"))
    store.close()


@pytest.mark.parametrize("fail", [False, True])
def test_retired_lecture_drafts_do_not_return_after_upgrade(
    tmp_path, monkeypatch, fail
):
    from solvemate_local.record_migration import upgrade_records

    store = UserData(tmp_path)
    old = data()
    skill = {**deepcopy(SKILL), "id": "lecture-development"}
    old["questionResearch"] = {
        "source": None,
        "conversationId": None,
        "selectedSkillId": skill["id"],
        "skills": [skill],
    }
    old["skillDrafts"] = {
        skill["id"]: {
            "title": "讲义研发",
            "instructions": "旧指令",
            "template": "旧模板",
        }
    }
    old["drafts"] = {
        "robot:workspace": {"text": "当前输入", "references": []},
        "skill:lecture-development:skill-trial": {"text": "不要恢复", "references": []},
        "skill:lecture-development:skill-authoring": {
            "text": "也不要恢复",
            "references": [],
        },
    }
    before = deepcopy(old)
    with store.db:
        store.builtins.prepare_assets(old)
        store.records.replace(old, 7)
        store.db.execute(
            "INSERT INTO draft_writers VALUES (?, ?)",
            ("skill:lecture-development:skill-trial", "old-writer"),
        )
    assert store.needs_upgrade()
    if fail:
        original = store.records.replace

        def interrupted(*args, **kwargs):
            original(*args, **kwargs)
            raise OSError("simulated interruption")

        with monkeypatch.context() as patch:
            patch.setattr(store.records, "replace", interrupted)
            with pytest.raises(OSError):
                store.upgrade()
        assert store._record()[1] == old
    store.upgrade()
    result = store.state()["value"]
    assert result["questionResearch"]["skills"] == data()["questionResearch"]["skills"]
    assert result["questionResearch"]["selectedSkillId"] is None
    assert result["skillDrafts"] == {}
    assert store.db.execute("SELECT count(*) FROM draft_writers").fetchone()[0] == 0
    assert result["drafts"] == {"robot:workspace": old["drafts"]["robot:workspace"]}
    assert upgrade_records(result) == result
    store.upgrade()
    assert store.state()["value"] == result
    assert old == before
    store.close()
