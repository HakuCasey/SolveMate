"""题目库下线：结构化识别、原子升级、失败恢复与旧备份不会复活题目。"""

import json
import sqlite3
from copy import deepcopy
from pathlib import Path
from zipfile import ZipFile

import pytest
from test_user_data import data

from solvemate_local.question_retirement import contains_question
from solvemate_local.record_migration import RECORD_FORMAT, upgrade_records
from solvemate_local.user_data import UserData, encoded, validate_data


def conversation(ident):
    fixtures = json.loads(
        (
            Path(__file__).resolve().parents[3]
            / "packages/contracts/fixtures/ai-metadata.json"
        ).read_text(encoding="utf-8")
    )
    value = deepcopy(
        next(
            f["value"]
            for f in fixtures
            if f["name"] == "ConversationMetadata" and f["valid"]
        )
    )
    value.update(
        id=ident,
        binding=None,
        selection=None,
        messages=[
            {"id": ident + "-message", "role": "user", "content": "请解释这道题目"}
        ],
        turns=[],
        example=False,
    )
    return value


def old_data():
    value = data()
    value["schemaVersion"] = 7
    old, normal = conversation("bank-chat"), conversation("normal-chat")
    old["material"] = {
        "materialId": "calculus:questions",
        "contentVersion": "example-1",
        "questionId": "M001",
    }
    value["conversations"] = [old, normal]
    value["noteLibrary"]["notes"][0]["origins"] = [
        {
            "kind": "question",
            "materialId": "calculus:questions",
            "version": "example-1",
            "questionId": "M001",
        },
        {
            "kind": "conversation",
            "conversationId": "bank-chat",
            "messageIds": ["bank-chat-message"],
        },
    ]
    value["drafts"] = {
        "conversation:bank-chat": {"text": "旧草稿", "references": []},
        "ordinary-chat": {"text": "题目这个词不代表题目库", "references": []},
    }
    return value


def test_removes_bank_conversations_but_keeps_normal_questions_and_notes():
    old = old_data()
    original = deepcopy(old)
    result = upgrade_records(old)
    validate_data(result)
    assert old == original
    assert result["conversations"] == [old["conversations"][1]]
    assert result["noteLibrary"]["notes"][0]["content"] == "原笔记"
    assert result["noteLibrary"]["notes"][0]["origins"] == []
    assert set(result["drafts"]) == {"ordinary-chat"}
    assert not contains_question(result)
    assert upgrade_records(result) is result


def seed(root):
    user = UserData(root)
    value = old_data()
    user.records.replace(value, 4)
    user.db.executescript("""CREATE TABLE pending_questions (id TEXT, conversation TEXT, value TEXT);
      CREATE TABLE paused_conversation_queues (conversation TEXT);
      CREATE TABLE materials(id TEXT, value TEXT);
      CREATE TABLE material_versions(material TEXT, version TEXT, value TEXT);""")
    user.db.execute(
        "INSERT INTO pending_questions VALUES ('queued','bank-chat',?)",
        (
            encoded(
                {
                    "conversationId": "bank-chat",
                    "reference": {"material": value["conversations"][0]["material"]},
                }
            ),
        ),
    )
    user.db.execute("INSERT INTO paused_conversation_queues VALUES ('bank-chat')")
    user.db.execute(
        "INSERT INTO materials VALUES ('calculus:questions',?)",
        (encoded({"kind": "questions"}),),
    )
    user.db.execute(
        "INSERT INTO material_versions VALUES ('calculus:questions','example-1','{}')"
    )
    user.db.commit()
    ai = root / "ai.sqlite3"
    with sqlite3.connect(ai) as db:
        db.executescript("""CREATE TABLE turns(id TEXT, conversation_id TEXT, value TEXT);
        CREATE TABLE bindings(conversation_id TEXT, external_id TEXT);
        PRAGMA user_version=6;""")
        db.execute(
            "INSERT INTO turns VALUES ('turn','bank-chat',?)",
            (
                encoded(
                    {
                        "conversationId": "bank-chat",
                        "reference": {
                            "material": value["conversations"][0]["material"]
                        },
                    }
                ),
            ),
        )
        db.execute("INSERT INTO bindings VALUES ('bank-chat','native-id')")
    return user, ai, value


def test_upgrade_cleans_queue_executions_materials_and_is_repeatable(tmp_path):
    user, ai, original = seed(tmp_path)
    assert user.needs_upgrade()
    user.upgrade(ai_path=ai)
    assert user.state()["value"]["schemaVersion"] == RECORD_FORMAT
    assert [c["id"] for c in user.state()["value"]["conversations"]] == ["normal-chat"]
    for table in (
        "pending_questions",
        "paused_conversation_queues",
        "materials",
        "material_versions",
    ):
        assert user.db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0
    with sqlite3.connect(ai) as db:
        assert db.execute("SELECT COUNT(*) FROM turns").fetchone()[0] == 0
        assert db.execute("SELECT COUNT(*) FROM bindings").fetchone()[0] == 0
    snapshot = user.state()
    user.upgrade(ai_path=ai)
    assert user.state() == snapshot
    assert not user.needs_upgrade()
    assert (tmp_path / "backups/before-question-retirement/app.sqlite3").is_file()
    backup = next((tmp_path / "backups").glob("before-records-v8-*.json"))
    assert json.loads(backup.read_text(encoding="utf-8"))["appData"] == original
    user.close()


