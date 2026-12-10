"""导入原件、处理失败恢复与资料引用的接口验证，不调用真实模型。"""

import io
import time
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject
from test_service import HEADERS

from solvemate_local import material_converter, processes
from solvemate_local.main import create_app
from solvemate_local.material_converter import MaterialError
from solvemate_local.materials import Materials
from solvemate_local.models import ReadingReference, Teacher, TurnRequest
from solvemate_local.service import AiService


def pdf_bytes():
    writer = PdfWriter()
    page = writer.add_blank_page(width=600, height=800)
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    page[NameObject("/Resources")] = DictionaryObject(
        {
            NameObject("/Font"): DictionaryObject(
                {NameObject("/F1"): writer._add_object(font)}
            )
        }
    )
    content = DecodedStreamObject()
    content.set_data(b"BT /F1 12 Tf 40 700 Td (int main\\(\\) { return 0; }) Tj ET")
    page[NameObject("/Contents")] = writer._add_object(content)
    stream = io.BytesIO()
    writer.write(stream)
    return stream.getvalue()


def upload(client, value=None, filename="lesson.pdf"):
    return client.post(
        "/local-api/v1/materials",
        params={"filename": filename},
        content=value or pdf_bytes(),
        headers={"content-type": "application/octet-stream"},
    )


def finished(client, ident):
    for _ in range(200):
        record = next(
            item
            for item in client.get("/local-api/v1/materials").json()
            if item["id"] == ident
        )
        if record["version"]["status"] != "processing":
            return record
        time.sleep(0.01)
    pytest.fail("Material processing did not finish.")


def test_import_deduplicate_read_and_reopen(tmp_path):
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        first = upload(client)
        assert first.status_code == 202, first.text
        record = finished(client, first.json()["id"])
        assert record["source"] == "personal"
        assert record["version"]["pageCount"] == 1
        assert record["version"]["status"] == "ready"
        reused = upload(client, filename="renamed.pdf")
        assert reused.status_code == 200
        assert reused.json()["id"] == record["id"]
        assert reused.json()["title"] == record["title"]
        path = f"/local-api/v1/materials/{record['id']}/{record['currentVersion']}"
        assert client.get(path + "/reader").content == pdf_bytes()
        assert (
            client.get(
                path.replace(record["currentVersion"], "0" * 64) + "/reader"
            ).status_code
            == 404
        )
        assert (
            client.get(
                path + "/reader", headers={"x-solvemate-client": "wrong"}
            ).status_code
            == 403
        )
    reopened = Materials(tmp_path / "materials")
    assert reopened.get(record["id"])["version"]["status"] == "ready"
    assert len([item for item in reopened.list() if item["source"] == "personal"]) == 1


def test_delete_copies_releases_files_and_keeps_metadata(tmp_path, monkeypatch):
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        original = finished(client, upload(client).json()["id"])
        ident, version = original["id"], original["currentVersion"]
        root = tmp_path / "materials" / ident
        source = root / version / "original.pdf"
        endpoint = f"/local-api/v1/materials/{ident}"
        body = {"expectedRevision": original["revision"], "deleteCopies": True}
        repository = app.state.materials.repository

        def fail_save(_):
            raise OSError("write failure")

        with monkeypatch.context() as patches:
            patches.setattr(repository, "mark_copies_removed", fail_save)
            failed = client.request("DELETE", endpoint, json=body)
            assert failed.status_code == 409, failed.text
        assert root.is_dir() and source.read_bytes() == pdf_bytes()
        assert repository.get(ident).get("deletedAt") is None
        assert client.get(f"{endpoint}/{version}/reader").status_code == 200

        response = client.request("DELETE", endpoint + "?processing=true", json=body)
        assert response.status_code == 200, response.text
        assert response.json()["availability"]["copiesRemoved"] is True
        assert not root.exists()
        assert client.get(f"{endpoint}/{version}/reader").status_code == 410
        assert client.get(f"{endpoint}/{version}/reader").status_code == 410
        assert (
            "copiesRemoved"
            not in client.get(f"{endpoint}/{version}/metadata").json()["availability"]
        )
    staging = tmp_path / "materials" / f".removed-{ident}"
    staging.mkdir()
    (staging / "original.pdf").write_bytes(pdf_bytes())
    reopened = Materials(tmp_path / "materials")
    assert reopened.get(ident)["availability"]["copiesRemoved"]
    assert not staging.exists()


