"""本机路径接口共用来源校验与诊断机制。"""

import json
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import Field
from starlette.concurrency import run_in_threadpool

from .models import RequestModel
from .native_paths import choose_directory, open_target, resolve_file_target
from .user_data import UserDataError

router = APIRouter(prefix="/local-api/v1/user")


class OutputChange(RequestModel):
    path: str | None = Field(default=None, max_length=32767)
    expected: str | None = Field(default=None, max_length=32767)


class MessageTarget(RequestModel):
    target: str = Field(min_length=1, max_length=32767)
    conversationId: str | None = Field(default=None, max_length=512)
    messageId: str | None = Field(default=None, max_length=512)


class OpenTarget(MessageTarget):
    action: Literal["reveal", "open"] = "reveal"


@router.get("/paths")
async def paths(request: Request):
    return await run_in_threadpool(request.app.state.output_paths.info)


@router.put("/paths")
async def save_paths(value: OutputChange, request: Request):
    return await run_in_threadpool(
        request.app.state.output_paths.save, value.path, value.expected
    )


@router.post("/paths/choose")
async def choose_path():
    try:
        return {"path": await choose_directory() or None}
    except (OSError, TimeoutError) as error:
        raise UserDataError(
            "文件夹选择未完成，请检查系统对话框或权限后重新选择。",
            "directory_picker_failed",
        ) from error


def message_workspace(app, conversation_id, message_id):
    if not conversation_id or not message_id:
        return None
    with app.state.user.lock:
        row = app.state.user.db.execute(
            "SELECT value FROM application_records WHERE kind='turns' AND owner=? "
            "AND (json_extract(value,'$.assistantMessageId')=? OR json_extract(value,'$.userMessageId')=?) "
            "ORDER BY position DESC LIMIT 1",
            (conversation_id, message_id, message_id),
        ).fetchone()
    if not row:
        # 流式回复的消息可能尚未落入用户消息表，执行快照在发送前已保存。
        row = app.state.ai.store.db.execute(
            "SELECT value FROM turns WHERE conversation_id=? "
            "AND (json_extract(value,'$.assistantMessageId')=? OR json_extract(value,'$.userMessageId')=?) "
            "ORDER BY json_extract(value,'$.createdAt') DESC LIMIT 1",
            (conversation_id, message_id, message_id),
        ).fetchone()
    if not row:
        return None
    turn = json.loads(row[0])
    dispatch = turn.get("dispatch") or {}
    if dispatch.get("workingDirectory"):
        return dispatch["workingDirectory"]
    # 旧执行只能使用仍能按完整会话编号确认的绑定，不能猜当前全局目录。
    binding = app.state.ai.store.binding(conversation_id, turn.get("connectionId"))
    if binding and binding["external_id"] == (
        dispatch.get("externalSessionId") or turn.get("externalSessionId")
    ):
        return binding["workspace"]
    return None


@router.post("/open")
async def open_path(value: OpenTarget, request: Request):
    try:
        await open_target(
            value.target,
            message_workspace(request.app, value.conversationId, value.messageId),
            value.action,
        )
    except (OSError, TimeoutError) as error:
        raise UserDataError(
            "未能打开地址，请检查文件、系统权限或默认浏览器后重试。",
            "native_open_failed",
        ) from error
    return {"opened": True}


@router.post("/paths/resolve")
async def resolve_path(value: MessageTarget, request: Request):
    # 复制允许文件已移动或删除，解析规则与打开操作一致，不启动系统应用。
    workspace = message_workspace(request.app, value.conversationId, value.messageId)
    path = await run_in_threadpool(resolve_file_target, value.target, workspace)
    return {"path": str(path)}


class OpenConfiguredPath(RequestModel):
    kind: Literal["output", "workspace"]


@router.post("/paths/open")
async def open_configured_path(value: OpenConfiguredPath, request: Request):
    paths = request.app.state.output_paths
    path = (
        await run_in_threadpool(paths.execution_directory)
        if value.kind == "output"
        else paths.workspace
    )
    try:
        await open_target(path.as_uri())
    except (OSError, TimeoutError) as error:
        raise UserDataError(
            "未能打开文件夹，请检查系统权限后重试。", "native_open_failed"
        ) from error
    return {"opened": True}