def test_failure_before_saving_preserves_all_data_and_can_retry(tmp_path):
    user, ai, original = seed(tmp_path)

    def fail(step):
        if step == "saving":
            raise OSError("test write failure")

    with pytest.raises(OSError, match="test write failure"):
        user.upgrade(fail, ai_path=ai)
    assert user._record()[1] == original
    assert user.db.execute("SELECT COUNT(*) FROM pending_questions").fetchone()[0] == 1
    user.upgrade(ai_path=ai)
    assert len(user.state()["value"]["conversations"]) == 1
    user.close()


def test_old_package_is_removed_but_pdf_bytes_are_preserved(tmp_path):
    user, ai, _ = seed(tmp_path)
    version = "a" * 64
    directory = tmp_path / "community/calculus" / version
    directory.mkdir(parents=True)
    manifest = {
        "files": [
            {"kind": "questions", "path": "questions/questions.json"},
            {"kind": "textbook-pdf", "path": "textbooks/primer.pdf"},
        ]
    }
    with ZipFile(directory / "package.zip", "w") as package:
        package.writestr("questions/questions.json", '{"questions":[1]}')
        package.writestr("textbooks/primer.pdf", b"exact PDF bytes")
    user.db.execute(
        "INSERT INTO versions VALUES (?,?,?,1)",
        ("calculus", version, encoded(manifest)),
    )
    user.db.execute("INSERT INTO heads VALUES (?,?)", ("calculus", version))
    user.db.commit()
    user.upgrade(ai_path=ai)
    assert not (directory / "package.zip").exists()
    assert not (directory / "files/questions/questions.json").exists()
    assert (directory / "files/textbooks/primer.pdf").read_bytes() == b"exact PDF bytes"
    assert user.db.execute("SELECT COUNT(*) FROM versions").fetchone()[0] == 0
    user.close()


def test_restoring_old_backup_does_not_reintroduce_question_conversations(tmp_path):
    from fastapi.testclient import TestClient
    from test_backups import BASE, STATE, exported, inspected
    from test_service import HEADERS, fake_registry

    from solvemate_local.main import create_app

    app = create_app(tmp_path / "ai", registry=fake_registry())
    with TestClient(app, headers=HEADERS) as client:
        # 构造真实旧格式备份，不经过新版保存校验。
        app.state.user.records.replace(old_data(), 2)
        app.state.user.db.commit()
        raw = exported(client)
        app.state.user.records.replace(data(), 3)
        app.state.user.db.commit()
        token = inspected(client, raw)
        response = client.post(f"{BASE}/{token}/restore", json={})
        assert response.status_code == 200, response.text
        result = client.get(STATE).json()["value"]
        assert [c["id"] for c in result["conversations"]] == ["normal-chat"]
        assert result["noteLibrary"]["notes"][0]["content"] == "原笔记"
        assert result["noteLibrary"]["notes"][0]["origins"] == []


def test_early_material_migration_preserves_ids_for_coordinated_retirement(tmp_path):
    from solvemate_local.material_migration import migrate_materials

    user = UserData(tmp_path)
    user.records.replace(old_data(), 1)
    user.db.commit()
    migrate_materials(user, tmp_path / "uploads")
    # 资料转换不能提前移除对话；启动升级还需要这些编号清理原生绑定。
    _, persisted = user._record()
    assert persisted["schemaVersion"] == 7
    assert {c["id"] for c in persisted["conversations"]} == {"bank-chat", "normal-chat"}
    user.upgrade()
    assert [c["id"] for c in user.state()["value"]["conversations"]] == ["normal-chat"]
    user.close()


def test_retirement_removes_stale_reference_scopes_and_sort_orders(tmp_path):
    from solvemate_local.question_retirement import clean_links, retire_database

    user = UserData(tmp_path)
    with user.db:
        user.db.execute(
            "INSERT INTO metadata VALUES (?,?)",
            (
                "list-order:conversations:active",
                json.dumps(["bank-chat", "normal-chat"]),
            ),
        )
        user.db.execute(
            "INSERT INTO metadata VALUES (?,?)",
            ('list-order:["materials","calculus","questions"]', json.dumps(["M001"])),
        )
        retire_database(user.db, {"bank-chat"})
    assert user.list_orders()["orders"] == {"conversations:active": ["normal-chat"]}
    assert clean_links(
        {
            "references": {
                "question:calculus:M001": [],
                "conversation:bank-chat": [],
                "ordinary-chat": [],
            }
        },
        {"bank-chat"},
    ) == {"references": {"ordinary-chat": []}}
    user.close()
