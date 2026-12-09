import hashlib
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from test_backups import BASE, STATE, exported, inspected
from test_service import HEADERS
from test_user_data import data

from solvemate_local.initial_assets import NOTE_IMAGE
from solvemate_local.main import create_app
from solvemate_local.note_images import MAX_BYTES

IMAGES = "/local-api/v1/user/note-images"
BINARY = {"content-type": "application/octet-stream"}


def png_bytes():
    output = BytesIO()
    Image.new("RGB", (12, 8), "green").save(output, format="PNG")
    return output.getvalue()


@pytest.mark.parametrize("kind", ["note-images", "chat-images"])
def test_local_image_upload_validation_and_deduplication(tmp_path, kind):
    endpoint = f"/local-api/v1/user/{kind}"
    with TestClient(create_app(user_directory=tmp_path), headers=HEADERS) as client:
        directory = tmp_path / "uploads" / kind
        initial_files = set(directory.glob("*"))
        payload = png_bytes()
        filename = hashlib.sha256(payload).hexdigest() + ".png"
        for _ in range(2):
            response = client.post(endpoint, content=payload, headers=BINARY)
            assert response.status_code == 201, response.text
            assert response.json() == {"name": filename}
        assert set(directory.iterdir()) == initial_files | {directory / filename}

        response = client.get(f"{endpoint}/{filename}")
        assert response.content == payload
        assert response.headers["content-type"] == "image/png"
        assert response.headers["x-content-type-options"] == "nosniff"
        assert client.get(f"{endpoint}/missing.png").status_code == 404
        assert (
            client.post(endpoint, content=b"<svg></svg>", headers=BINARY).status_code
            == 422
        )
        assert (
            client.post(
                endpoint, content=b"x" * (MAX_BYTES + 1), headers=BINARY
            ).status_code
            == 413
        )
        assert set(directory.iterdir()) == initial_files | {directory / filename}


def test_initial_note_image_backup_and_restart_restore_deleted_builtin(tmp_path):
    content = NOTE_IMAGE.read_bytes()
    name = hashlib.sha256(content).hexdigest() + ".png"
    relative = f"uploads/note-images/{name}"
    markdown = (
        Path(__file__).resolve().parents[3] / "apps/web/src/data/svm-note.md"
    ).read_text(encoding="utf-8")
    assert relative in markdown
    with TestClient(create_app(user_directory=tmp_path), headers=HEADERS) as client:
        assert client.get(f"{IMAGES}/{name}").content == content
        value = data()
        value["noteLibrary"]["notes"] = [
            {
                **value["noteLibrary"]["notes"][0],
                "id": "builtin-note-svm",
                "content": markdown,
                "origins": [],
            }
        ]
        response = client.put(STATE, json={"value": value, "expectedRevision": 0})
        assert response.status_code == 200, response.text
        archive = exported(client)
        with ZipFile(BytesIO(archive)) as bundle:
            assert bundle.read(relative) == content
        (tmp_path / relative).unlink()
        token = inspected(client, archive)
        assert client.post(f"{BASE}/{token}/restore", json={}).status_code == 200
        assert client.get(f"{IMAGES}/{name}").content == content
        current = client.get(STATE).json()
        value = current["value"]
        value["noteLibrary"]["notes"] = []
        assert (
            client.put(
                STATE, json={"value": value, "expectedRevision": current["revision"]}
            ).status_code
            == 200
        )
    (tmp_path / relative).unlink()
    with TestClient(create_app(user_directory=tmp_path), headers=HEADERS) as client:
        assert client.get(STATE).status_code == 409
        assert client.post(STATE + "/upgrade", json={}).status_code == 200
        notes = client.get(STATE).json()["value"]["noteLibrary"]["notes"]
        assert [n["id"] for n in notes] == ["builtin-note-svm"]
        assert client.get(f"{IMAGES}/{name}").content == content


def test_note_image_and_markdown_restore_together(tmp_path):
    with TestClient(create_app(user_directory=tmp_path), headers=HEADERS) as client:
        payload = png_bytes()
        image = client.post(IMAGES, content=payload, headers=BINARY).json()["name"]
        relative_path = f"uploads/note-images/{image}"
        value = data()
        markdown = f"![示意图]({relative_path})"
        value["noteLibrary"]["notes"][0]["content"] = markdown
        saved = client.put(STATE, json={"value": value, "expectedRevision": 0})
        assert saved.status_code == 200, saved.text

        archive = exported(client)
        with ZipFile(BytesIO(archive)) as contents:
            assert contents.read(relative_path) == payload
        (tmp_path / relative_path).unlink()
        token = inspected(client, archive)
        response = client.post(f"{BASE}/{token}/restore", json={})
        assert response.status_code == 200, response.text
        restored = client.get(STATE).json()["value"]
        assert restored["noteLibrary"]["notes"][0]["content"] == markdown
        assert client.get(f"{IMAGES}/{image}").content == payload