def test_rename_move_delete_preserve_files_and_history_after_restart(tmp_path):
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        original = finished(client, upload(client).json()["id"])
        base = f"/local-api/v1/materials/{original['id']}"
        renamed = client.patch(
            base + "/title",
            json={
                "title": "  C 语言课堂讲义  ",
                "expectedRevision": original["revision"],
            },
        )
        assert renamed.status_code == 200, renamed.text
        record = renamed.json()
        assert record["title"] == "C 语言课堂讲义"
        assert record["version"] == original["version"]
        assert record["currentVersion"] == original["currentVersion"]
        assert (
            client.patch(
                base + "/title",
                json={"title": "过期名称", "expectedRevision": original["revision"]},
            ).status_code
            == 409
        )
        for title in [" ", "line\nbreak", "nul\0value", "a" * 241]:
            assert (
                client.patch(
                    base + "/title",
                    json={"title": title, "expectedRevision": record["revision"]},
                ).status_code
                == 422
            )
        moved = client.patch(
            base + "/subject",
            json={"subjectId": "c-language", "expectedRevision": record["revision"]},
        ).json()
        assert moved["subjectId"] == "c-language"
        deleted = client.request(
            "DELETE", base, json={"expectedRevision": moved["revision"]}
        )
        assert deleted.status_code == 200, deleted.text
        record = deleted.json()
        assert record["deletedAt"] > 0
        assert record["id"] == original["id"]
        assert (
            client.request(
                "DELETE", base, json={"expectedRevision": moved["revision"]}
            ).status_code
            == 409
        )
        assert (
            client.patch(
                base + "/subject",
                json={"subjectId": None, "expectedRevision": record["revision"]},
            ).status_code
            == 409
        )
        assert (
            client.patch(
                base + "/title",
                json={
                    "title": "不能恢复删除条目",
                    "expectedRevision": record["revision"],
                },
            ).status_code
            == 409
        )
        history = base + f"/{original['currentVersion']}"
        assert client.get(history + "/reader").content == pdf_bytes()
        assert (
            "return 0"
            in PdfReader(io.BytesIO(client.get(history + "/reader").content))
            .pages[0]
            .extract_text()
        )
        # 重新导入同一文件建立新条目，不能将原来删除的条目重新显示。
        replacement = upload(client).json()
        assert replacement["id"] != original["id"]
    reopened = Materials(tmp_path / "materials")
    record = reopened.get(original["id"])
    assert record["title"] == "C 语言课堂讲义" and record["deletedAt"] > 0
    assert reopened.reader_path(original["id"], original["currentVersion"])[1].is_file()


def test_processing_and_save_failure_do_not_overwrite_material_edits(
    tmp_path, monkeypatch
):
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        original = finished(client, upload(client).json()["id"])
        materials = app.state.materials
        renamed = materials.rename(original["id"], "新名称", original["revision"])
        deleted = materials.delete(original["id"], renamed["revision"])
        key = original["id"], original["currentVersion"]
        with materials.repository.transaction():
            latest = materials.repository.get(*key)
            state = materials.processing._read(key)
            state["asset"] = "ocr-" + ("a" * 32) + ".pdf"
            (materials.folder(latest) / state["asset"]).write_bytes(pdf_bytes())
            materials.processing._publish(latest, state)
        latest = materials.get(original["id"])
        assert (
            latest["title"] == "新名称" and latest["deletedAt"] == deleted["deletedAt"]
        )
        active = finished(client, upload(client).json()["id"])

        def fail_replace(*args):
            raise OSError("Synthetic disk failure")

        monkeypatch.setattr(materials.repository, "put", fail_replace)
        with pytest.raises(OSError):
            materials.rename(active["id"], "未能保存", active["revision"])
        with pytest.raises(OSError):
            materials.delete(active["id"], active["revision"])
        latest = materials.get(active["id"])
        assert latest["title"] == active["title"]
        assert latest.get("deletedAt") is None


