"""图片批次、逐页 OCR 和停止后的恢复均使用独立用户目录。"""

import asyncio
import io
import time
from threading import Event

from fastapi.testclient import TestClient
from PIL import Image
from pypdf import PdfReader, PdfWriter
from reportlab.pdfgen import canvas
from test_service import HEADERS

from solvemate_local import image_ocr
from solvemate_local.main import create_app

API = "/local-api/v1/materials"


def image_bytes(color):
    stream = io.BytesIO()
    Image.new("RGB", (160, 240), color).save(stream, format="PNG")
    return stream.getvalue()


def upload(client, *images):
    return client.post(
        f"{API}/images",
        params={"title": "复习资料"},
        content=b"".join(images),
        headers={
            "Content-Type": "application/octet-stream",
            "X-SolveMate-Image-Sizes": ",".join(str(len(image)) for image in images),
        },
    )


def wait_status(client, endpoint, matches):
    for _ in range(300):
        response = client.get(endpoint + "/ocr")
        assert response.is_success, response.text
        state = response.json()
        if matches(state):
            return state
        time.sleep(0.02)
    raise AssertionError(state)


def test_import_failure_and_idempotency(tmp_path, monkeypatch):
    allow_finish = Event()

    async def blank(_action, _source, _page, _stage, _timeout):
        while not allow_finish.is_set():
            await asyncio.sleep(0.01)
        return 0, b"", b""

    monkeypatch.setattr(image_ocr, "run_image_process", blank)
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "uploads")
    one, two = image_bytes("red"), image_bytes("blue")
    with TestClient(app, headers=HEADERS) as client:
        broken = upload(client, one, b"bad image", two)
        assert broken.status_code == 422
        assert "第 2 张" in broken.json()["detail"]
        assert not any(item["source"] == "personal" for item in client.get(API).json())
        assert not list(app.state.materials.directory.glob("images-*"))
        response = upload(client, two, one)
        assert response.status_code == 201, response.text
        record = response.json()
        endpoint = f"{API}/{record['id']}/{record['currentVersion']}"
        assert record["version"]["status"] == "processing"
        assert record["availability"]["processing"]["ready"] is False
        pending = client.get(endpoint + "/reader")
        assert pending.status_code == 409
        assert pending.json()["code"] == "ocr_pending"
        originals = app.state.materials.folder(record) / "images"
        assert (originals / "1").read_bytes() == two
        assert (originals / "2").read_bytes() == one
        allow_finish.set()
        status = wait_status(client, endpoint, lambda result: result["ready"])
        reader = client.get(endpoint + "/reader")
        assert reader.headers["X-SolveMate-Ocr-Revision"] == status["readerRevision"]
        pdf = PdfReader(io.BytesIO(reader.content))
        assert len(pdf.pages) == 2
        with Image.open(io.BytesIO(pdf.pages[0].images[0].data)) as first:
            red, green, blue = first.getpixel((0, 0))
            assert blue > 240 and red < 15 and green < 15
        assert upload(client, two, one).json()["id"] == record["id"]


def test_ocr_failed_page_stop_and_restart(tmp_path, monkeypatch):
    attempts = []
    interrupted = Event()
    allow_finish = Event()

    async def ocr(_action, source, page, stage, _timeout):
        attempts.append(page)
        if page == 2 and attempts.count(2) == 1:
            return 1, b"", b""
        if page == 3 and not allow_finish.is_set():
            try:
                await asyncio.sleep(60)
            finally:
                interrupted.set()
        PdfWriter(clone_from=source).write(stage / "ocr.pdf")
        return 0, b"", b""

    monkeypatch.setattr(image_ocr, "run_image_process", ocr)
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "uploads")
    image = image_bytes("white")
    with TestClient(app, headers=HEADERS) as client:
        uploaded = upload(client, image, image, image)
        assert uploaded.status_code == 201, uploaded.text
        record = uploaded.json()
        endpoint = f"{API}/{record['id']}/{record['currentVersion']}"
        current = wait_status(
            client, endpoint, lambda status: status["currentPage"] == 3
        )
        assert current["completed"] == [1]
        assert not current["ready"]
        assert client.get(endpoint + "/reader").status_code == 409
        assert current["failures"] == {"2": "识别失败"}
        logs, _ = app.state.diagnostics.recent()
        assert any(
            row["code"] == "ocr_page_failed" and row["page"] == 2 for row in logs
        )
        assert client.post(endpoint + "/ocr", json={"action": "stop"}).is_success
        stopped = wait_status(
            client, endpoint, lambda status: status["phase"] == "stopped"
        )
        assert interrupted.is_set()
        assert stopped["completed"] == [1]
        assert stopped["ready"] and current["readerRevision"] is None
        assert client.get(endpoint + "/reader").status_code == 200
        assert (
            client.get(endpoint + "/metadata").json()["version"]["readerAssetId"]
            == stopped["readerRevision"]
        )
        assert (
            "processing"
            not in client.get(endpoint + "/metadata").json()["availability"]
        )
        assert not list(app.state.materials.folder(record).glob("ocr-work-*"))
    allow_finish.set()
    with TestClient(app, headers=HEADERS) as client:
        assert client.get(endpoint + "/ocr").json()["completed"] == [1]
        assert client.post(
            endpoint + "/ocr", json={"action": "retry", "page": 2}
        ).is_success
        finished = wait_status(
            client, endpoint, lambda status: status["phase"] == "finished"
        )
        assert finished["failures"] == {}
        assert sorted(finished["completed"]) == [1, 2, 3]
        assert attempts == [1, 2, 3, 2, 3]


