from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from test_service import HEADERS
from test_user_data import data

from solvemate_local.data_cleanup import (
    DataLease,
    inspect_cleanup,
    read_store_id,
    remove_user_data,
)
from solvemate_local.data_location import DataLocation
from solvemate_local.main import create_app
from solvemate_local.user_data import UserData, UserDataError


def make_data(root):
    with closing(UserData(root)) as store:
        return store.store_id


def test_cleans_only_confirmed_store_and_preserves_other_files(tmp_path):
    default = tmp_path / "config" / "data"
    custom = tmp_path / "我的资料"
    default_id = make_data(default)
    active_id = make_data(custom)
    DataLocation(default).write(custom)
    external = tmp_path / "我的导出.zip"
    external.write_bytes(b"keep")
    keep = custom / "个人文件.txt"
    keep.touch()
    for name in ("ai", "uploads", "backups", "community", "logs"):
        (custom / name).mkdir()
        (custom / name / "managed").touch()
    plan = inspect_cleanup(default)
    assert plan == {"directory": str(custom), "storeId": active_id}
    with pytest.raises(UserDataError, match="变化"):
        remove_user_data(default, str(default), default_id)
    remove_user_data(default, plan["directory"], plan["storeId"])
    assert all(
        not (custom / name).exists()
        for name in ("app.sqlite3", "ai", "uploads", "backups", "community", "logs")
    )
    assert external.exists() and keep.exists()
    assert inspect_cleanup(default) == {"directory": str(custom), "storeId": None}
    assert DataLocation(default).current == custom
    assert make_data(custom) != active_id
    assert inspect_cleanup(default)["storeId"] != default_id


def test_busy_store_and_missing_custom_root_are_never_replaced_by_default(tmp_path):
    root = tmp_path / "data"
    default_id = make_data(root)
    selected = tmp_path / "removable"
    selected_id = make_data(selected)
    DataLocation(root).write(selected)
    with closing(DataLease(selected)), pytest.raises(UserDataError, match="正在使用"):
        remove_user_data(root, str(selected), selected_id)
    selected.rename(tmp_path / "removed")
    assert inspect_cleanup(root) == {"directory": str(selected), "storeId": None}
    with pytest.raises(UserDataError, match="不可用"):
        remove_user_data(root, str(root), default_id)
    assert (root / "app.sqlite3").exists()


def test_refuses_managed_symlink_before_deleting_any_data(tmp_path):
    root = tmp_path / "data"
    store_id = make_data(root)
    external = tmp_path / "source"
    external.mkdir()
    (external / "original.pdf").touch()
    try:
        (root / "uploads").symlink_to(external, target_is_directory=True)
    except OSError:
        pytest.skip("Symlink creation is unavailable")
    with pytest.raises(UserDataError, match="链接"):
        remove_user_data(root, str(root), store_id)
    assert (root / "app.sqlite3").exists()
    assert Path(external / "original.pdf").is_file()


def test_web_cleanup_reopens_same_directory_and_rejects_old_confirmation(tmp_path):
    default = tmp_path / "default" / "data"
    active = tmp_path / "用户数据"
    default_id = make_data(default)
    old_id = make_data(active)
    DataLocation(default).write(active)
    path = "/local-api/v1/user/directory/cleanup"
    state = "/local-api/v1/user/state"
    with TestClient(create_app(user_directory=default), headers=HEADERS) as client:
        assert (
            client.put(state, json={"value": data(), "expectedRevision": 0}).status_code
            == 200
        )
        plan = client.get(path).json()
        assert plan == {"directory": str(active), "storeId": old_id}
        assert (
            client.request(
                "DELETE", path, headers={"Origin": "https://example.com"}, json=plan
            ).status_code
            == 403
        )
        assert (
            client.request(
                "DELETE", path, json={**plan, "directory": str(default)}
            ).status_code
            == 422
        )
        assert client.get(state).json()["value"]["noteLibrary"]["notes"]

        outside = tmp_path / "original.pdf"
        outside.touch()
        managed = active / "uploads" / "copy.pdf"
        managed.parent.mkdir(exist_ok=True)
        managed.touch()
        with closing(DataLease(active)):
            assert client.request("DELETE", path, json=plan).status_code == 409
            assert managed.exists()
            assert client.get(state).json()["storeId"] == old_id
        deleted = client.request("DELETE", path, json=plan)
        assert deleted.status_code == 200, deleted.text
        fresh = client.get(state).json()
        assert fresh["storeId"] != old_id and fresh["value"] is None
        assert client.get(path).json()["directory"] == str(active)
        assert outside.exists() and not managed.exists()
        assert client.request("DELETE", path, json=plan).status_code == 422
        stale = client.put(
            state,
            json={"value": data(), "expectedRevision": 0, "expectedStoreId": old_id},
        )
        assert stale.status_code == 409
        assert read_store_id(default) == default_id