def test_invalid_input_keeps_original_and_size_limit_is_actual_bytes(
    tmp_path, monkeypatch
):
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        assert upload(client, filename="file.exe").status_code == 422
        record = finished(client, upload(client, b"not a PDF").json()["id"])
        assert record["version"]["status"] == "failed"
        assert (
            app.state.materials.folder(record) / "original.pdf"
        ).read_bytes() == b"not a PDF"
        assert "原件已保留" in record["version"]["error"]
        monkeypatch.setattr("solvemate_local.materials.MAX_BYTES", 10)
        assert upload(client).status_code == 413
        assert not list((tmp_path / "materials").glob("upload-*"))
        assert (
            client.post(
                "/local-api/v1/materials?filename=x.pdf",
                content=b"a",
                headers={
                    "content-type": "application/octet-stream",
                    "origin": "https://other.example",
                },
            ).status_code
            == 403
        )


def test_converter_missing_retry_and_interrupted_processing(tmp_path, monkeypatch):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        archive.writestr("ppt/presentation.xml", "<presentation/>")
    attempts = []

    async def convert(source, output):
        attempts.append(source)
        if len(attempts) == 1:
            raise MaterialError(
                "未找到 LibreOffice，请安装后重试。", "converter_missing"
            )
        result = output / "original.pdf"
        result.write_bytes(pdf_bytes())
        return result

    monkeypatch.setattr("solvemate_local.materials.convert_pptx", convert)
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        record = finished(
            client, upload(client, stream.getvalue(), "lesson.pptx").json()["id"]
        )
        assert record["version"]["status"] == "failed"
        assert "LibreOffice" in record["version"]["error"]
        retry = client.post(f"/local-api/v1/materials/{record['id']}/retry", json={})
        assert retry.status_code == 202
        record = finished(client, record["id"])
        assert record["version"]["readerAssetId"] == "reader.pdf"
        assert record["version"]["pageCount"] == 1
        reference = ReadingReference(
            title="课件",
            content="int main()",
            selection=None,
            material={
                "materialId": record["id"],
                "contentVersion": record["currentVersion"],
                "pageNumber": 1,
            },
            quoteKind="selection",
        )
        app.state.materials.validate_reference(reference)
        page_reference = ReadingReference(
            title="课件 · 第 1 页",
            content="",
            pageNumbers=[1],
            selection=None,
            material={
                "materialId": record["id"],
                "contentVersion": record["currentVersion"],
                "pageNumber": 1,
            },
            quoteKind="page",
        )
        app.state.materials.prepare_reference(page_reference)
        assert page_reference._resource_path == str(
            app.state.materials.reader_path(record["id"], record["currentVersion"])[
                1
            ].resolve()
        )
        assert "_resource_path" not in page_reference.model_dump()
        request = TurnRequest(
            id="test-turn",
            conversationId="test-session",
            userMessageId="message",
            text="为什么返回 0？",
            teacher=Teacher(id="teacher", name="教师", prompt="准确回答。"),
            reference=reference,
        )
        app.state.materials.prepare_reference(reference)
        composed = AiService.compose(request, True)
        assert "【用户消息】\n为什么返回 0？" in composed
        assert "第 1 页" in composed and "int main()" in composed
        bad = reference.model_copy(
            update={"material": {**reference.material, "pageNumber": 2}}
        )
        with pytest.raises(MaterialError):
            app.state.materials.validate_reference(bad)
    library = Materials(tmp_path / "materials")
    with library.repository.transaction():
        record["version"].update(
            status="processing", pageCount=None, readerAssetId=None
        )
        library.save(record)
        state = library.processing.initial(record)
        state["phase"] = "running"
        library.processing._write(library.processing.key(record), state)
    recovered = Materials(tmp_path / "materials").get(record["id"])
    assert recovered["version"]["status"] == "failed"
    assert "中断" in recovered["version"]["error"]