def test_redo_keeps_reader_available_and_refreshes_page_text(tmp_path, monkeypatch):
    allow_redo = Event()
    fail_redo = Event()

    async def recognize(action, source, page, stage, _timeout):
        if action == "redo":
            while not allow_redo.is_set():
                await asyncio.sleep(0.01)
            if fail_redo.is_set():
                return 1, b"", b""
        writer = PdfWriter(clone_from=source)
        replacement = io.BytesIO()
        paper = canvas.Canvas(replacement)
        paper.drawString(10, 10, f"{action}-{page}")
        paper.save()
        replacement.seek(0)
        writer.pages[page - 1].replace_contents(None)
        writer.pages[page - 1].merge_page(PdfReader(replacement).pages[0])
        writer.write(stage / "ocr.pdf")
        return 0, b"", b""

    monkeypatch.setattr(image_ocr, "run_image_process", recognize)
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "uploads")
    photo = image_bytes("white")
    with TestClient(app, headers=HEADERS) as client:
        record = upload(client, photo, photo).json()
        endpoint = f"{API}/{record['id']}/{record['currentVersion']}"
        initial = wait_status(client, endpoint, lambda status: status["ready"])
        old = client.get(endpoint + "/reader")
        assert (
            PdfReader(io.BytesIO(client.get(endpoint + "/reader").content))
            .pages[1]
            .extract_text()
            .strip()
            == "ocr-2"
        )
        operation = {"action": "redo", "page": 2}
        pending = client.post(endpoint + "/ocr", json=operation).json()
        assert pending["redoPage"] == 2 and pending["ready"]
        assert client.get(endpoint + "/reader").content == old.content
        assert client.post(endpoint + "/ocr", json=operation).status_code == 409
        assert client.post(endpoint + "/ocr", json={"action": "stop"}).is_success
        stopped = wait_status(client, endpoint, lambda status: status.get("redoResult"))
        assert stopped["phase"] == "finished"
        assert stopped["redoResult"]["outcome"] == "stopped"
        assert client.get(endpoint + "/reader").content == old.content
        assert client.post(endpoint + "/ocr", json=operation).is_success
        allow_redo.set()
        changed = wait_status(
            client,
            endpoint,
            lambda status: status["readerRevision"] != initial["readerRevision"],
        )
        assert changed["redoPage"] is None and changed["ready"]
        assert (
            PdfReader(io.BytesIO(client.get(endpoint + "/reader").content))
            .pages[1]
            .extract_text()
            .strip()
            == "redo-2"
        )
        assert (
            PdfReader(io.BytesIO(client.get(endpoint + "/reader").content))
            .pages[0]
            .extract_text()
            .strip()
            == "ocr-1"
        )
        fail_redo.set()
        assert client.post(endpoint + "/ocr", json=operation).is_success
        failure = wait_status(
            client,
            endpoint,
            lambda status: status.get("redoResult", {}).get("outcome") == "failed",
        )
        assert failure["ready"]
        assert failure["readerRevision"] == changed["readerRevision"]
        assert (
            PdfReader(io.BytesIO(client.get(endpoint + "/reader").content))
            .pages[1]
            .extract_text()
            .strip()
            == "redo-2"
        )
