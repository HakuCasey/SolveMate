import io
import json
import sqlite3
import zipfile
from contextlib import closing
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from test_backups import BASE, exported, inspected
from test_service import HEADERS, FakeAcp, connect, fake_registry, payload, settled
from test_user_data import data, robot_record

from solvemate_local.main import create_app
from solvemate_local.models import TurnRequest
from solvemate_local.record_migration import (
    AI_DATABASE_VERSION,
    PPT_SKILL,
    research_rows,
    upgrade_research_rows,
)
from solvemate_local.user_data import encoded

STATE = "/local-api/v1/user/state"
UPGRADE = f"{STATE}/upgrade"
SKILL = {
    "id": "user-skill-fixture",
    "title": "我的复习技能",
    "customTitle": "期末复习",
    "description": "",
    "instructions": {
        "id": "original-skill",
        "title": "自定义",
        "content": "保留我的指令。",
    },
    "template": {"id": "original-template", "title": "模板", "content": "# 复习"},
    "source": "user",
    "updatedAt": 123,
}
CONTEXT = {
    "kind": "question-research",
    "skillId": SKILL["id"],
    "skillTitle": SKILL["customTitle"],
    "instructions": SKILL["instructions"],
    "template": SKILL["template"],
}


def old_context(context):
    names = {"instructions": "skill", "skillId": "toolId", "skillTitle": "toolTitle"}
    return {names.get(key, key): value for key, value in context.items()}


def make_legacy_application(db):
    for kind, owner, ident, raw in db.execute(
        "SELECT kind,owner,id,value FROM application_records"
    ).fetchall():
        item = json.loads(raw)
        next_kind = kind
        if (kind, ident) == ("root", "schemaVersion"):
            item = 4
        elif (kind, ident) == ("root", "questionResearch"):
            item["context"] = old_context(CONTEXT)
            item["tools"] = item.pop("skills")
            item["selectedToolId"] = item.pop("selectedSkillId")
            item["templates"] = []
        elif kind == "skills":
            next_kind = "tools"
            item["skill"] = item.pop("instructions")
        elif isinstance(item, dict) and item.get("research"):
            item["research"] = old_context(item["research"])
        db.execute(
            "UPDATE application_records SET kind=?,value=? WHERE kind=? AND owner=? AND id=?",
            (next_kind, encoded(item), kind, owner, ident),
        )
    for ident, raw in db.execute("SELECT id,value FROM pending_questions").fetchall():
        item = json.loads(raw)
        item["research"] = old_context(item["research"])
        db.execute(
            "UPDATE pending_questions SET value=? WHERE id=?", (encoded(item), ident)
        )
    db.execute(
        "UPDATE state SET value=? WHERE id=1",
        (encoded({"schemaVersion": 5, "recordStorage": 3}),),
    )
    db.execute("PRAGMA user_version=3")


def make_legacy_ai(db):
    for ident, raw in db.execute("SELECT id,value FROM turns").fetchall():
        item = json.loads(raw)
        item["research"] = old_context(item["research"])
        db.execute("UPDATE turns SET value=? WHERE id=?", (encoded(item), ident))
    db.execute("PRAGMA user_version=4")


def seed_legacy(root):
    fixtures_path = (
        Path(__file__).resolve().parents[3]
        / "packages/contracts/fixtures/ai-metadata.json"
    )
    fixtures = {
        entry["name"]: entry["value"]
        for entry in json.loads(fixtures_path.read_text(encoding="utf-8"))
    }
    ident = str(uuid4())
    robot = {**robot_record(), "id": "teacher"}
    saved = {
        **data(),
        "robots": [robot],
        "defaultRobotId": "teacher",
        "conversations": [
            {
                **fixtures["ConversationMetadata"],
                "id": ident,
                "title": "旧版教研对话",
                "robotId": "teacher",
                "robotIdentity": {
                    "id": "teacher",
                    "name": robot["name"],
                    "icon": robot["icon"],
                },
                "aiConfig": {
                    "connectionId": "deepseek-local",
                    "modelId": "opaque-model-a",
                    "reasoningEffort": "off",
                },
                "binding": None,
                "messages": [],
                "turns": [],
                "research": CONTEXT,
                "example": False,
            }
        ],
        "questionResearch": {
            "source": None,
            "conversationId": ident,
            "skills": [SKILL],
            "selectedSkillId": SKILL["id"],
        },
    }
    app = create_app(root / "ai", registry=fake_registry())
    first = {**payload("旧版问题", ident), "research": CONTEXT}
    waiting = {
        **payload("旧版待发送问题", ident),
        "connectionId": "deepseek-local",
        "model": "opaque-model-a",
        "reasoningEffort": "off",
        "research": CONTEXT,
    }
    with TestClient(app, headers=HEADERS) as client:
        response = client.put(STATE, json={"value": saved, "expectedRevision": 0})
        assert response.status_code == 200, response.text
        connect(client)
        response = client.post("/local-api/v1/turns", json=first)
        assert response.status_code == 202, response.text
        settled(client, first["id"])
        with app.state.user.lock, app.state.user.db:
            app.state.user.db.execute(
                "INSERT INTO paused_conversation_queues (conversation) VALUES (?)",
                (ident,),
            )
            app.state.user.db.execute(
                "INSERT INTO pending_questions VALUES (?,?,0,1,'waiting',?)",
                (
                    waiting["id"],
                    ident,
                    encoded(
                        TurnRequest.model_validate(waiting).model_dump(mode="json")
                    ),
                ),
            )
        archive = exported(client)
    with closing(sqlite3.connect(root / "app.sqlite3")) as db, db:
        make_legacy_application(db)
    with closing(sqlite3.connect(root / "ai/state.sqlite3")) as db, db:
        make_legacy_ai(db)
    return ident, first["id"], waiting["id"], archive