@pytest.mark.parametrize(
    "platform,env,suffix",
    [
        ("darwin", {}, "/Applications/LibreOffice.app/Contents/MacOS/soffice"),
        (
            "win32",
            {"PROGRAMFILES": "C:/Program Files"},
            "C:/Program Files/LibreOffice/program/soffice.exe",
        ),
    ],
)
def test_converter_discovery_is_cross_platform(monkeypatch, platform, env, suffix):
    monkeypatch.setattr(Path, "is_file", lambda self: self.as_posix() == suffix)
    # 返回值使用运行测试的操作系统路径格式；比较规范化后的路径，
    # 避免在 Windows 上把路径分隔符误判为程序查找失败。
    assert Path(
        material_converter.find_libreoffice(platform, env, lambda _: None)
    ) == Path(suffix)
    assert (
        material_converter.find_libreoffice(platform, env, lambda _: "custom/soffice")
        == "custom/soffice"
    )
    with pytest.raises(MaterialError, match="指定"):
        material_converter.find_libreoffice(
            platform, {"SOLVEMATE_LIBREOFFICE": "missing"}, lambda _: None
        )


def test_missing_reader_can_be_restored_by_importing_same_original(tmp_path):
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        record = finished(client, upload(client).json()["id"])
        (app.state.materials.folder(record) / "original.pdf").unlink()
        assert upload(client).json()["id"] == record["id"]
        restored = finished(client, record["id"])
        assert restored["version"]["status"] == "ready"
        assert (
            app.state.materials.folder(restored) / "original.pdf"
        ).read_bytes() == pdf_bytes()
        broken = tmp_path / "materials" / "broken"
        broken.mkdir()
        (broken / "record.json").write_text("{}", encoding="utf-8")
        response = client.get("/local-api/v1/materials")
        assert (
            len([item for item in response.json() if item["source"] == "personal"]) == 1
        )
        # 不再读取散落的 record.json，唯一正式记录在 SQLite。
        assert response.headers["X-SolveMate-Material-Errors"] == "0"


def test_conversion_uses_own_profile_and_kills_only_its_process_group(
    tmp_path, monkeypatch
):
    import asyncio

    monkeypatch.setattr(material_converter, "find_libreoffice", lambda: "/safe/soffice")
    calls = []
    killed = []

    class Process:
        pid = 12345
        returncode = None

        async def wait(self):
            if killed:
                self.returncode = -9
                return -9
            await asyncio.sleep(1)

        async def communicate(self):
            await self.wait()
            return b"", b""

    async def start(*args, **kwargs):
        calls.append((args, kwargs))
        return Process()

    monkeypatch.setattr(asyncio, "create_subprocess_exec", start)
    monkeypatch.setattr(
        processes.os, "killpg", lambda pid, sig: killed.append(pid), raising=False
    )
    monkeypatch.setattr(material_converter.sys, "platform", "linux")
    with pytest.raises(MaterialError, match="超过"):
        asyncio.run(
            material_converter.convert_pptx(
                tmp_path / "unsafe name.pptx", tmp_path, timeout=0.001
            )
        )
    assert killed == [12345]
    assert calls[0][0][-1] == str(tmp_path / "unsafe name.pptx")
    assert any(value.startswith("-env:UserInstallation=file:") for value in calls[0][0])
    assert calls[0][1]["start_new_session"]


