"""资料、固定版本和文件读取统一管理；上传与社区下载只负责取得文件。"""

import asyncio
import hashlib
import json
import logging
import os
import re
import shutil
import tempfile
import time
import uuid
import zipfile
from pathlib import Path

from pypdf import PdfReader
from pypdf import __version__ as pypdf_version
from pypdf.errors import PdfReadError

from .material_converter import MaterialError, convert_pptx

log = logging.getLogger(__name__)
MAX_BYTES = 100 * 1024 * 1024
REMOVAL_FOLDER = re.compile(r"\.removed-([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})")
MEDIA_TYPES = {
    ".pdf": "application/pdf",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
}


def read_pdf(path):
    reader = PdfReader(path)
    if reader.is_encrypted:
        raise MaterialError(
            "此 PDF 已加密，请先解除密码保护后重新导入。", "pdf_encrypted"
        )
    count = len(reader.pages)
    if not count or count > 10000:
        raise MaterialError("PDF 页数为空或超过 10000 页，请拆分后重新导入。")
    return count


class Materials:
    def __init__(self, directory, subject_check=None, user=None, diagnostics=None):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        from .material_migration import migrate_materials
        from .user_data import UserData

        self.user = user or UserData(self.directory.parent)
        self.repository = migrate_materials(self.user, self.directory)
        from .image_ocr import MaterialProcessing
        from .pdf_annotations import PdfAnnotations

        self.annotations = PdfAnnotations(self)
        self.lock = self.repository.lock
        self.subject_check = subject_check
        self.diagnostics = diagnostics
        self.processing = MaterialProcessing(self, diagnostics)
        self.recover_removals()
        for record in self.list():
            if (
                record["version"]["status"] == "processing"
                and "processing" not in record["availability"]
            ):
                record["version"].update(
                    status="failed", error="上次处理已中断，可以重试。"
                )
                self.save(record)

    def save(self, record):
        self.repository.save(record)

    def list(self):
        records = self.repository.list()
        self.read_errors = self.repository.read_errors
        return [self.with_availability(record) for record in records]

    def get(self, ident, version=None):
        return self.with_availability(self.repository.get(ident, version))

    def with_availability(self, record):
        if record.get("deletedAt") is not None and self.repository.copies_removed(
            record["id"]
        ):
            record["availability"] = {
                "copiesRemoved": True,
                "originalAvailable": False,
                "readerAvailable": False,
                "error": "资料副本已删除。",
            }
            return record
        folder = self.folder(record)
        status = self.processing.status_for(record)
        info = record["version"]
        original = (folder / info["originalAssetId"]).is_file()
        reader = info["readerAssetId"]
        available = bool(reader and (folder / reader).is_file())
        missing = None
        if info["status"] == "ready":
            if not available:
                missing = "阅读文件缺失，请恢复文件后刷新。"
            if not original:
                missing = "原文件缺失，请恢复文件后刷新。"
        record["availability"] = {
            "originalAvailable": original,
            "readerAvailable": available,
            "error": missing,
        }
        if status:
            record["availability"]["processing"] = status
        return record

    def folder(self, record):
        relative = Path(record["version"]["storagePath"].replace("\\", "/"))
        root = self.directory if relative.parts[0] == "uploads" else self.user.root
        path = (
            root / Path(*relative.parts[1:])
            if relative.parts[0] == "uploads"
            else root / relative
        ).resolve()
        if not path.is_relative_to(root.resolve()):
            raise MaterialError("资料文件路径无效。")
        # 文件名也必须位于该版本目录内，不能借导入记录读取目录外文件。
        for field in ("originalAssetId", "readerAssetId"):
            asset = record["version"].get(field)
            if asset and not (path / asset).resolve().is_relative_to(path):
                raise MaterialError("资料文件路径无效。")
        return path

    async def import_file(self, request, filename, course_id=None):
        # 文件名仅作显示，磁盘路径只使用生成的编号与经校验的扩展名。
        filename = filename.replace("\\", "/").split("/")[-1].strip()
        suffix = Path(filename).suffix.lower()
        if suffix not in MEDIA_TYPES:
            raise MaterialError(
                "当前支持 PDF 和 PPTX 文件，请选择对应格式。", "format_unsupported"
            )
        if not filename or len(filename) > 240 or any(ord(c) < 32 for c in filename):
            raise MaterialError("文件名为空、过长或包含控制字符，请修改后重试。")
        if course_id and not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", course_id):
            raise MaterialError("课程编号无效，请重新选择课程。")
        descriptor, temporary = tempfile.mkstemp(prefix="upload-", dir=self.directory)
        digest = hashlib.sha256()
        size = 0
        try:
            with os.fdopen(descriptor, "wb") as stream:
                async for block in request.stream():
                    size += len(block)
                    if size > MAX_BYTES:
                        raise MaterialError(
                            "文件超过 100 MiB，请拆分或压缩后重新导入。",
                            "file_too_large",
                            413,
                        )
                    digest.update(block)
                    stream.write(block)
            if not size:
                raise MaterialError("文件为空，请重新选择。")
            return self.store_upload(
                temporary, filename, size, digest.hexdigest(), course_id
            )
        except OSError as error:
            raise MaterialError(
                "本机未能保存资料，请检查磁盘空间和目录权限后重试。",
                "material_save_failed",
                507,
            ) from error
        finally:
            Path(temporary).unlink(missing_ok=True)

    def store_upload(
        self,
        temporary,
        filename,
        size,
        version,
        course_id,
        image_sources=None,
    ):
        """原件写入后提交资料与解析任务。"""
        if self.subject_check:
            # 上传期间其他浏览器可能删除学科，正式建立资料记录前重新检查。
            self.subject_check(course_id)
        suffix = Path(filename).suffix.lower()
        with self.repository.transaction():
            for existing in self.repository.list():
                if (
                    existing.get("deletedAt") is None
                    and existing["currentVersion"] == version
                    and existing["subjectId"] == (course_id or None)
                    and bool(image_sources)
                    == (existing["version"]["processor"] == "images")
                ):
                    existing_folder = self.folder(existing)
                    existing_folder.mkdir(parents=True, exist_ok=True)
                    original_path = (
                        existing_folder / existing["version"]["originalAssetId"]
                    )
                    if not original_path.is_file():
                        os.replace(temporary, original_path)
                    if image_sources and not (existing_folder / "images").exists():
                        os.replace(image_sources, existing_folder / "images")
                    return self.with_availability(existing), True
            ident = str(uuid.uuid4())
            folder = self.directory / ident / version
            folder.mkdir(parents=True)
            try:
                original = folder / (
                    "images.json" if image_sources else "original" + suffix
                )
                os.replace(temporary, original)
                if image_sources:
                    os.replace(image_sources, folder / "images")
                now = int(time.time() * 1000)
                record = {
                    "id": ident,
                    "title": Path(filename).stem,
                    "subjectId": course_id or None,
                    "kind": "textbooks",
                    "source": "personal",
                    "currentVersion": version,
                    "revision": 0,
                    "createdAt": now,
                    "updatedAt": now,
                    "version": {
                        "contentVersion": version,
                        "storagePath": (Path("uploads") / ident / version).as_posix(),
                        "mediaType": MEDIA_TYPES[suffix],
                        "originalAssetId": original.name,
                        "readerAssetId": None,
                        "filename": filename,
                        "sizeBytes": size,
                        "sha256": version,
                        "pageCount": None,
                        "status": "processing",
                        "error": None,
                        "processor": "images"
                        if image_sources
                        else ("libreoffice+pypdf" if suffix == ".pptx" else "pypdf"),
                        "processorVersion": pypdf_version
                        if suffix == ".pdf" and not image_sources
                        else None,
                    },
                }
                self.save(record)
                self.processing.control(ident, version, "initialize")
            except BaseException:
                shutil.rmtree(folder, ignore_errors=True)
                raise
        return self.get(ident, version), False

    def assign_course(self, ident, subject_id, revision):
        return self.repository.edit(ident, revision, subjectId=subject_id)

    def rename(self, ident, title, revision):
        return self.repository.edit(ident, revision, title=title)

    def delete(self, ident, revision, delete_copies=False):
        if not delete_copies:
            self.repository.edit(ident, revision, deletedAt=int(time.time() * 1000))
            return self.get(ident)
        staging = self.directory / f".removed-{ident}"
        if (
            not REMOVAL_FOLDER.fullmatch(staging.name)
            or staging.parent != self.directory
        ):
            raise MaterialError(
                "这份资料的文件由内容包管理。", "material_copies_shared"
            )
        source = self.directory / ident
        moved = False
        try:
            with self.repository.transaction():
                record = self.repository.get(ident)
                if record["source"] != "personal":
                    raise MaterialError(
                        "这份资料的文件由内容包管理。", "material_copies_shared"
                    )
                # 校验修订号，并确认同一资料的所有版本均无正在写入的任务。
                self.repository.edit(ident, revision, deletedAt=int(time.time() * 1000))
                for version in self.repository.versions(ident):
                    item = self.repository.get(ident, version)
                    folder = self.folder(item)
                    if folder.parent != source.resolve() or source.is_symlink():
                        raise MaterialError("资料文件路径无效。")
                    task = self.processing.status_for(item)
                    if task and task["phase"] in {"running", "stopping"}:
                        raise MaterialError(
                            "请在解析结束或停止后删除文件副本。",
                            "material_processing",
                            409,
                        )
                if staging.exists() or staging.is_symlink():
                    raise MaterialError("上次删除尚未结束，请重新打开应用后重试。")
                if source.exists():
                    source.rename(staging)
                    moved = True
                self.repository.mark_copies_removed(ident)
        except BaseException as error:
            if moved:
                staging.rename(source)
            if isinstance(error, OSError):
                raise MaterialError(
                    "未能删除资料副本，请检查文件是否正在使用后重试。",
                    "material_delete_failed",
                    409,
                ) from error
            raise
        if moved:
            self.clean_removed_files(ident, staging)
        return self.get(ident)

    def clean_removed_files(self, ident, staging):
        try:
            shutil.rmtree(staging)
        except OSError:
            log.warning("Cannot clean removed material files: material=%s", ident)
            if self.diagnostics:
                self.diagnostics.record(
                    "material_delete", "material_cleanup_failed", materialId=ident
                )

    def recover_removals(self):
        with self.repository.transaction():
            for staging in self.directory.glob(".removed-*"):
                match = REMOVAL_FOLDER.fullmatch(staging.name)
                if not match or not staging.is_dir() or staging.is_symlink():
                    continue
                ident = match[1]
                source = self.directory / ident
                if self.repository.copies_removed(ident):
                    self.clean_removed_files(ident, staging)
                elif not source.exists() and not source.is_symlink():
                    try:
                        record = self.repository.get(ident)
                    except MaterialError:
                        continue
                    if (
                        record["source"] == "personal"
                        and self.folder(record).parent == source.resolve()
                    ):
                        staging.rename(source)

    def activate(self, ident, version, revision):
        with self.repository.transaction():
            record = self.repository.get(ident, version)
            if not (self.folder(record) / record["version"]["readerAssetId"]).is_file():
                raise MaterialError("资料文件缺失，请重新下载或恢复文件。")
            return self.repository.activate(ident, version, revision)

    async def prepare(self, record, base):
        info = record["version"]
        original = self.folder(record) / info["originalAssetId"]
        if not original.is_file():
            raise MaterialError("找不到已保存的原件，请恢复文件。", "original_missing")
        if info["pageCount"] and base.is_file():
            return info["pageCount"]

        def original_matches():
            with original.open("rb") as stream:
                return (
                    hashlib.file_digest(stream, "sha256").hexdigest() == info["sha256"]
                )

        if not await asyncio.to_thread(original_matches):
            raise MaterialError(
                "原文件与保存的版本不一致，请重新导入。", "original_changed", 409
            )
        with tempfile.TemporaryDirectory(prefix="processing-", dir=base.parent) as tmp:
            temporary = Path(tmp)
            try:
                if info["originalAssetId"] == "images.json":
                    from .image_import import assemble_images

                    candidate = await assemble_images(original, temporary)
                elif original.suffix == ".pptx":
                    with zipfile.ZipFile(original) as archive:
                        if "ppt/presentation.xml" not in archive.namelist():
                            raise MaterialError(
                                "文件不是有效的 PPTX 课件，请检查后重新导入。"
                            )
                        if (
                            len(archive.infolist()) > 20000
                            or sum(i.file_size for i in archive.infolist()) > 1024**3
                        ):
                            raise MaterialError(
                                "课件解压后的内容过大，请拆分后重新导入。"
                            )
                    candidate = await convert_pptx(original, temporary)
                else:
                    candidate = original
                count = await asyncio.to_thread(read_pdf, candidate)
            except (ValueError, zipfile.BadZipFile, PdfReadError) as error:
                raise MaterialError(
                    "无法读取此文件，原件已保留。请检查文件是否损坏。",
                    "material_unreadable",
                ) from error
            if candidate != base:
                os.replace(candidate, base)
            return count

    def retry(self, ident):
        record = self.get(ident)
        status = record["availability"].get("processing")
        if not status and record["availability"]["readerAvailable"]:
            return record
        self.processing.control(ident, record["currentVersion"], "retry")
        return self.get(ident)

    def reader_path(self, ident, version):
        record = self.get(ident, version)
        if record["availability"].get("copiesRemoved"):
            raise MaterialError("资料副本已删除。", "material_copies_removed", 410)
        if record["version"]["status"] == "processing":
            raise MaterialError(
                "资料正在解析，请在资料列表查看进度。", "ocr_pending", 409
            )
        name = record["version"]["readerAssetId"]
        if record["version"]["status"] != "ready" or not name:
            raise MaterialError(
                record["version"]["error"] or "资料仍在处理中，请稍后重试。"
            )
        path = self.folder(record) / name
        if not path.is_file():
            raise MaterialError(
                "阅读文件已丢失，原件和记录仍保留，请重新导入或恢复文件。",
                "reader_missing",
                404,
            )
        return record, path

    def page(self, ident, version, page_number):
        with self.repository.transaction():
            record, path = self.reader_path(ident, version)
            if record["kind"] != "textbooks":
                raise MaterialError("该资料不使用页码定位。")
            if page_number < 1 or page_number > record["version"]["pageCount"]:
                raise MaterialError("页码超出资料范围。", "page_out_of_range")
            stream = path.open("rb")
            revision = path.name if path.name.startswith("ocr-") else None
        try:
            return self._page_text(record, path, stream, revision, page_number)
        finally:
            if stream:
                stream.close()

    def _page_text(self, record, path, stream, revision, page_number):
        ident = record["id"]
        version = record["version"]["contentVersion"]
        cache = self.folder(record) / "text" / f"{page_number}.json"
        if cache.is_file():
            try:
                saved = json.loads(cache.read_text(encoding="utf-8"))
                if (
                    saved.get("materialId") == ident
                    and saved.get("contentVersion") == version
                    and saved.get("pageNumber") == page_number
                    and saved.get("readerRevision") == revision
                    and isinstance(saved.get("text"), str)
                ):
                    return {
                        key: saved[key]
                        for key in (
                            "materialId",
                            "contentVersion",
                            "pageNumber",
                            "text",
                        )
                    }
            except (OSError, ValueError, AttributeError):
                pass
            log.warning("Rebuilding invalid page cache for material %s", ident)
        try:
            reader = PdfReader(stream or path)
            text = reader.pages[page_number - 1].extract_text(extraction_mode="layout")
            text = "\n".join(line.rstrip() for line in text.splitlines()).strip()
        except Exception as error:
            raise MaterialError(
                "无法提取本页文字，仍可查看原页，请尝试其他页面。",
                "text_extraction_failed",
            ) from error
        result = {
            "materialId": ident,
            "contentVersion": version,
            "pageNumber": page_number,
            "text": text,
        }
        try:
            cache.parent.mkdir(exist_ok=True)
            with self.lock:
                temporary = cache.with_suffix(".tmp")
                temporary.write_text(
                    json.dumps(
                        {**result, "readerRevision": revision}, ensure_ascii=False
                    ),
                    encoding="utf-8",
                )
                os.replace(temporary, cache)
        except OSError:
            log.warning("Failed to cache extracted page for material %s", ident)
        return result

    def validate_reference(self, reference):
        location = reference.material
        if location:
            record = self.get(location["materialId"], location["contentVersion"])
            if record["version"]["status"] != "ready":
                raise MaterialError("资料尚未处理完成，请稍后引用。")
            if location["pageNumber"] > record["version"]["pageCount"]:
                raise MaterialError("引用页码超出资料范围，请重新选择。")
            if reference.pageNumbers and (
                record["kind"] != "textbooks"
                or reference.quoteKind != "page"
                or any(
                    page > record["version"]["pageCount"]
                    for page in reference.pageNumbers
                )
            ):
                raise MaterialError("参考页码超出资料范围，请重新选择。")
            if not reference.content.strip() and not reference.pageNumbers:
                raise MaterialError("引用中没有可供 AI 读取的文字，请重新选择内容。")

    def prepare_reference(self, reference):
        """验证引用，并只在本轮执行对象上绑定受管理的文件路径。"""
        try:
            self.validate_reference(reference)
            if reference.pageNumbers:
                _, path = self.reader_path(
                    reference.material["materialId"],
                    reference.material["contentVersion"],
                )
                reference.bind_resource(path.resolve())
        except MaterialError as error:
            raise MaterialError(
                f"「{reference.title}」：{error}", error.code, error.status
            ) from error

    async def close(self):
        await self.processing.close()