@pytest.mark.parametrize("interrupt", [None, "saving", "ai_committed"])
def test_upgrade_preserves_custom_skill_history_and_queue(
    tmp_path, monkeypatch, interrupt
):
    monkeypatch.setenv("DSH_HOME", str(tmp_path / "harness"))
    FakeAcp.calls = []
    ident, turn_id, queued, _ = seed_legacy(tmp_path)
    if interrupt == "ai_committed":
        # 进程若在两个提交之间停止，AI 数据库是新的，应用数据库仍是旧的。
        with closing(sqlite3.connect(tmp_path / "ai/state.sqlite3")) as db, db:
            db.executemany(
                "UPDATE turns SET value=? WHERE id=?",
                upgrade_research_rows(research_rows(db, "turns")),
            )
            db.execute(f"PRAGMA user_version={AI_DATABASE_VERSION}")
    calls = len(FakeAcp.calls)
    app = create_app(tmp_path / "ai", registry=fake_registry())
    with TestClient(app, headers=HEADERS) as client:
        assert client.get(STATE).json()["code"] == "record_upgrade_required"
        turn_url = f"/local-api/v1/turns/{turn_id}"
        assert client.get(turn_url).status_code == 409
        if interrupt == "saving":
            original = app.state.user.records.replace

            def fail(*args, **kwargs):
                original(*args, **kwargs)
                raise sqlite3.OperationalError("injected write failure")

            with monkeypatch.context() as patch:
                patch.setattr(app.state.user.records, "replace", fail)
                assert client.post(UPGRADE, json={}).status_code == 503
                assert client.get(UPGRADE).json()["step"] == "saving"
                assert client.get(STATE).status_code == 409
        response = client.post(UPGRADE, json={})
        assert response.status_code == 200, response.text
        result = response.json()["value"]
        assert result["questionResearch"]["skills"] == [
            PPT_SKILL,
            SKILL,
            *data()["questionResearch"]["skills"][1:],
        ]
        assert result["questionResearch"]["selectedSkillId"] == SKILL["id"]
        assert result["conversations"][0]["messages"][0]["research"] == CONTEXT
        assert client.get(turn_url).json()["research"] == CONTEXT
        assert client.get(UPGRADE).json()["completed"] == [
            "checking",
            "backup",
            "converting",
            "saving",
        ]
        queue = client.get(f"/local-api/v1/user/send-queue/{ident}").json()
        assert queue["paused"] and [item["id"] for item in queue["items"]] == [queued]
        assert len(FakeAcp.calls) == calls
    with TestClient(
        create_app(tmp_path / "ai", registry=fake_registry()), headers=HEADERS
    ) as client:
        assert client.get(STATE).status_code == 200
        assert client.get(UPGRADE).json()["state"] == "completed"


def test_restores_legacy_skill_backup(tmp_path, monkeypatch):
    monkeypatch.setenv("DSH_HOME", str(tmp_path / "harness"))
    root = tmp_path / "old"
    _, _, _, raw = seed_legacy(root)
    with zipfile.ZipFile(io.BytesIO(raw)) as source:
        source.extractall(tmp_path / "archive")
    archive = tmp_path / "archive"
    for name in ("app.sqlite3", "ai/state.sqlite3"):
        with closing(sqlite3.connect(archive / name)) as db, db:
            (make_legacy_application if name.startswith("app") else make_legacy_ai)(db)
    from solvemate_local.backups import Backups

    (archive / "manifest.json").unlink()
    backup = tmp_path / "old.zip"
    Backups.archive(None, archive, backup)
    with TestClient(
        create_app(tmp_path / "new" / "ai", registry=fake_registry()), headers=HEADERS
    ) as client:
        token = inspected(client, backup.read_bytes())
        response = client.post(f"{BASE}/{token}/restore", json={})
        assert response.status_code == 200, response.text
        assert client.get(STATE).json()["value"]["questionResearch"]["skills"] == [
            PPT_SKILL,
            SKILL,
            *data()["questionResearch"]["skills"][1:],
        ]