def test_windows_conversion_timeout_terminates_only_its_process_tree(
    tmp_path, monkeypatch
):
    import asyncio

    monkeypatch.setattr(
        material_converter,
        "find_libreoffice",
        lambda: "C:/Program Files/LibreOffice/program/soffice.com",
    )
    monkeypatch.setattr(material_converter.sys, "platform", "win32")
    calls = []

    class Process:
        pid = 54321
        returncode = None

        async def wait(self):
            if len(calls) > 1:
                self.returncode = -1
                return -1
            await asyncio.sleep(1)

        async def communicate(self):
            await self.wait()
            return b"", b""

    class Killer:
        async def wait(self):
            return 0

    async def start(*args, **kwargs):
        calls.append((args, kwargs))
        return Killer() if args[0] == "taskkill" else Process()

    monkeypatch.setattr(asyncio, "create_subprocess_exec", start)
    with pytest.raises(MaterialError, match="超过"):
        asyncio.run(
            material_converter.convert_pptx(
                tmp_path / "lesson.pptx", tmp_path, timeout=0.001
            )
        )
    assert calls[0][1]["creationflags"] == 0x00000200
    assert "start_new_session" not in calls[0][1]
    assert calls[1][0] == ("taskkill", "/PID", "54321", "/T", "/F")


def test_conversion_restores_dll_directory_when_launch_fails(tmp_path, monkeypatch):
    import asyncio

    calls = []

    class Kernel32:
        def SetDllDirectoryW(self, value):
            calls.append(value)

    class Ctypes:
        class windll:
            kernel32 = Kernel32()

    monkeypatch.setattr(material_converter, "ctypes", Ctypes())
    monkeypatch.setattr(
        material_converter.sys, "_MEIPASS", str(tmp_path / "bundle"), raising=False
    )
    monkeypatch.setattr(material_converter.sys, "platform", "win32")
    monkeypatch.setattr(
        material_converter, "find_libreoffice", lambda: "C:/soffice.com"
    )

    async def start(*args, **kwargs):
        raise OSError("spawn failed")

    monkeypatch.setattr(asyncio, "create_subprocess_exec", start)
    with pytest.raises(MaterialError, match="无法启动"):
        asyncio.run(material_converter.convert_pptx(tmp_path / "a.pptx", tmp_path))
    # 拉起失败也必须把打包目录恢复回去，否则后续进程会缺少 DLL 搜索路径。
    assert calls == [None, str(tmp_path / "bundle")]


def test_conversion_survives_unwritable_log_and_restores_dll_directory(
    tmp_path, monkeypatch
):
    import asyncio

    dll_calls = []
    bundle = str(tmp_path / "bundle")

    class Kernel32:
        def SetDllDirectoryW(self, value):
            dll_calls.append(value)

    class Ctypes:
        class windll:
            kernel32 = Kernel32()

    class Process:
        pid = 111
        returncode = None

        async def wait(self):
            return 0

        async def communicate(self):
            self.returncode = 0
            return b"", b"soffice noise"

    async def start(*args, **kwargs):
        # 模拟转换成功：soffice 在 outdir 生成同名 PDF。
        outdir = Path(args[args.index("--outdir") + 1])
        (outdir / "lesson.pdf").write_bytes(b"%PDF-1.7 fake")
        return Process()

    outdir = tmp_path / "out"
    outdir.mkdir()
    # 用普通文件占住日志目录名，让日志准备阶段必然失败。
    (tmp_path / "logs").write_text("occupied", encoding="utf-8")
    monkeypatch.setattr(material_converter, "ctypes", Ctypes())
    monkeypatch.setattr(material_converter.sys, "_MEIPASS", bundle, raising=False)
    monkeypatch.setattr(material_converter.sys, "platform", "win32")
    monkeypatch.setattr(material_converter, "find_libreoffice", lambda: "/safe/soffice")
    monkeypatch.setattr(asyncio, "create_subprocess_exec", start)
    result = asyncio.run(
        material_converter.convert_pptx(tmp_path / "lesson.pptx", outdir)
    )
    # 日志写不了只能丢日志，不能连带把已经转换好的结果也丢掉。
    assert result.is_file()
    # 日志准备失败也必须恢复 DLL 搜索路径。
    assert dll_calls == [None, bundle]


