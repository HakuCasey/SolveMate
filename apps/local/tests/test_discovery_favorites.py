"""收藏按条目独立持久化，备份恢复和失败操作不丢失原有状态。"""

import sqlite3
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from test_backups import BASE, exported, inspected
from test_service import HEADERS, fake_registry

from solvemate_local.discovery_entries import DiscoveryFields
from solvemate_local.discovery_favorites import (
    FavoriteWrite,
    validate_discovery_favorites,
)
from solvemate_local.main import create_app
from solvemate_local.user_data import UserData, UserDataError


def change(user, **fields):
    return user.discovery_favorites.change(
        FavoriteWrite(
            **{
                "source": "https://example.org/api/v1",
                "kind": "discovery",
                "resourceId": "same-id",
                "saved": True,
                "storeId": user.store_id,
                **fields,
            }
        )
    )


def test_independent_idempotent_writes_and_reopen(tmp_path, monkeypatch):
    user = UserData(tmp_path)

    def reject(*args, **kwargs):
        pytest.fail("Favorites must not load all application data")

    monkeypatch.setattr(user.records, "load", reject)
    change(user)
    change(user)
    change(user, kind="skill")
    change(user, source="https://another.example.org/api/v1")
    assert len(user.discovery_favorites.snapshot()["entries"]) == 3
    change(user, saved=False)
    change(user, saved=False)
    user.close()
    user = UserData(tmp_path)
    assert len(user.discovery_favorites.snapshot()["entries"]) == 2
    before = user.discovery_favorites.snapshot()
    with pytest.raises(UserDataError) as failure:
        change(user, storeId="old-directory")
    assert failure.value.status == 409
    assert user.discovery_favorites.snapshot() == before
    user.close()


def test_local_delete_and_old_backup(tmp_path):
    with sqlite3.connect(":memory:") as db:
        validate_discovery_favorites(db)
    user = UserData(tmp_path)
    ident = str(uuid4())
    with pytest.raises(UserDataError) as failure:
        change(user, source="", kind="local", resourceId=ident)
    assert failure.value.status == 404
    entry = user.discovery.change(
        ident,
        DiscoveryFields(category="courses", title="课程", url="https://example.org"),
        0,
        user.store_id,
    )["entry"]
    change(user, source="", kind="local", resourceId=ident)
    user.discovery.change(ident, None, entry["revision"], user.store_id)
    assert user.discovery_favorites.snapshot()["entries"] == []
    user.close()


def test_api_backup_restore(tmp_path, monkeypatch):
    monkeypatch.setenv("DSH_HOME", str(tmp_path / "harness"))
    app = create_app(tmp_path / "ai", registry=fake_registry())
    path = "/local-api/v1/user/discovery-favorites"
    with TestClient(app, headers=HEADERS) as client:
        store = client.get(path).json()["storeId"]
        payload = {
            "source": "https://example.org/api/v1",
            "kind": "material",
            "resourceId": "a",
            "saved": True,
            "storeId": store,
        }
        response = client.put(path, json=payload)
        assert response.status_code == 200, response.text
        archive = exported(client)
        assert client.put(path, json={**payload, "saved": False}).status_code == 200
        token = inspected(client, archive)
        assert client.post(f"{BASE}/{token}/restore", json={}).status_code == 200
        assert client.get(path).json()["entries"] == [
            {"source": payload["source"], "kind": "material", "resourceId": "a"}
        ]
        assert (
            client.put(path, json={**payload, "source": "file:///tmp"}).status_code
            == 422
        )
