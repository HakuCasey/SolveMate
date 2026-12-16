"""本机用户数据接口；所有写入沿用本机来源与客户端标识检查。"""

import asyncio
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse
from pydantic import Field
from starlette.concurrency import run_in_threadpool

from .discovery_entries import DiscoveryFields
from .discovery_favorites import FavoriteWrite
from .models import RequestModel, TurnRequest
from .user_data import UserDataError
from .window_access import HEADER, edit_conversation, record_keys

router = APIRouter(prefix="/local-api/v1/user")


class StateWrite(RequestModel):
    value: dict
    expectedRevision: int = Field(ge=0)
    expectedStoreId: str | None = None


class RecordEntry(RequestModel):
    position: int = Field(ge=0)
    value: object


class RecordChange(RequestModel):
    kind: str = Field(min_length=1, max_length=32)
    owner: str = Field(max_length=512)
    id: str = Field(min_length=1, max_length=1024)
    before: RecordEntry | None
    after: RecordEntry | None
    placement: Literal["first"] | None = None


class DraftSubmission(RequestModel):
    key: str = Field(min_length=1, max_length=1024)
    text: str = Field(max_length=10000)
    referenceIds: list[str] = Field(max_length=20)
    imageIds: list[str] = Field(default_factory=list, max_length=4)
    fileIds: list[str] = Field(default_factory=list, max_length=10)
    supersededWriteId: str | None = Field(default=None, max_length=100)


class RecordWrite(RequestModel):
    storeId: str
    changes: list[RecordChange] = Field(max_length=100000)
    draftWriteId: str | None = Field(default=None, max_length=100)
    consumeDraft: DraftSubmission | None = None
    turn: TurnRequest | None = None


class ServiceChoice(RequestModel):
    connectionId: str = Field(min_length=1, max_length=100)
    modelId: str | None = Field(default=None, max_length=1000)
    reasoningEffort: str | None = Field(default=None, max_length=100)


class ServiceChange(RequestModel):
    fromConnectionId: str = Field(min_length=1, max_length=100)
    fromSessionId: str = Field(min_length=1, max_length=1000)
    toConnectionId: str = Field(min_length=1, max_length=100)


class ServiceConfirmation(RequestModel):
    selection: ServiceChoice
    change: ServiceChange | None


class ServiceSelection(RequestModel):
    selection: ServiceChoice | None = None
    confirmation: ServiceConfirmation | None = None


class QueueChange(RequestModel):
    revision: int = Field(ge=1)
    action: Literal["take", "remove", "send", "steer"]
    expectedDraft: dict | None = None


class QueueOrder(RequestModel):
    expected: list[str] = Field(max_length=100)
    ordered: list[str] = Field(max_length=100)


class QueueSubmission(RequestModel):
    turn: TurnRequest
    consumeDraft: DraftSubmission | None = None


OrderIds = Annotated[
    list[Annotated[str, Field(min_length=1, max_length=512)]],
    Field(min_length=2, max_length=30000),
]


class ListOrderWrite(RequestModel):
    scope: str = Field(min_length=1, max_length=1024)
    ids: OrderIds
    expected: OrderIds | None
    storeId: str = Field(min_length=1, max_length=100)


class PackageRecord(RequestModel):
    manifest: dict
    archive: str = Field(max_length=14 * 1024 * 1024)
    installedAt: float | int = Field(ge=0)


class ContentWrite(PackageRecord):
    expectedVersion: str | None


class DirectoryChange(RequestModel):
    path: str = Field(min_length=1, max_length=32767)
    migrate: bool


class CleanupConfirmation(RequestModel):
    directory: str = Field(min_length=1, max_length=32767)
    storeId: str = Field(min_length=1, max_length=100)


@router.get("/directory")
async def directory(request: Request):
    return request.app.state.data_location.info()


@router.put("/directory")
async def select_directory(body: DirectoryChange, request: Request):
    return request.app.state.data_location.schedule(body.path, body.migrate)


@router.get("/directory/cleanup")
def describe_cleanup(request: Request):
    return request.app.state.cleanup_plan()


@router.delete("/directory/cleanup")
async def cleanup(body: CleanupConfirmation, request: Request):
    task = asyncio.create_task(
        request.app.state.clean_directory(body.directory, body.storeId)
    )
    try:
        await asyncio.shield(task)
    except asyncio.CancelledError:
        # 已确认的操作完成后才释放上下文，关闭标签页不会留下未重新打开的服务。
        await asyncio.gather(task, return_exceptions=True)
        raise
    return {"ok": True}


@router.get("/state")
def state(request: Request):
    if request.app.state.upgrade.required:
        raise UserDataError("用户数据需要更新。", "record_upgrade_required", 409)
    return request.app.state.user.state_snapshot()


@router.get("/state/upgrade")
async def upgrade_progress(request: Request):
    return request.app.state.upgrade.status()


@router.post("/state/upgrade")
async def upgrade_state(request: Request):
    app = request.app.state
    if not app.upgrade.required:
        try:
            return await run_in_threadpool(state, request)
        except UserDataError as exc:
            if exc.code != "record_upgrade_required":
                raise
            app.upgrade.required = True
    await app.upgrade.run(
        app.user, app.ai.store.directory / "state.sqlite3", app.activate_resources
    )
    return await run_in_threadpool(state, request)


@router.put("/state")
def save(body: StateWrite, request: Request):
    if (
        body.expectedStoreId is not None
        and body.expectedStoreId != request.app.state.user.store_id
    ):
        raise UserDataError(
            "本机数据目录已变化，请重新读取。", "revision_conflict", 409
        )
    return request.app.state.user.save(
        body.value, body.expectedRevision, window=request.headers.get(HEADER)
    )