def test_stopping_during_conversion_launch_terminates_the_child(tmp_path, monkeypatch):
    import asyncio

    monkeypatch.setattr(material_converter, "find_libreoffice", lambda: "/safe/soffice")
    stopped = []

    class Process:
        pid = 12345
        returncode = None

        async def wait(self):
            assert stopped == [self.pid]
            self.returncode = -9
            return self.returncode

    async def verify():
        launching = asyncio.Event()
        allow_launch = asyncio.Event()

        async def start(*args, **kwargs):
            launching.set()
            await allow_launch.wait()
            return Process()

        monkeypatch.setattr(asyncio, "create_subprocess_exec", start)

        async def stop_child(process, sig):
            stopped.append(process.pid)

        # 转换器负责在启动过程中被取消时回收子进程，系统终止方式由 processes 测试覆盖。
        monkeypatch.setattr(material_converter, "stop_process_tree", stop_child)
        source = tmp_path / "lesson.pptx"
        source.write_bytes(b"original")
        task = asyncio.create_task(material_converter.convert_pptx(source, tmp_path))
        await launching.wait()
        task.cancel()
        allow_launch.set()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert stopped == [Process.pid]
        assert source.read_bytes() == b"original"

    asyncio.run(verify())


def test_failed_result_write_is_visible_and_does_not_lose_original(
    tmp_path, monkeypatch
):
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        service = app.state.materials
        original = service.save

        def save(record):
            if record["version"]["status"] == "ready":
                raise OSError("disk full")
            return original(record)

        monkeypatch.setattr(service, "save", save)
        record = finished(client, upload(client).json()["id"])
        assert record["version"]["status"] == "failed"
        assert "处理结果未能保存" in record["version"]["error"]
        assert (service.folder(record) / "original.pdf").read_bytes() == pdf_bytes()
        monkeypatch.setattr(service, "save", original)
        client.post(f"/local-api/v1/materials/{record['id']}/retry", json={})
        assert finished(client, record["id"])["version"]["status"] == "ready"


def test_same_file_can_belong_to_different_courses_without_moving_existing_record(
    tmp_path,
):
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:

        def put(course):
            return client.post(
                "/local-api/v1/materials",
                params={"filename": "course.pdf", "courseId": course},
                content=pdf_bytes(),
                headers={"content-type": "application/octet-stream"},
            ).json()

        c = put("c-language")
        math = put("calculus")
        assert c["id"] != math["id"]
        assert put("c-language")["id"] == c["id"]
        assert app.state.materials.get(c["id"])["subjectId"] == "c-language"
        assert app.state.materials.get(math["id"])["subjectId"] == "calculus"


def test_assignment_keeps_original_identity_and_checks_revision(tmp_path):
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        record = finished(client, upload(client).json()["id"])
        path = f"/local-api/v1/materials/{record['id']}/subject"
        response = client.patch(
            path,
            json={"subjectId": "c-language", "expectedRevision": record["revision"]},
        )
        assert response.status_code == 200
        changed = response.json()
        assert (
            changed["id"] == record["id"]
            and changed["currentVersion"] == record["currentVersion"]
        )
        assert (
            changed["subjectId"] == "c-language"
            and changed["revision"] == record["revision"] + 1
        )
        assert (
            client.patch(
                path,
                json={"subjectId": "calculus", "expectedRevision": record["revision"]},
            ).status_code
            == 409
        )
        assert (
            client.patch(
                path,
                json={
                    "subjectId": "../invalid",
                    "expectedRevision": changed["revision"],
                },
            ).status_code
            == 422
        )
        assert (
            client.patch(
                path, json={"subjectId": None, "expectedRevision": changed["revision"]}
            ).json()["subjectId"]
            is None
        )


