import asyncio
import hashlib
import json
import logging
from copy import deepcopy
from importlib.metadata import PackageNotFoundError, version
from time import time
from uuid import uuid4

from .adapters import AdapterRegistry
from .adapters.types import HarnessEvent
from .connections import ConnectionManager
from .errors import ConnectionError
from .generation import Generation, apply_event
from .material_converter import MaterialError
from .metadata import (
    UNKNOWN_CLIENT,
    public_turn,
    validate_metadata,
)
from .note_images import IMAGE_NAME
from .prompting import TEMPLATE_VERSION, compose_prompt, prepare_prompt
from .session_switch import SessionSwitches
from .store import Store
from .user_data import UserDataError
from .workspace_templates import install_workspace_templates

logger = logging.getLogger(__name__)
try:
    LOCAL_VERSION = version("solvemate-local")
except PackageNotFoundError:
    LOCAL_VERSION = None


def now():
    return int(time() * 1000)


class AiService:
    def __init__(
        self,
        store: Store,
        registry=None,
        diagnostics=None,
        prepare_reference=None,
        chat_images_directory=None,
        chat_files=None,
        user_records=None,
    ):
        self.output_paths = None
        self.diagnostics = diagnostics
        self.prepare_reference = prepare_reference
        self.chat_images_directory = chat_images_directory
        self.chat_files = chat_files
        self.store = store
        self.session_switches = SessionSwitches(store, user_records)
        self.registry = registry or AdapterRegistry()
        self.workspace = store.directory / "workspace"
        self.workspace.mkdir(exist_ok=True)
        install_workspace_templates(self.workspace)
        self.connections = ConnectionManager(
            store, self.registry, self.workspace, self.update, self.permission
        )
        self.jobs = {}
        self.recoveries = {}
        self.generations = {}
        self.session_turns = {}
        self.permissions = {}
        self.listeners = {}
        self.configuring = set()
        self.disabling_all = False
        self.renaming = {}
        self.disconnecting = set()
        self.on_turn_finished = None
        self.on_turn_checkpoint = None
        self.closing = False

    def connection_changing(self, ident):
        return (
            self.disabling_all
            or ident in self.configuring
            or ident in self.disconnecting
        )

    def conversation_busy(self, ident):
        return any(
            turn["conversationId"] == ident for turn in self.jobs.values()
        ) or any(self.store.running_turns(ident))

    def connection_busy(self, connection=None, *, other_services_only=False):
        def matches(turn):
            return connection is None or turn["connectionId"] == connection

        if not other_services_only and any(map(matches, self.jobs.values())):
            return True
        return any(
            matches(turn) and turn["id"] not in self.jobs
            for turn in self.store.running_turns()
        )

    def require_local_control(self, ident):
        if ident not in self.jobs:
            turn = self.store.current_turn(ident)
            if turn and turn["status"] == "running":
                raise ConnectionError(
                    "正在查询原会话，请稍后查看结果。"
                    if turn["phase"] == "recovering"
                    else "请在发起这次提问的客户端操作。",
                    "conversation_busy",
                )

    def can_change_connection(self, ident):
        return (
            not self.connection_changing(ident) and ident not in self.renaming.values()
        )

    async def rename_session(self, ident, request):
        binding = self.store.binding(ident, request.connectionId)
        if not binding or not binding["external_id"]:
            raise ConnectionError(
                "本机未保存对应的第三方会话编号，请恢复原本机数据后重试。",
                "binding_missing",
            )
        if (
            binding["connection_id"] != request.connectionId
            or binding["external_id"] != request.externalSessionId
        ):
            raise ConnectionError(
                "网页与本机的会话绑定不一致，未修改第三方会话名称。",
                "binding_mismatch",
            )
        self.store.require_session_owner(
            ident, request.connectionId, request.externalSessionId
        )
        adapter = self.registry.connection(binding["connection_id"])
        if not adapter.supports_rename:
            return {"status": "unsupported"}
        if (
            self.connection_changing(adapter.id)
            or ident in self.renaming
            or self.conversation_busy(ident)
        ):
            raise ConnectionError(
                "此会话或连接正在处理其他操作，请稍后重试改名。",
                "conversation_busy",
            )
        adapter, saved = self.connections.resolve(binding["connection_id"])
        self.renaming[ident] = adapter.id
        try:
            executable = adapter.resolve(saved["config"]["executablePath"])
            await asyncio.wait_for(
                adapter.rename_session(
                    executable,
                    binding["external_id"],
                    request.title,
                    str(self.workspace),
                ),
                40,
            )
            return {"status": "synced"}
        except TimeoutError as error:
            raise ConnectionError(
                "等待第三方会话改名超时，无法确认是否完成。请查看原会话名称后重试。",
                "request_timeout",
            ) from error
        except OSError as error:
            raise ConnectionError(
                f"无法启动 {adapter.name} 或访问原会话目录，请检查连接配置后重试。",
                "program_start_failed",
            ) from error
        finally:
            self.renaming.pop(ident, None)

    def settings(self):
        return self.connections.settings(busy=self.connection_busy())

    async def probe(self, request):
        adapter = self.registry.provider(request.provider)
        if self.connection_changing(adapter.id):
            raise ConnectionError(
                "该服务正在断开或保存配置，请稍后重试。", "connection_busy"
            )
        return await self.connections.probe_and_save(request, adapter)

    async def set_default(self, ident, revision, model_id=None):
        self.store.set_default(ident, revision, model_id)
        return self.settings()

    async def disconnect_resources(self, ident):
        await self.connections.stop_probe(ident)
        tasks = []
        for turn in list(self.jobs.values()):
            if turn["connectionId"] != ident:
                continue
            turn["stopRequested"] = True
            self.resolve_permissions(turn["id"])
            task = turn.get("task")
            if task and task is not asyncio.current_task():
                task.cancel()
                tasks.append(task)
        await asyncio.gather(*tasks, return_exceptions=True)
        await self.connections.close_connection(ident)

    async def delete_connection(self, ident, revision, preferences_revision):
        if not self.can_change_connection(ident):
            raise ConnectionError("配置正在保存，请稍后删除。", "connection_busy")
        if self.connection_busy(ident, other_services_only=True):
            raise ConnectionError(
                "另一端正在使用此连接，请等回复结束后再删除。", "connection_busy"
            )
        self.configuring.add(ident)
        try:
            # 先检查版本，再断开；资源释放失败时仍保留配置以便重试。
            current = self.store.connections().get(ident)
            if current and (
                current["revision"] != revision
                or self.store.preferences()["revision"] != preferences_revision
            ):
                raise ConnectionError(
                    "配置已变化，请刷新后重试。", "configuration_conflict"
                )
            await self.disconnect_resources(ident)
            self.store.delete_connection(ident, revision, preferences_revision)
            return self.settings()
        finally:
            self.configuring.discard(ident)

    async def set_connection_state(self, ident, enabled, revision):
        if not self.can_change_connection(ident):
            raise ConnectionError("配置正在保存，请稍后重试。", "connection_busy")
        if enabled:
            saved = self.store.connections().get(ident)
            if not saved:
                raise ConnectionError("请先检测连接。", "not_configured")
            # 兼容旧接口，不能再用布尔开关绕过检测。
            from .models import DetectRequest

            await self.probe(
                DetectRequest(
                    provider=saved["config"]["provider"],
                    executablePath=saved["config"]["executablePath"],
                    model=saved["config"]["model"],
                    expectedRevision=revision,
                )
            )
            return self.settings()
        if self.connection_busy(ident, other_services_only=True):
            raise ConnectionError(
                "另一端正在使用此连接，请等回复结束后再断开。", "connection_busy"
            )
        self.disconnecting.add(ident)
        try:
            self.store.set_connection_state(ident, False, revision)
            try:
                await self.disconnect_resources(ident)
            except Exception as error:
                logger.exception(
                    "Failed to disconnect an AI service: connection=%s", ident
                )
                raise ConnectionError(
                    "未能完全断开连接，请重试断开。", "disconnect_failed"
                ) from error
            return self.settings()
        finally:
            self.disconnecting.discard(ident)

    async def save_settings(self, config):
        adapter = self.registry.provider(config.provider)
        if not self.can_change_connection(adapter.id):
            raise ConnectionError("连接配置正在保存，请稍后重试。", "connection_busy")
        self.configuring.add(adapter.id)
        try:
            if self.connection_busy(adapter.id):
                raise ConnectionError(
                    "有对话正在生成，请停止或等待完成后再保存连接配置。",
                    "connection_busy",
                )
            await self.connections.save_settings(config, adapter)
            return self.settings()
        finally:
            self.configuring.discard(adapter.id)

    async def disable(self, expected_revision=None):
        if (
            self.connection_busy()
            or self.configuring
            or self.renaming
            or self.disabling_all
            or self.disconnecting
        ):
            raise ConnectionError(
                "有对话正在生成或配置正在保存，请稍后停用连接。", "connection_busy"
            )
        self.disabling_all = True
        try:
            await self.connections.close()
            self.store.clear_config(expected_revision)
            return self.settings()
        finally:
            self.disabling_all = False

    def file_metadata(self, attachment):
        if not self.chat_files:
            raise ValueError("附件存储不可用，请重新启动本机服务。")
        return self.chat_files.resolve(attachment)

    def validate_files(self, request):
        for attachment in request.files:
            self.file_metadata(attachment.model_dump())

    def image_paths(self, request):
        if not request.imageIds:
            return ()
        adapter = self.registry.connection(request.connectionId)
        if not adapter.supports_images:
            raise ConnectionError("当前 Harness 无法接收图片。", "images_unsupported")
        paths = []
        for ident in request.imageIds:
            if not self.chat_images_directory or not IMAGE_NAME.fullmatch(ident):
                raise ConnectionError("找不到这条消息的图片。", "image_missing")
            path = self.chat_images_directory / ident
            if path.is_symlink() or not path.is_file():
                raise ConnectionError("找不到这条消息的图片。", "image_missing")
            paths.append(path)
        return tuple(paths)

    def create_turn(self, request):
        excluded = {
            field
            for field in [
                "conversationSnapshot",
                "connectionRevision",
                "robotRevision",
                "client",
                "readingContext",
            ]
            if getattr(request, field) is None
        }
        if not request.references:
            excluded.add("references")
        if not request.connectionId:
            excluded.add("connectionId")
        if request.externalSessionId is None:
            excluded.add("externalSessionId")
        request_hash = hashlib.sha256(
            request.model_dump_json(exclude=excluded).encode()
        ).hexdigest()
        existing = self.store.current_turn(request.id)
        if existing:
            hashes = {request_hash}
            if request._legacy_conversation_snapshot is not None:
                # 原样重试旧请求时按迁移前的序列化结果比较，不重发已接受的提问。
                legacy = request.model_dump(exclude=excluded)
                legacy["conversationSnapshot"] = request._legacy_conversation_snapshot
                hashes.add(
                    hashlib.sha256(
                        json.dumps(
                            legacy, ensure_ascii=False, separators=(",", ":")
                        ).encode()
                    ).hexdigest()
                )
            if existing["requestHash"] not in hashes:
                raise ConnectionError(
                    "该请求编号已用于其他内容，请重新提问。", "request_conflict"
                )
            return self.public_turn(existing)
        if request.conversationId in self.renaming:
            raise ConnectionError("此会话正在改名，请稍后提问。", "conversation_busy")
        if self.conversation_busy(request.conversationId):
            raise ConnectionError(
                "这个会话正在生成，请等待完成或先停止。", "conversation_busy"
            )
        metadata = request.conversationSnapshot
        ident = request.connectionId or (metadata or {}).get("aiConfig", {}).get(
            "connectionId"
        )
        ident = ident or self.store.preferences()["defaultConnectionId"]
        binding, switching = self.session_switches.request_binding(request, ident)
        ident = ident or (binding["connection_id"] if binding else "")
        if self.connection_changing(
            ident or self.store.preferences()["defaultConnectionId"]
        ):
            raise ConnectionError("连接配置正在保存，请稍后提问。", "connection_busy")
        adapter, saved = self.connections.resolve(ident)
        self.session_switches.validate_restart(request, binding, switching)
        previous = self.store.conversation_turns(request.conversationId)
        if previous and previous[0]["teacher"]["id"] != request.teacher.id:
            raise ConnectionError(
                "此对话已绑定另一个机器人，请新建对话后切换。", "teacher_mismatch"
            )
        if any(
            turn["userMessageId"] == request.userMessageId
            and turn["status"] == "completed"
            for turn in previous
        ):
            raise ConnectionError(
                "此问题已有回复，请查看原对话记录。", "message_already_answered"
            )
        if metadata:
            if (
                metadata["id"] != request.conversationId
                or metadata["robotId"] != request.teacher.id
            ):
                raise ConnectionError(
                    "提问的会话或机器人与保存记录不一致。", "conversation_mismatch"
                )
            if metadata["status"] != "active":
                raise ConnectionError(
                    "此对话已归档或删除，请恢复或新建对话。", "conversation_inactive"
                )
        option, reasoning = self.connections.turn_model(request, adapter, saved)
        model = option["value"]
        selection = (
            {"kind": "model", "connectionId": adapter.id, "modelId": request.model}
            if request.model
            else {"kind": "connection-default"}
        )
        snapshot = {
            "connectionId": adapter.id,
            "connectionRevision": saved["revision"],
            "conversationRevision": metadata["revision"] if metadata else None,
            "robotRevision": request.robotRevision,
            "providerId": adapter.provider,
            "serviceName": adapter.name,
            "modelSelection": deepcopy(selection),
            "requestedModelId": model,
            "requestedModelName": option["name"],
            "reasoningEffort": reasoning,
            "teacher": request.teacher.model_dump(),
            "client": deepcopy(request.client or UNKNOWN_CLIENT),
            "localServiceVersion": LOCAL_VERSION,
        }
        validate_metadata("TurnSnapshot", snapshot)
        turn = {
            "schemaVersion": 2,
            "submissionStatus": "accepted",
            "revision": 1,
            "snapshot": snapshot,
            "dispatch": None,
            "reportedModelId": None,
            "id": request.id,
            "conversationId": request.conversationId,
            "connectionId": adapter.id,
            "provider": adapter.provider,
            "protocol": adapter.protocol,
            "userMessageId": request.userMessageId,
            "assistantMessageId": request.id + "-assistant",
            "text": request.text,
            **({"imageIds": request.imageIds} if request.imageIds else {}),
            **(
                {"files": [f.model_dump() for f in request.files]}
                if request.files
                else {}
            ),
            **({"research": deepcopy(request.research)} if request.research else {}),
            "teacher": request.teacher.model_dump(),
            "reference": request.reference.model_dump() if request.reference else None,
            **(
                {"readingContext": request.readingContext.model_dump()}
                if request.readingContext
                else {}
            ),
            **(
                {
                    "references": [
                        reference.model_dump() for reference in request.references
                    ]
                }
                if request.references
                else {}
            ),
            "model": model,
            "reasoningEffort": reasoning,
            "status": "running",
            "phase": "queued",
            "lastActivityAt": now(),
            "startedAt": now(),
            "content": "",
            "error": "",
            "tools": [],
            "permissions": [],
            "requestHash": request_hash,
        }
        lock = self.store.start_turn(turn)
        try:
            task = asyncio.create_task(self.run_turn(request, turn, saved["config"]))
        except BaseException:
            lock.release()
            raise
        self.jobs[request.id] = turn
        turn["task"] = task

        def release(finished):
            # 任务在第一次调度前取消时也必须释放。正常结束时队列可能已启动下一轮。
            lock.release()
            if self.jobs.get(request.id) is turn:
                self.jobs.pop(request.id)

        task.add_done_callback(release)
        return self.public_turn(turn)

    def public_turn(self, turn):
        result = public_turn(turn)
        binding = self.store.binding_metadata(
            turn["conversationId"], turn["connectionId"]
        )
        if binding:
            result["binding"] = binding
        return result

    def persist(self, turn):
        saved = {key: value for key, value in turn.items() if key != "task"}
        self.store.save_turn(saved)
        # 存储会分配新版本；后续回调必须使用已落盘的版本，不能发送旧快照。
        turn.update(saved)
        if turn["status"] != "running" and self.on_turn_checkpoint:
            self.on_turn_checkpoint(self.public_turn(turn))
        for listener in self.listeners.get(turn["id"], ()):
            listener.set()

    def progress(self, turn, phase):
        if turn["status"] != "running":
            phase = "finished"
        elif turn.get("stopRequested"):
            phase = "stopping"
        elif turn["permissions"]:
            phase = "permission"
        turn["phase"] = phase
        turn["lastActivityAt"] = now()
        self.persist(turn)

    def waiting_notice(self, turn, waiting):
        # 只更新展示提示，不能结束执行、取消原生任务或改变会话绑定。
        waiting = (
            waiting and not turn.get("stopRequested") and turn["phase"] != "permission"
        )
        if (
            turn["status"] == "running"
            and bool(turn.get("waitingForProgress")) != waiting
        ):
            turn["waitingForProgress"] = waiting
            self.persist(turn)

    def _finish_reply(self, turn):
        turn["phase"] = "finished"
        turn.pop("waitingForProgress", None)
        if turn["status"] != "unconfirmed":
            turn["completedAt"] = now()
        turn["permissions"] = []
        self.resolve_permissions(turn["id"])
        if (
            turn.get("dispatch", {})
            and turn["dispatch"].get("receivedAt")
            and turn["content"]
            and turn.get("contentCommitted", True)
        ):
            self.store.confirm_receipts(
                turn["connectionId"],
                turn["externalSessionId"],
                [],
                [turn["assistantMessageId"]],
            )
        self.persist(turn)

    def recover_turns(self):
        for turn in self.store.running_turns():
            self.observe_turn(turn["id"])

    def observe_turn(self, ident, *, recheck=False):
        turn = self.store.current_turn(ident)
        if (
            self.closing
            or not turn
            or not turn.get("dispatch")
            or ident in self.jobs
            or ident in self.recoveries
            or not (
                turn["status"] == "running"
                or recheck
                and turn["status"] == "unconfirmed"
            )
        ):
            return turn
        claim = self.store.begin_recovery(ident, recheck=recheck)
        if not claim:
            return self.store.turn(ident)
        turn, lock = claim
        try:
            task = asyncio.create_task(self._recover_turn(turn))
        except BaseException:
            lock.release()
            raise
        self.recoveries[ident] = task

        def release(finished):
            self.recoveries.pop(ident, None)
            lock.release()
            if not finished.cancelled() and finished.exception():
                logger.error(
                    "Failed to restore native reply", exc_info=finished.exception()
                )

        task.add_done_callback(release)
        return turn

    def _turn_reader(self, turn):
        connection = turn["connectionId"]
        adapter, saved = self.connections.resolve(connection)
        binding = self.store.binding(turn["conversationId"], connection)
        sid = turn.get("externalSessionId")
        dispatch = turn["dispatch"]
        if (
            not sid
            or not binding
            or binding["external_id"] != sid
            or dispatch["externalSessionId"] != sid
            or dispatch["adapterId"] != connection
            or turn["protocol"] != adapter.protocol
        ):
            raise ConnectionError("无法核对原会话编号。", "binding_mismatch")
        self.store.require_session_owner(turn["conversationId"], connection, sid)
        executable = adapter.resolve(saved["config"]["executablePath"])
        return adapter.turn_reader(
            executable, self.workspace, sid, turn.get("externalTurnId"), turn["id"]
        )

    async def _recover_turn(self, turn):
        # 锁只决定谁负责查询。只有原会话中本轮的结果才能确认是否结束。
        result = None
        try:
            async with self._turn_reader(turn) as read:
                while True:
                    async with asyncio.timeout(30):
                        result = await read()
                    if result is not None and (
                        not isinstance(result.id, str)
                        or not result.id
                        or turn.get("externalTurnId") not in (None, result.id)
                        or not isinstance(result.content, str)
                    ):
                        result = None
                    if not result or result.status != "running":
                        break
                    before = {**turn, "tools": deepcopy(turn["tools"])}
                    self._apply_native(turn, result)
                    if turn != before:
                        turn["lastActivityAt"] = now()
                        self.persist(turn)
                    await asyncio.sleep(3)
        except (
            ConnectionError,
            TimeoutError,
            OSError,
            ValueError,
            KeyError,
            TypeError,
            AttributeError,
        ) as error:
            logger.warning(
                "Could not read native reply: %s",
                getattr(error, "code", type(error).__name__),
            )
            if result and result.status == "running":
                result = None

        if not result or (result.status == "completed" and not result.content.strip()):
            # 结束的是本机订阅。保留已有正文和原生编号，允许用户再次查询，禁止自动重发。
            if not turn["dispatch"].get("receivedAt"):
                turn["submissionStatus"] = "uncertain"
            turn.update(
                status="unconfirmed", error="未能确认原会话的回复结果，请重新查询。"
            )
        else:
            self._apply_native(turn, result)
            turn["status"] = result.status
            if result.status == "failed":
                turn["error"] = "原会话生成失败，请检查后重试。"
        self._finish_reply(turn)
        if (
            self.on_turn_finished
            and not self.closing
            and self.store.latest_turn_id(turn["conversationId"]) == turn["id"]
        ):
            self.on_turn_finished(self.public_turn(turn))

    def _apply_native(self, turn, result):
        turn["externalTurnId"] = result.id
        turn["submissionStatus"] = "accepted"
        if result.content and (
            result.status == "completed" or result.content.startswith(turn["content"])
        ):
            turn["content"] = result.content
            turn["contentCommitted"] = result.status == "completed"
        for tool in result.tools:
            apply_event(turn, {"kind": "tool", **tool})
        if not turn["dispatch"].get("receivedAt"):
            # 补查较早的回复时，不能把后续已确认的技能和模板改回旧版。
            latest = self.store.latest_turn_id(turn["conversationId"]) == turn["id"]
            self.confirm_delivery(turn, current=latest)

    async def stream(self, ident):
        """每次变更发送完整执行快照，断线后可按原编号恢复，不重新提问。"""
        listener = asyncio.Event()
        self.listeners.setdefault(ident, set()).add(listener)
        try:
            while True:
                listener.clear()
                turn = (
                    self.store.turn(ident)
                    if ident in self.jobs
                    else self.observe_turn(ident)
                )
                if not turn:
                    return
                yield (
                    "event: turn\ndata: "
                    + json.dumps(self.public_turn(turn), ensure_ascii=False)
                    + "\n\n"
                )
                if turn["status"] != "running":
                    return
                while not listener.is_set():
                    try:
                        await asyncio.wait_for(
                            listener.wait(), 5 if ident in self.jobs else 1
                        )
                    except TimeoutError:
                        # 其他服务的通知不会唤醒本进程，按同一提问的修订号补读。
                        if ident not in self.jobs:
                            latest = self.observe_turn(ident)
                            if not latest or latest["revision"] != turn["revision"]:
                                break
                        # 心跳只证明网页连接仍在，不代表模型已经产生了文字。
                        yield ": heartbeat\n\n"
        finally:
            listeners = self.listeners.get(ident)
            if listeners is not None:
                listeners.discard(listener)
                if not listeners:
                    self.listeners.pop(ident, None)

    async def run_turn(self, request, turn, config):
        process = None
        sid = None
        rebuilding = False
        rebuild_started = False
        recover = False
        try:
            if turn.get("stopRequested"):
                turn["status"] = "cancelled"
                return
            output_directory = (
                await asyncio.to_thread(self.output_paths.execution_directory)
                if self.output_paths
                else None
            )
            adapter = self.registry.connection(turn["connectionId"])
            executable = adapter.resolve(config["executablePath"])
            harness_home = str(adapter.home())
            self.progress(turn, "connecting")
            process = await self.connections.runtime(adapter, executable)
            loaded = self.connections.loaded[adapter.id]
            binding = self.store.binding(request.conversationId, adapter.id)
            if binding:
                self.store.require_session_owner(
                    request.conversationId, adapter.id, binding["external_id"]
                )
            rebuilding = (
                self.session_switches.require(request.conversationId, adapter.id)
                or request.restartSession
            )
            if rebuilding:
                previous_id = binding["external_id"] if binding else None
                self.session_switches.begin(
                    request.conversationId, adapter.id, turn["id"]
                )
                rebuild_started = True
                session = await adapter.open_session(
                    process,
                    str(self.workspace),
                    turn["model"],
                    output_directory=output_directory,
                )
                sid = session.id
                if sid == previous_id:
                    raise ConnectionError(
                        "服务返回了原会话编号，未能重建会话。", "binding_mismatch"
                    )
                self.session_switches.finish(
                    request.conversationId,
                    adapter,
                    sid,
                    executable,
                    str(self.workspace),
                    harness_home,
                )
                rebuild_started = False
                turn["externalSessionId"] = sid
                self.persist(turn)
                session = await adapter.inspect_session(process, session)
                fresh = True
            if not rebuilding:
                if not binding and request.externalSessionId:
                    # 本机恢复已有编号仍由适配器核实，不能据此另建原生会话。
                    self.store.bind(
                        request.conversationId,
                        request.externalSessionId,
                        executable,
                        str(self.workspace),
                        harness_home,
                        adapter.id,
                        adapter.protocol,
                        revision=request.bindingRevision or 1,
                    )
                    binding = self.store.binding(request.conversationId, adapter.id)
                if binding and request.externalSessionId == binding["external_id"]:
                    self.store.retain_binding_revision(
                        request.conversationId,
                        adapter.id,
                        binding["external_id"],
                        request.bindingRevision,
                    )
                    binding = self.store.binding(request.conversationId, adapter.id)
                fresh = not binding
                if binding and binding["external_id"]:
                    original_id = binding["external_id"]
                    turn["externalSessionId"] = original_id
                    self.persist(turn)
                    if original_id not in loaded:
                        # 程序和配置目录可能搬迁；是否能继续由原生会话恢复结果决定。
                        session = await adapter.open_session(
                            process,
                            binding["workspace"],
                            session_id=original_id,
                            output_directory=output_directory,
                        )
                    else:
                        session = None
                    sid = original_id
                else:
                    # 先登记待确认的绑定，创建超时或进程中断后不能盲目另建原生会话。
                    if not binding:
                        self.store.bind(
                            request.conversationId,
                            "",
                            executable,
                            str(self.workspace),
                            harness_home,
                            adapter.id,
                            adapter.protocol,
                        )
                    fresh = True
                    session = await adapter.open_session(
                        process,
                        str(self.workspace),
                        turn["model"],
                        output_directory=output_directory,
                    )
                    sid = session.id
                    self.store.complete_binding(request.conversationId, sid, adapter.id)
                    turn["externalSessionId"] = sid
                    self.persist(turn)
                    session = await adapter.inspect_session(process, session)
            self.store.update_binding_protocol(
                request.conversationId, adapter.id, adapter.protocol
            )
            self.store.mark_binding(request.conversationId, "bound", adapter.id)
            loaded.add(sid)
            self.session_turns[(adapter.id, sid)] = turn["id"]
            turn["externalSessionId"] = sid
            self.persist(turn)
            if session:
                allowed_models = {m["value"] for m in session.options["models"]}
                if turn["model"] not in allowed_models:
                    raise ConnectionError(
                        "该模型不在当前 Harness 返回的列表中，请重新选择模型。",
                        "model_missing",
                    )
            # 已加载会话仍按检测所得列表校验；恢复时优先使用原生会话返回的列表。
            model_session = session
            options = await adapter.select_model(
                process, sid, turn["model"], model_session
            )
            if turn["reasoningEffort"] or any(
                option["value"] == "" for option in options["reasoningOptions"]
            ):
                if turn["reasoningEffort"] not in {
                    o["value"] for o in options["reasoningOptions"]
                }:
                    raise ConnectionError(
                        "当前模型不支持已配置的推理强度，请调整 AI 配置。",
                        "reasoning_unsupported",
                    )
                await adapter.select_reasoning(process, sid, turn["reasoningEffort"])
            if turn.get("stopRequested"):
                turn["status"] = "cancelled"
                return
            await adapter.configure_output(process, sid, output_directory)
            prepared = prepare_prompt(
                request,
                self.store.receipts(adapter.id, sid),
                fresh,
                self.prepare_reference,
                output_directory,
                self.file_metadata,
            )
            info = self.connections.runtime_info.get(adapter.id, {})
            turn["dispatch"] = {
                **(
                    {
                        "workingDirectory": binding["workspace"]
                        if binding and not fresh
                        else str(self.workspace),
                        "outputDirectory": str(output_directory),
                    }
                    if output_directory
                    else {}
                ),
                "submittedModelId": turn["model"],
                "reasoningEffort": turn["reasoningEffort"] or None,
                "submittedAt": now(),
                "harnessVersion": info.get("version")
                if info.get("version") not in {None, "", "unknown"}
                else None,
                "adapterId": adapter.id,
                "adapterVersion": LOCAL_VERSION,
                "templateVersion": TEMPLATE_VERSION,
                "externalSessionId": sid,
                "contentKeys": prepared.content_keys,
                "messageIds": prepared.message_ids,
                "instructionKeys": prepared.instruction_keys,
            }
            self.progress(turn, "waiting")
            generation = Generation(
                adapter,
                process,
                sid,
                lambda waiting: self.waiting_notice(turn, waiting),
            )
            self.generations[turn["id"]] = generation
            result = await generation.run(
                prepared.text,
                turn["id"],
                self.image_paths(request),
            )
            if result not in {"failed", "cancelled"}:
                self.confirm_delivery(turn)
            turn["status"] = result
            if result == "failed" or (
                result == "completed" and not turn["content"].strip()
            ):
                turn.update(
                    status="failed",
                    error="Harness 未返回可显示的回答，请检查模型连接后重试。",
                )
        except asyncio.CancelledError:
            if turn.get("dispatch") and not turn["dispatch"].get("receivedAt"):
                turn["submissionStatus"] = "uncertain"
            turn.update(
                status="cancelled" if turn.get("stopRequested") else "interrupted",
                error="连接已断开，已收到的内容仍保留。"
                if turn.get("stopRequested")
                else "本机服务已停止，已收到的内容仍保留。",
            )
            raise
        except Exception as error:  # noqa: BLE001 - 后台执行必须保存失败状态，日志只记录类别。
            if turn.get("dispatch") and getattr(error, "code", None) in {
                "host_stopped",
                "execution_unconfirmed",
                "process_stopped",
                "request_timeout",
                "stop_unconfirmed",
                "permission_interrupted",
            }:
                # 传输断开并不能说明原会话已结束。释放旧连接后仍按本轮编号读取。
                recover = True
                return
            turn.update(
                status="cancelled" if turn.get("stopRequested") else "failed",
                error="第三方 Harness 中的会话无法匹配。"
                if getattr(error, "code", None) == "session_missing"
                else str(error)
                if isinstance(error, (ConnectionError, MaterialError, UserDataError))
                else "AI 执行失败，请重新检测连接。",
                errorCode=getattr(error, "code", "execution_failed"),
            )
            if rebuild_started and getattr(error, "code", None) in {
                "native_request_failed",
                "harness_error",
                "binding_mismatch",
            }:
                self.session_switches.rejected(request.conversationId)
            if not rebuilding and self.store.binding(
                request.conversationId, turn["connectionId"]
            ):
                self.store.mark_binding(
                    request.conversationId,
                    "uncertain"
                    if not self.store.binding(
                        request.conversationId, turn["connectionId"]
                    )["external_id"]
                    else "missing"
                    if getattr(error, "code", None) == "session_missing"
                    else "restore-failed"
                    if not sid
                    or sid
                    not in self.connections.loaded.get(turn["connectionId"], set())
                    else "bound",
                    turn["connectionId"],
                )
            if getattr(error, "code", None) == "submission_cancelled":
                turn["dispatch"] = None
            elif turn.get("dispatch") and not turn["dispatch"].get("receivedAt"):
                turn["submissionStatus"] = "uncertain"
            logger.warning(
                "AI turn failed: %s", getattr(error, "code", type(error).__name__)
            )
            if isinstance(error, ConnectionError) and error.code in {
                "program_missing",
                "program_start_failed",
                "program_not_executable",
                "runtime_missing",
                "protocol_unsupported",
                "process_stopped",
                "request_timeout",
            }:
                saved = self.store.connections().get(turn["connectionId"])
                if saved:
                    self.store.set_connection_state(
                        turn["connectionId"], False, saved["revision"]
                    )
                    self.store.record_connection_check(
                        turn["connectionId"], "error", str(error)
                    )
                await self.disconnect_resources(turn["connectionId"])
        finally:
            self.generations.pop(turn["id"], None)
            # 异常路径可能在设置终态前进入 finally；补齐状态，避免持久化出 running + finished。
            if turn["status"] == "running" and not recover:
                turn.update(
                    status="interrupted",
                    error=turn.get("error") or "本机服务在生成期间停止。",
                )
            if self.diagnostics and turn["status"] in {"failed", "interrupted"}:
                self.diagnostics.record(
                    "generate_reply",
                    turn.get("errorCode") or turn["status"],
                    turnId=turn["id"],
                )
            if not recover:
                self._finish_reply(turn)
            route = (turn["connectionId"], sid)
            if sid and self.session_turns.get(route) in {None, turn["id"]}:
                self.session_turns.pop(route, None)
                if process:
                    try:
                        released = await asyncio.wait_for(
                            adapter.finish_turn(process, sid), timeout=10
                        )
                        if released:
                            self.connections.loaded.get(
                                turn["connectionId"], set()
                            ).discard(sid)
                    except (ConnectionError, OSError, TimeoutError):
                        logger.warning(
                            "Failed to release Harness turn resources: connection=%s",
                            turn["connectionId"],
                        )
            self.jobs.pop(turn["id"], None)
            if recover:
                turn.update(phase="recovering", permissions=[])
                turn.pop("waitingForProgress", None)
                self.resolve_permissions(turn["id"])
                self.persist(turn)
                self.recoveries[turn["id"]] = asyncio.current_task()
                try:
                    await self._recover_turn(turn)
                finally:
                    self.recoveries.pop(turn["id"], None)
            elif self.on_turn_finished and not self.closing:
                self.on_turn_finished(self.public_turn(turn))

    @staticmethod
    def compose(request, fresh):
        return compose_prompt(request, fresh)

    def steering_turn(self, conversation_id):
        return next(
            (
                turn
                for ident, turn in self.jobs.items()
                if turn["conversationId"] == conversation_id
                and turn["status"] == "running"
                and not turn.get("stopRequested")
                and turn.get("externalTurnId")
                and (generation := self.generations.get(ident))
                and generation.adapter.supports_steer
            ),
            None,
        )

    async def steer(self, turn, request):
        generation = self.generations.get(turn["id"])
        if not generation or self.steering_turn(request.conversationId) is not turn:
            raise ConnectionError(
                "当前回复已结束，请检查待发送消息。", "steer_inactive"
            )
        if self.output_paths and turn.get("dispatch", {}).get("outputDirectory"):
            current_output = str(
                await asyncio.to_thread(self.output_paths.execution_directory)
            )
            if current_output != turn["dispatch"]["outputDirectory"]:
                raise ConnectionError(
                    "输出路径已更改，请等待当前回复结束后发送这条消息。",
                    "output_changed",
                )
        sid = generation.session_id
        connection = turn["connectionId"]
        receipts = self.store.receipts(connection, sid)
        prepared = prepare_prompt(
            request,
            receipts,
            False,
            self.prepare_reference,
            turn.get("dispatch", {}).get("outputDirectory"),
            self.file_metadata,
        )
        images = self.image_paths(request)
        await generation.adapter.steer(
            generation.process,
            sid,
            turn["externalTurnId"],
            prepared.text,
            request.id,
            images,
        )
        self.confirm_delivery(turn)
        self.store.confirm_receipts(
            connection,
            sid,
            prepared.content_keys,
            prepared.message_ids,
            instruction_keys=prepared.instruction_keys,
        )

    def confirm_delivery(self, turn, *, current=True):
        dispatch = turn.get("dispatch")
        if not dispatch or dispatch.get("receivedAt"):
            return
        dispatch["receivedAt"] = now()
        self.store.confirm_receipts(
            turn["connectionId"],
            dispatch["externalSessionId"],
            dispatch["contentKeys"],
            dispatch["messageIds"],
            turn,
            instruction_keys=None if current else {},
        )

    def update(self, params: HarnessEvent, connection_id):
        ident = self.session_turns.get((connection_id, params.get("sessionId")))
        turn = self.jobs.get(ident)
        if not turn:
            return
        generation = self.generations.get(ident)
        if generation:
            generation.update(params)
        phase = apply_event(turn, params)
        if phase is None:
            return
        self.confirm_delivery(turn)
        self.progress(turn, phase)

    async def permission(self, params, connection_id):
        turn = self.jobs.get(
            self.session_turns.get((connection_id, params.get("sessionId")))
        )
        if not turn or turn.get("stopRequested"):
            return None
        self.confirm_delivery(turn)
        ident = str(uuid4())
        # 长期授权不作为一次点击的默认结果，只提供当前操作的一次性选择。
        options = [
            o
            for o in params.get("options", [])
            if o.get("kind") in {"allow_once", "reject_once"}
        ]
        future = asyncio.get_running_loop().create_future()
        self.permissions[ident] = (turn["id"], future)
        turn["permissions"].append(
            {
                "id": ident,
                "title": params.get("title", "Harness 请求执行工具"),
                "options": options,
            }
        )
        generation = self.generations.get(turn["id"])
        if generation:
            generation.pause_notice()
        self.progress(turn, "permission")
        try:
            choice = await future
            return choice
        finally:
            self.permissions.pop(ident, None)
            turn["permissions"] = [
                item for item in turn["permissions"] if item["id"] != ident
            ]
            if not turn["permissions"] and not turn.get("stopRequested"):
                generation = self.generations.get(turn["id"])
                if generation:
                    generation.schedule_notice()
            self.progress(turn, "tool")

    def decide(self, ident, request_id, option_id):
        self.require_local_control(ident)
        turn = self.jobs.get(ident)
        record = self.permissions.get(request_id)
        permission = next(
            (p for p in (turn or {}).get("permissions", []) if p["id"] == request_id),
            None,
        )
        if not record or record[0] != ident or not permission:
            raise ConnectionError("这项权限请求已经结束。", "permission_expired")
        if option_id not in {o["optionId"] for o in permission["options"]}:
            raise ConnectionError("该权限选项不可用。", "permission_invalid")
        if not record[1].done():
            record[1].set_result(option_id)

    def resolve_permissions(self, ident):
        for owner, future in list(self.permissions.values()):
            if owner == ident and not future.done():
                future.set_result(None)

    async def cancel(self, ident):
        self.require_local_control(ident)
        turn = self.jobs.get(ident)
        if not turn:
            existing = self.store.turn(ident)
            if not existing:
                raise ConnectionError("没有找到这次提问。", "turn_missing")
            return self.public_turn(existing)
        if turn["status"] != "running" or turn.get("stopRequested"):
            return self.public_turn(turn)
        previous_phase = turn["phase"]
        turn["stopRequested"] = True
        generation = self.generations.get(ident)
        self.progress(turn, "stopping")
        self.resolve_permissions(ident)
        # 恢复或选模型期间只撤回本轮提问；尚未提交时无需向原生会话发送停止。
        if generation:
            try:
                await generation.adapter.cancel(
                    generation.process, generation.session_id
                )
            except (ConnectionError, OSError, TimeoutError, asyncio.CancelledError):
                # 停止请求失败时，原任务可能仍在输出，也可能已自行完成。
                if (
                    turn["status"] == "running"
                    and self.generations.get(ident) is generation
                ):
                    turn.pop("stopRequested", None)
                    if previous_phase == "permission" and not turn["permissions"]:
                        generation.schedule_notice()
                    turn["waitingForProgress"] = generation.waiting
                    self.progress(
                        turn,
                        "waiting" if previous_phase == "permission" else previous_phase,
                    )
                raise
        return self.public_turn(turn)

    async def close(self):
        self.closing = True
        for turn in list(self.jobs.values()):
            self.resolve_permissions(turn["id"])
        # 先结束本应用的执行并保存中断状态，再关闭连接。反过来会让生成协程
        # 抢先收到 Harness 断线异常，把正常退出误记成实时连接恢复失败。
        tasks = [turn["task"] for turn in list(self.jobs.values())]
        tasks.extend(self.recoveries.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        await self.connections.close()
