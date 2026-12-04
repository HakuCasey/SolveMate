import hashlib
import json

import pytest
from pydantic import ValidationError

from solvemate_server.discovery import DiscoveryCatalog
from solvemate_server.publish import publish
from solvemate_server.repository import ContentRepository, RepositoryError


def test_snapshot_api_checksum_etag_and_republication(client, content_settings):
    catalog = client.get("/api/v1/catalog.json").json()
    version = catalog["discovery"]["version"]
    response = client.get(f"/api/v1/discovery/{version}.json")
    assert response.status_code == 200
    assert hashlib.sha256(response.content).hexdigest() == version
    assert len(response.json()["entries"]) == len(
        json.loads((content_settings.data_dir / "discovery.json").read_bytes())[
            "entries"
        ]
    )
    assert (
        client.get(
            f"/api/v1/discovery/{version}.json",
            headers={"If-None-Match": response.headers["etag"]},
        ).status_code
        == 304
    )
    assert client.get("/api/v1/discovery/" + "0" * 64 + ".json").status_code == 404
    assert client.get("/api/v1/discovery/not-a-version.json").status_code == 422
    assert (
        publish(
            content_settings.data_dir, content_settings.content_dir
        ).discovery.version
        == version
    )


def test_update_retains_immutable_snapshot(client, content_settings):
    before = client.get("/api/v1/catalog.json").json()["discovery"]["version"]
    path = content_settings.data_dir / "discovery.json"
    source = json.loads(path.read_bytes())
    source["entries"][0]["description"] += " 更新说明。"
    path.write_text(json.dumps(source), encoding="utf-8")
    after = publish(
        content_settings.data_dir, content_settings.content_dir
    ).discovery.version
    assert before != after
    assert client.get(f"/api/v1/discovery/{before}.json").status_code == 200
    assert client.get("/api/v1/catalog.json").json()["discovery"]["version"] == after


@pytest.mark.parametrize(
    "change", ["duplicate", "reference", "url", "timezone", "dates"]
)
def test_invalid_source_keeps_previous_publication(content_settings, change):
    path = content_settings.data_dir / "discovery.json"
    source = json.loads(path.read_bytes())
    if change == "duplicate":
        source["entries"].append(source["entries"][0])
    if change == "reference":
        source["entries"][0]["categories"] = ["missing"]
    if change == "url":
        source["entries"][0]["url"] = "javascript:alert(1)"
    if change == "timezone":
        source["entries"][1]["schedule"]["starts_at"] = "2027-01-28T17:00:00"
    if change == "dates":
        source["entries"][1]["schedule"]["ends_at"] = "2026-01-01T00:00:00Z"
    root = content_settings.content_dir
    before = (root / "catalog.json").read_bytes()
    path.write_text(json.dumps(source), encoding="utf-8")
    with pytest.raises(ValidationError):
        publish(content_settings.data_dir, root)
    assert (root / "catalog.json").read_bytes() == before
    ContentRepository(root).validate()


def test_corruption_is_rejected(content_settings):
    repo = ContentRepository(content_settings.content_dir)
    version = repo.catalog().discovery.version
    (content_settings.content_dir / "discovery" / f"{version}.json").write_bytes(b"{}")
    with pytest.raises(RepositoryError):
        repo.validate()


def test_legacy_catalog_without_discovery_remains_readable(content_settings):
    path = content_settings.content_dir / "catalog.json"
    source = json.loads(path.read_bytes())
    source.pop("discovery")
    path.write_text(json.dumps(source), encoding="utf-8")
    assert ContentRepository(content_settings.content_dir).validate().discovery is None


def test_source_dates_and_links_are_required(content_settings):
    source = json.loads((content_settings.data_dir / "discovery.json").read_bytes())
    source["entries"][0].pop("source_url")
    with pytest.raises(ValidationError):
        DiscoveryCatalog.model_validate(source)


def test_pages_restore_keeps_discovery_history(content_settings, tmp_path):
    from functools import partial
    from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
    from threading import Thread

    from solvemate_server.publish import restore_publication

    root = content_settings.content_dir
    original = ContentRepository(root).catalog().discovery.version
    path = content_settings.data_dir / "discovery.json"
    source = json.loads(path.read_bytes())
    source["entries"][0]["description"] += " Source updated."
    path.write_text(json.dumps(source), encoding="utf-8")
    updated = publish(content_settings.data_dir, root).discovery.version
    handler = partial(SimpleHTTPRequestHandler, directory=str(root))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            target = tmp_path / "restored"
            restore_publication(f"http://127.0.0.1:{server.server_port}", target)
            restored = ContentRepository(target)
            assert restored.validate().discovery.versions == [original, updated]
            assert (
                restored.discovery_release(original).entries[0].description
                != restored.discovery_release(updated).entries[0].description
            )
        finally:
            server.shutdown()
            worker.join()