def test_assignment_during_processing_is_preserved(tmp_path, monkeypatch):
    import asyncio

    entered, release = asyncio.Event(), asyncio.Event()

    async def convert(source, output):
        entered.set()
        await release.wait()
        result = output / "original.pdf"
        result.write_bytes(pdf_bytes())
        return result

    monkeypatch.setattr("solvemate_local.materials.convert_pptx", convert)
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        archive.writestr("ppt/presentation.xml", "<presentation/>")
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        record = upload(client, stream.getvalue(), "lesson.pptx").json()
        client.portal.call(entered.wait)
        response = client.patch(
            f"/local-api/v1/materials/{record['id']}/subject",
            json={"subjectId": "c-language", "expectedRevision": record["revision"]},
        )
        assert response.status_code == 200
        client.portal.call(release.set)
        result = finished(client, record["id"])
        assert (
            result["version"]["status"] == "ready"
            and result["subjectId"] == "c-language"
        )


def test_refresh_reports_missing_files_without_changing_material_or_history(tmp_path):
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        record = finished(client, upload(client).json()["id"])
        service = app.state.materials
        folder = service.folder(record)
        original = folder / record["version"]["originalAssetId"]
        raw = original.read_bytes()
        metadata = service.repository.get(record["id"])
        original.unlink()
        listed = next(
            item
            for item in client.get("/local-api/v1/materials").json()
            if item["id"] == record["id"]
        )
        assert listed["availability"]["originalAvailable"] is False
        assert listed["revision"] == record["revision"]
        assert "缺失" in listed["availability"]["error"]
        assert service.repository.get(record["id"]) == metadata
        original.write_bytes(raw)
        restored = next(
            item
            for item in client.get("/local-api/v1/materials").json()
            if item["id"] == record["id"]
        )
        assert restored["availability"]["originalAvailable"] is True
        assert restored["availability"]["readerAvailable"] is True
        assert restored["availability"]["error"] is None
        assert restored["id"] == record["id"]
        assert restored["currentVersion"] == record["currentVersion"]


def test_refresh_keeps_corrupt_metadata_for_repair_and_other_materials_available(
    tmp_path,
):
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        record = finished(client, upload(client).json()["id"])
        db = app.state.user.db
        raw = db.execute(
            "SELECT value FROM materials WHERE id=?", (record["id"],)
        ).fetchone()[0]
        with db:
            db.execute(
                "UPDATE materials SET value='broken' WHERE id=?", (record["id"],)
            )
        listing = client.get("/local-api/v1/materials")
        assert listing.status_code == 200
        assert listing.headers["X-SolveMate-Material-Errors"] == "1"
        assert (
            client.get(
                f"/local-api/v1/materials/{record['id']}/{record['currentVersion']}/reader"
            ).status_code
            == 422
        )
        assert (
            db.execute(
                "SELECT value FROM materials WHERE id=?", (record["id"],)
            ).fetchone()[0]
            == "broken"
        )
        with db:
            db.execute("UPDATE materials SET value=? WHERE id=?", (raw, record["id"]))
        assert any(
            item["id"] == record["id"]
            for item in client.get("/local-api/v1/materials").json()
        )


def test_retry_rebuilds_missing_reader_from_unchanged_original(tmp_path):
    app = create_app(tmp_path / "ai", materials_directory=tmp_path / "materials")
    with TestClient(app, headers=HEADERS) as client:
        record = finished(client, upload(client).json()["id"])
        service = app.state.materials
        record["version"]["readerAssetId"] = "reader.pdf"
        service.save(record)
        available = service.get(record["id"])["availability"]
        assert available["originalAvailable"] is True
        assert available["readerAvailable"] is False
        response = client.post(f"/local-api/v1/materials/{record['id']}/retry", json={})
        assert response.status_code == 202, response.text
        restored = finished(client, record["id"])
        assert restored["availability"]["readerAvailable"] is True
        assert restored["currentVersion"] == record["currentVersion"]
