"""资料准备、逐页文字识别和正式阅读文件的发布。"""

import asyncio
import json
import logging
import os
import re
import tempfile
import uuid
from pathlib import Path

from filelock import FileLock, Timeout

from .image_process import run_image_process
from .material_converter import MaterialError

log = logging.getLogger(__name__)
ACTIVE = {"running", "stopping"}
READER_NAME = re.compile(r"ocr-[a-f0-9]{32}\.pdf")


class MaterialProcessing:
    def __init__(self, materials, diagnostics):
        self.materials = materials
        self.repository = materials.repository
        self.db = self.repository.db
        self.diagnostics = diagnostics
        self.tasks = {}
        self.slot = asyncio.Semaphore(1)
        with self.repository.transaction():
            self.db.execute("""
                CREATE TABLE IF NOT EXISTS material_ocr (
                    material TEXT NOT NULL, version TEXT NOT NULL, value TEXT NOT NULL,
                    PRIMARY KEY(material, version)
                )
            """)

    @staticmethod
    def key(record):
        return record["id"], record["version"]["contentVersion"]

    @staticmethod
    def base_name(record):
        info = record["version"]
        if info["originalAssetId"] == "images.json":
            return "original.pdf"
        return (
            "reader.pdf"
            if info["originalAssetId"].endswith(".pptx")
            else info["originalAssetId"]
        )

    @staticmethod
    def input_stage(record):
        info = record["version"]
        if info["processor"] == "images":
            return "images"
        return "slides" if info["mediaType"].endswith(".presentation") else "pdf"

    @classmethod
    def initial(cls, record):
        return {
            "stage": cls.input_stage(record),
            "phase": "stopped",
            "pages": None,
            "completed": [],
            "failures": {},
            "asset": None,
            "page": None,
            "redo": None,
            "error": None,
        }

    def _read(self, key):
        row = self.db.execute(
            "SELECT value FROM material_ocr WHERE material=? AND version=?", key
        ).fetchone()
        return json.loads(row[0]) if row else None

    def _write(self, key, state):
        self.db.execute(
            "INSERT OR REPLACE INTO material_ocr VALUES (?,?,?)",
            (*key, json.dumps(state, ensure_ascii=False)),
        )

    @staticmethod
    def _finish_redo(state, outcome, error=None):
        page = state.get("redo")
        if page is None:
            return False
        batch = state.pop("beforeRedo", None) or {}
        state.update(
            phase=batch.get("phase", "finished"),
            error=batch.get("error"),
            page=None,
            redo=None,
            redoResult={"page": page, "outcome": outcome, "error": error},
        )
        return True

    def _record(self, key, code, page=None, **fields):
        log.warning(
            "Material processing failed: material=%s page=%s code=%s detail=%s",
            key[0],
            page,
            code,
            fields.get("detail"),
        )
        if self.diagnostics:
            self.diagnostics.record(
                "image_ocr",
                code,
                materialId=key[0],
                contentVersion=key[1],
                page=page,
                **{name: value for name, value in fields.items() if value is not None},
            )

    @staticmethod
    def _worker_detail(errors, limit=2000):
        """把子进程 stderr 收成一段可读文本，便于用户反馈与排查。"""
        if not errors:
            return None
        text = (
            errors.decode("utf-8", "replace")
            if isinstance(errors, (bytes, bytearray))
            else str(errors)
        ).strip()
        if not text:
            return None
        return text[-limit:]

    def _publish(self, record, state):
        # 文件先落盘，随后在同一事务内发布文件名和解析结果。
        folder = self.materials.folder(record)
        asset = state["asset"]
        name = (
            asset
            if asset and READER_NAME.fullmatch(asset) and (folder / asset).is_file()
            else self.base_name(record)
        )
        version = record["version"]
        if version["pageCount"] and (folder / name).is_file():
            if version["readerAssetId"] != name or version["status"] != "ready":
                version.update(readerAssetId=name, status="ready", error=None)
                self.materials.save(record)
        else:
            version.update(status="failed", error=state["error"])
            self.repository.save(record)

    def status_for(self, record):
        key = self.key(record)
        with self.repository.transaction():
            state = self._read(key)
            if state is None:
                return None
            folder = self.materials.folder(record)
            legacy = "stage" not in state
            if legacy:
                state.update(
                    stage="ocr",
                    pages=list(range(1, (record["version"]["pageCount"] or 0) + 1)),
                )
            interrupted = False
            if state["phase"] in ACTIVE and folder.is_dir():
                try:
                    with FileLock(folder / ".ocr.lock", timeout=0):
                        if not self._finish_redo(state, "stopped"):
                            state.update(
                                phase="stopped",
                                page=None,
                                error="上次解析已中断，可以继续解析。",
                            )
                        self._record(key, "ocr_interrupted")
                        interrupted = True
                except Timeout:
                    pass
            if (
                state["phase"] not in ACTIVE
                and state["asset"]
                and not (folder / state["asset"]).is_file()
            ):
                state.update(
                    asset=None,
                    completed=[],
                    failures={},
                    phase="stopped",
                    error="识别副本缺失，可以重新解析。",
                )
                self._record(key, "ocr_reader_missing")
                interrupted = True
            if (legacy or interrupted) and state["phase"] not in ACTIVE:
                self._publish(record, state)
                self._write(key, state)
            return self._status(record, state, folder)

    @staticmethod
    def _status(record, state, folder):
        name = record["version"]["readerAssetId"]
        ready = record["version"]["status"] == "ready" and bool(
            name and (folder / name).is_file()
        )
        return {
            "stage": state["stage"],
            "phase": state["phase"],
            "total": len(state["pages"] or []),
            "completed": state["completed"],
            "failures": state["failures"],
            "currentPage": state["page"],
            "readerRevision": name if ready else None,
            "ready": ready,
            "redoPage": state.get("redo"),
            **({"redoResult": state["redoResult"]} if "redoResult" in state else {}),
            "error": state["error"],
        }

    def status(self, ident, version):
        if self.repository.copies_removed(ident):
            return None
        return self.status_for(self.repository.get(ident, version))

    def control(self, ident, version, action, page=None):
        if action != "initialize":
            self.status(ident, version)
        key = (ident, version)
        with self.repository.transaction():
            record = self.repository.get(*key)
            if self.repository.copies_removed(ident):
                raise MaterialError("资料副本已删除。", "material_copies_removed", 410)
            info = record["version"]
            if record["source"] != "personal" or record["kind"] != "textbooks":
                raise MaterialError("该资料不支持识别文字。", "ocr_unsupported")
            if page is not None and not 1 <= page <= (info["pageCount"] or 0):
                raise MaterialError("页码超出资料范围。", "page_out_of_range")
            if action == "redo" and page is None:
                raise MaterialError("请选择需要识别的页码。", "ocr_page_required")
            folder = self.materials.folder(record)
            previous = self._read(key)
            state = previous or self.initial(record)
            if action == "stop":
                if previous and state["phase"] == "running":
                    state["phase"] = "stopping"
                    self._write(key, state)
                    if key in self.tasks:
                        self.tasks[key].cancel()
                return self._status(record, state, folder)
            if previous and action == "initialize":
                return self._status(record, state, folder)
            if state["phase"] in ACTIVE:
                if action == "redo":
                    raise MaterialError("请等当前解析结束后再识别。", "ocr_busy", 409)
                if action == "retry" and page is not None:
                    state["failures"].pop(str(page), None)
                    self._write(key, state)
                return self._status(record, state, folder)
            if action == "redo":
                if not self._status(record, state, folder)["ready"]:
                    raise MaterialError("请先完成资料解析。", "ocr_pending", 409)
                if not previous:
                    state.update(stage="ocr", pages=[])
                state["beforeRedo"] = {
                    "phase": state["phase"] if previous else "finished",
                    "error": state["error"],
                }
                state["redo"] = page
            elif action in {"resume", "retry"}:
                if (
                    not (folder / self.base_name(record)).is_file()
                    or not info["pageCount"]
                ):
                    state = self.initial(record)
                if page is None:
                    state["failures"] = {}
                else:
                    state["failures"].pop(str(page), None)
            lock = FileLock(folder / ".ocr.lock")
            try:
                lock.acquire(timeout=0)
            except Timeout:
                if action == "redo":
                    raise MaterialError(
                        "资料正在解析，请稍后重试。", "ocr_busy", 409
                    ) from None
                return self._status(record, previous or state, folder)
            try:
                state.pop("redoResult", None)
                state.update(phase="running", page=None, error=None)
                if info["status"] != "ready":
                    info.update(status="processing", error=None)
                    self.materials.save(record)
                self._write(key, state)
            except BaseException:
                lock.release()
                raise
            task = asyncio.create_task(self._work(key))
            self.tasks[key] = task
            task.add_done_callback(lambda result: self._complete(key, result, lock))
            return self._status(record, state, folder)

    def _complete(self, key, task, lock):
        try:
            if task.cancelled() or task.exception():
                if not task.cancelled():
                    self._record(key, "ocr_state_save_failed")
                with self.repository.transaction():
                    state = self._read(key)
                    if state and state["phase"] in ACTIVE:
                        redo_finished = self._finish_redo(
                            state,
                            "stopped" if task.cancelled() else "failed",
                            None
                            if task.cancelled()
                            else "识别结果未能保存，请检查磁盘空间后重试。",
                        )
                        if not redo_finished:
                            record = self.repository.get(*key)
                            state.update(phase="stopped", page=None)
                            if task.cancelled():
                                self._publish(record, state)
                            else:
                                state["error"] = (
                                    "处理结果未能保存，原件已保留。请检查磁盘空间后重试。"
                                )
                                if record["version"]["status"] != "ready":
                                    record["version"].update(
                                        status="failed", error=state["error"]
                                    )
                                    self.materials.save(record)
                        self._write(key, state)
        finally:
            self.tasks.pop(key, None)
            lock.release()

    async def _work(self, key):
        job = asyncio.create_task(self._execute(key))
        try:
            while not job.done():
                await asyncio.wait({job}, timeout=0.25)
                with self.repository.lock:
                    if self._read(key)["phase"] == "stopping":
                        raise asyncio.CancelledError
            await job
        finally:
            if not job.done():
                job.cancel()
            await asyncio.gather(job, return_exceptions=True)

    async def _execute(self, key):
        async with self.slot:
            record = self.repository.get(*key)
            folder = self.materials.folder(record)
            base = folder / self.base_name(record)
            try:
                await self._prepare(key, record, base)
                while await self._next_page(key, folder, base):
                    pass
            except (MaterialError, OSError, TimeoutError) as error:
                self._record(
                    key,
                    getattr(error, "code", "ocr_write_failed"),
                    detail=getattr(error, "detail", None),
                )
                with self.repository.transaction():
                    state = self._read(key)
                    message = (
                        str(error)
                        if isinstance(error, MaterialError)
                        else "未能完成解析，可以重试。"
                    )
                    if not self._finish_redo(state, "failed", message):
                        state.update(phase="finished", page=None, error=message)
                        self._publish(self.repository.get(*key), state)
                    self._write(key, state)

    async def _prepare(self, key, record, base):
        state = self._read(key)
        if state["stage"] == "ocr":
            return
        count = await self.materials.prepare(record, base)
        with self.repository.transaction():
            latest = self.repository.get(*key)
            latest["version"]["pageCount"] = count
            self.repository.save(latest)
        if record["version"]["processor"] == "images":
            pages = list(range(1, count + 1))
        else:
            code, output, errors = await run_image_process(
                "inspect", base, 0, base.parent, 90
            )
            if code:
                raise MaterialError(
                    "无法检查 PDF 的图表，请重试解析。",
                    "ocr_inspection_failed",
                    detail=self._worker_detail(errors),
                )
            pages = json.loads(output)
        with self.repository.transaction():
            state = self._read(key)
            state.update(stage="ocr", pages=pages)
            self._write(key, state)

    async def _next_page(self, key, folder, base):
        with self.repository.transaction():
            record = self.repository.get(*key)
            state = self._read(key)
            redo = state.get("redo")
            pending = [
                page
                for page in state["pages"]
                if page not in state["completed"] and str(page) not in state["failures"]
            ]
            if not redo and not pending:
                state.update(phase="finished", page=None)
                self._publish(record, state)
                self._write(key, state)
                return False
            page = redo or pending[0]
            state["page"] = page
            self._write(key, state)
            previous = state["asset"]
            published = record["version"]["readerAssetId"]
        source = (folder / previous) if previous else base
        with tempfile.TemporaryDirectory(prefix="ocr-work-", dir=folder) as tmp:
            stage = Path(tmp)
            code = None
            errors = b""
            try:
                if base.name == "original.pdf":
                    result, _, errors = await run_image_process(
                        "redo" if redo else "ocr", source, page, stage, 45
                    )
                else:
                    result, _, errors = await run_image_process(
                        "redo" if redo else "ocr", source, page, stage, 45, base=base
                    )
                if result:
                    code = "ocr_page_failed"
            except TimeoutError:
                code = "ocr_page_timeout"
            except OSError:
                code = "ocr_worker_start_failed"
            if code:
                self._record(key, code, page, detail=self._worker_detail(errors))
            with self.repository.transaction():
                state = self._read(key)
                reason = "识别超时" if code == "ocr_page_timeout" else "识别失败"
                if code:
                    if not redo:
                        state["failures"][str(page)] = reason
                else:
                    pdf = stage / "ocr.pdf"
                    if pdf.is_file():
                        name = f"ocr-{uuid.uuid4().hex}.pdf"
                        os.replace(pdf, folder / name)
                        state["asset"] = name
                    if page not in state["completed"] and page in state["pages"]:
                        state["completed"].append(page)
                    state["failures"].pop(str(page), None)
                if redo:
                    self._finish_redo(
                        state,
                        "failed" if code else "finished",
                        f"第 {page} 页文字{reason}。" if code else None,
                    )
                    if not code:
                        self._publish(self.repository.get(*key), state)
                self._write(key, state)
        # 保留正式发布过的文件，已经交给当前 AI 会话的文件路径仍可读取。
        if previous and previous != published and previous != state["asset"]:
            try:
                (folder / previous).unlink(missing_ok=True)
            except OSError:
                log.warning("Cannot remove unfinished OCR reader file.")
        return not redo

    async def close(self):
        tasks = list(self.tasks.values())
        for task in tasks:
            if not task.cancelling():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
