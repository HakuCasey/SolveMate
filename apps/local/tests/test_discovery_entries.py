"""发现内容只写入对应本地条目，失败不覆盖已有内容。"""

import json
import sqlite3
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from test_backups import BASE, exported, inspected
from test_service import HEADERS, fake_registry

from solvemate_local.discovery_entries import (
    DiscoveryFields,
    validate_discovery_entries,
)
from solvemate_local.main import create_app
from solvemate_local.user_data import UserData, UserDataError


def fields(**changes):
    return DiscoveryFields(
        category="courses", title="课程", url="https://example.org/course", **changes
    )


def test_scoped_crud_and_reopen(tmp_path, monkeypatch):
    user = UserData(tmp_path)

    def reject(*args, **kwargs):
        pytest.fail("Discovery must not load or save all application records")

    monkeypatch.setattr(user.records, "load", reject)
    first, second = str(uuid4()), str(uuid4())
    a = user.discovery.change(first, fields(tags=["数学", "数学"]), 0, user.store_id)[
        "entry"
    ]
    user.discovery.change(second, fields(), 0, user.store_id)
    assert a["tags"] == ["数学"]
    b = user.discovery.change(first, fields(description="已修改"), 1, user.store_id)[
        "entry"
    ]
    assert b["revision"] > a["revision"]
    assert b["createdAt"] == a["createdAt"]
    user.close()
    user = UserData(tmp_path)
    assert len(user.discovery.snapshot()["entries"]) == 2
    assert (
        user.discovery.change(first, None, b["revision"], user.store_id)["entry"]
        is None
    )
    assert [e["id"] for e in user.discovery.snapshot()["entries"]] == [second]
    user.close()


def test_conflicts_never_overwrite(tmp_path):
    user = UserData(tmp_path)
    ident = str(uuid4())
    user.discovery.change(ident, fields(), 0, user.store_id)
    for revision, store in [(0, user.store_id), (1, "old-directory")]:
        with pytest.raises(UserDataError) as error:
            user.discovery.change(
                ident, fields(description="过期修改"), revision, store
            )
        assert error.value.status == 409
    assert user.discovery.snapshot()["entries"][0]["description"] == ""
    user.discovery.change(ident, None, 1, user.store_id)
    with pytest.raises(UserDataError):
        user.discovery.change(ident, fields(), 1, user.store_id)
    assert not user.discovery.snapshot()["entries"]
    user.close()


@pytest.mark.parametrize(
    "changes",
    [
        {"url": "javascript:alert(1)"},
        {"url": "file:///tmp/test"},
        {"title": "   "},
        {"startsAt": "2026-12-01T00:00:00Z"},
        {
            "category": "competitions",
            "startsAt": "2026-12-02T00:00:00Z",
            "endsAt": "2026-12-01T00:00:00Z",
        },
        {"category": "competitions", "startsAt": "2026-12-01T00:00:00"},
    ],
)
def test_invalid_fields(changes):
    with pytest.raises(ValidationError):
        DiscoveryFields.model_validate(
            {
                "category": "courses",
                "title": "课程",
                "url": "https://example.org",
                **changes,
            }
        )


def test_optional_schedule_and_old_database(tmp_path):
    with sqlite3.connect(":memory:") as old:
        validate_discovery_entries(old)
    user = UserData(tmp_path)
    value = DiscoveryFields(
        category="competitions",
        title="竞赛",
        url="https://example.org",
        registrationDeadline="2026-12-04T10:00:00+08:00",
    )
    entry = user.discovery.change(uuid4(), value, 0, user.store_id)["entry"]
    assert entry["startsAt"] is None
    validate_discovery_entries(user.db)
    with user.db:
        user.db.execute(
            "UPDATE discovery_entries SET value=?",
            (json.dumps({**entry, "schemaVersion": 2}),),
        )
    with pytest.raises(ValueError):
        validate_discovery_entries(user.db)
    with pytest.raises(UserDataError):
        user.discovery.snapshot()
    user.close()


def test_api_backup_restore_and_old_window(tmp_path, monkeypatch):
    monkeypatch.setenv("DSH_HOME", str(tmp_path / "harness"))
    app = create_app(tmp_path / "ai", registry=fake_registry())
    path = "/local-api/v1/user/discovery"
    with TestClient(app, headers=HEADERS) as client:
        store = client.get(path).json()["storeId"]
        ident = str(uuid4())
        payload = {
            "storeId": store,
            "expectedRevision": 0,
            "value": fields().model_dump(mode="json"),
        }
        response = client.put(f"{path}/{ident}", json=payload)
        assert response.status_code == 200, response.text
        archive = exported(client)
        assert (
            client.put(
                f"{path}/{ident}",
                json={**payload, "expectedRevision": 1, "value": None},
            ).status_code
            == 200
        )
        token = inspected(client, archive)
        response = client.post(f"{BASE}/{token}/restore", json={})
        assert response.status_code == 200, response.text
        loaded = client.get(path).json()
        assert loaded["entries"][0]["id"] == ident
        assert loaded["entries"][0]["title"] == "课程"
        assert loaded["storeId"] == store
        assert loaded["entries"][0]["revision"] > 1
        assert (
            client.put(
                f"{path}/{ident}", json={**payload, "expectedRevision": 1}
            ).status_code
            == 409
        )