@router.put("/records")
async def save_records(body: RecordWrite, request: Request):
    queue = request.app.state.conversation_queue
    user = request.app.state.user
    changes = [change.model_dump() for change in body.changes]
    consume = body.consumeDraft.model_dump() if body.consumeDraft else None
    keys = record_keys(changes, consume)
    if body.turn:
        keys.add(("conversations", body.turn.conversationId))
    with user.access.write(request.headers.get(HEADER), keys):
        saved = await run_in_threadpool(
            user.save_records,
            body.storeId,
            changes,
            draft_write_id=body.draftWriteId,
            consume_draft=consume,
            stage=(lambda: queue.stage(body.turn)) if body.turn else None,
        )
    if body.turn:
        failed = queue.advance(body.turn.conversationId)
        if failed:
            change, revision = failed
            # 同一条执行在保存后立即被拒绝，回执只交付数据库里的最终状态。
            for entry in saved["changes"]:
                if all(entry[k] == change[k] for k in ("kind", "owner", "id")):
                    entry["after"] = change["after"]
                    break
            else:
                saved["changes"].append(change)
            saved["revision"] = revision
    return saved


@router.get("/records/execution/{ident}/{turn_id}")
def execution_records(ident: str, turn_id: str, request: Request):
    return request.app.state.conversation_queue.executions.read(ident, turn_id)


@router.get("/records")
def record_updates(storeId: str, since: Annotated[int, Field(ge=0)], request: Request):
    return request.app.state.user.records_since(storeId, since)


@router.get("/send-queue/{ident}")
async def read_send_queue(ident: str, request: Request):
    queue = request.app.state.conversation_queue
    return queue.state(ident)


@router.post("/send-queue/{ident}")
async def enqueue_question(ident: str, body: QueueSubmission, request: Request):
    with edit_conversation(request, ident):
        queue = request.app.state.conversation_queue
        changes = queue.enqueue(
            ident,
            body.turn,
            body.consumeDraft.model_dump() if body.consumeDraft else None,
        )
        return {**queue.state(ident), "changes": changes}


@router.post("/send-queue/{ident}/service-plan")
async def service_selection(ident: str, body: ServiceSelection, request: Request):
    queue = request.app.state.conversation_queue
    selection = body.selection.model_dump(exclude_none=True) if body.selection else None
    if body.confirmation is not None:
        with edit_conversation(request, ident):
            return queue.confirm_service(
                ident, body.confirmation.model_dump(), selection
            )
    return queue.service_plan(ident, selection)


@router.put("/send-queue/{ident}/order")
async def reorder_send_queue(ident: str, body: QueueOrder, request: Request):
    with edit_conversation(request, ident):
        queue = request.app.state.conversation_queue
        queue.reorder(ident, body.expected, body.ordered)
        return queue.state(ident)


@router.post("/send-queue/{ident}/resume")
async def resume_send_queue(ident: str, request: Request):
    with edit_conversation(request, ident):
        queue = request.app.state.conversation_queue
        queue.resume(ident)
        return queue.state(ident)


@router.put("/send-queue/{ident}/{turn_id}")
async def change_queued_question(
    ident: str, turn_id: str, body: QueueChange, request: Request
):
    with edit_conversation(request, ident):
        queue = request.app.state.conversation_queue
        if body.action == "send":
            queue.send_selected(ident, turn_id, body.revision)
        elif body.action == "steer":
            changes = await queue.steer(ident, turn_id, body.revision)
            return {**queue.state(ident), "changes": changes}
        elif body.action == "take":
            changes = queue.take(ident, turn_id, body.revision, body.expectedDraft)
            return {**queue.state(ident), "changes": changes}
        else:
            queue.remove(ident, turn_id, body.revision)
        return queue.state(ident)


@router.get("/list-orders")
def list_orders(request: Request):
    return request.app.state.user.list_orders()


@router.put("/list-orders")
def save_list_order(body: ListOrderWrite, request: Request):
    return request.app.state.user.save_list_order(
        body.scope, body.ids, body.expected, body.storeId
    )


@router.get("/content")
def content(request: Request):
    return request.app.state.user.content()


@router.put("/content")
def install(body: ContentWrite, request: Request):
    request.app.state.user.install(body.model_dump(), body.expectedVersion)
    return {"status": "saved"}


@router.get("/content/{course}/{version}")
def archive(course: str, version: str, request: Request):
    store = request.app.state.user
    with store.lock:
        if not store.db.execute(
            "SELECT 1 FROM versions WHERE course=? AND version=?", (course, version)
        ).fetchone():
            raise UserDataError("没有找到这份课程内容。", "content_missing", 404)
        path = store.package_path(course, version)
        if not path.is_file():
            raise UserDataError(
                "课程文件缺失，请恢复文件或重新下载。", "content_missing", 404
            )
        return FileResponse(path, media_type="application/zip")


class DiscoveryWrite(RequestModel):
    storeId: str = Field(min_length=1)
    expectedRevision: int = Field(ge=0)
    value: DiscoveryFields | None


@router.get("/discovery-favorites")
def discovery_favorites(request: Request):
    return request.app.state.user.discovery_favorites.snapshot()


@router.put("/discovery-favorites")
def change_discovery_favorite(body: FavoriteWrite, request: Request):
    return request.app.state.user.discovery_favorites.change(body)


@router.get("/discovery")
def discovery_entries(request: Request):
    return request.app.state.user.discovery.snapshot()


@router.put("/discovery/{ident}")
def change_discovery_entry(ident: UUID, body: DiscoveryWrite, request: Request):
    return request.app.state.user.discovery.change(
        ident, body.value, body.expectedRevision, body.storeId
    )
