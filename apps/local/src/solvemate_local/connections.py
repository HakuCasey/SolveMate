import asyncio
import hashlib
import logging
from time import monotonic

from .errors import ConnectionError
from .metadata import normalized_detection, validate_metadata

logger = logging.getLogger(__name__)

PROBE_TIMEOUT = 25


class ConnectionManager:
    """保存各服务配置，复用检测会话，并分别维护 Harness 进程及已加载会话。"""

    def __init__(self, store, registry, workspace, update, permission):
        self.store, self.registry, self.workspace = store, registry, str(workspace)
        self.update, self.permission = update, permission
        self.runtimes = {}
        self.runtime_info = {}
        self.loaded = {}
        self.lock = asyncio.Lock()
        self.probe_locks = {}
        self.probe_tasks = {}
        self.probe_cancellations = set()

    def resolve(self, ident=""):
        if not ident:
            ident = self.store.preferences()["defaultConnectionId"]
        value = self.store.connections().get(ident)
        if not value:
            if ident in self.store.deleted_connections():
                raise ConnectionError(
                    "该对话使用的 AI 连接已删除，请重新配置或新建对话后选择其他服务。",
                    "connection_deleted",
                )
            raise ConnectionError(
                "该对话使用的 AI 服务尚未配置，请先在系统设置中检测并保存。",
                "not_configured",
            )
        if not value["enabled"]:
            raise ConnectionError(
                "该 AI 服务未连接，请先在系统设置中检测连接。", "connection_disabled"
            )
        if value["check"]["status"] == "error":
            raise ConnectionError(
                "该 AI 服务未连接，请先在系统设置中重新检测。", "connection_unavailable"
            )
        return self.registry.connection(ident), value

    @staticmethod
    def model_option(detection, model):
        for item in detection["models"]:
            if item["value"] == model:
                return item
        raise ConnectionError("所选模型已不在连接目录中，请重新选择。", "model_missing")

    @staticmethod
    def reasoning_options(detection, option):
        current = option["value"] == detection["currentModel"]
        choices = option.get(
            "reasoningOptions", detection["reasoningOptions"] if current else []
        )
        default = option.get(
            "defaultReasoning", detection.get("currentReasoning", "") if current else ""
        )
        return {item["value"] for item in choices}, default

    def resolve_selection(self, selection):
        target = selection["connectionId"]
        _, connection = self.resolve(target)
        config = connection["config"]
        model = selection.get("modelId") or config["model"]
        detection = connection["detection"]
        option = self.model_option(detection, model)
        choices, default = self.reasoning_options(detection, option)
        effort = selection.get("reasoningEffort")
        if effort is None:
            inherited = (
                config.get("reasoningEffort", "")
                if model == config["model"]
                else default
            )
            effort = inherited if inherited in choices else default
        if effort and effort not in choices:
            raise ConnectionError(
                "所选推理等级已不可用，请重新选择。", "reasoning_unsupported"
            )
        return {
            "connectionId": target,
            "modelId": model,
            "reasoningEffort": effort,
        }, connection["revision"]

    def turn_model(self, request, adapter, saved):
        """执行前核对请求快照，避免配置变更后静默改用其他模型。"""
        metadata = request.conversationSnapshot
        if (
            request.connectionRevision is not None
            and request.connectionRevision != saved["revision"]
        ):
            raise ConnectionError(
                "本轮使用的连接配置已改变，请重新读取 AI 配置后提问。",
                "configuration_conflict",
            )
        if metadata:
            if metadata["aiConfig"]["connectionId"] != adapter.id:
                raise ConnectionError(
                    "提问连接与当前会话配置不一致。", "binding_mismatch"
                )
            selected_model = metadata["aiConfig"]["modelId"]
            if selected_model is not None and selected_model != request.model:
                raise ConnectionError(
                    "模型与当前会话配置不一致，请重新选择。", "model_mismatch"
                )
            if selected_model is None and request.model != saved["config"]["model"]:
                raise ConnectionError(
                    "连接默认模型已改变，请重新读取后提问。", "configuration_conflict"
                )
        default_model = self.store.preferences().get("defaultModel")
        model = request.model or (
            default_model["modelId"]
            if not request.connectionId and default_model
            else saved["config"]["model"]
        )
        option = self.model_option(saved["detection"], model)
        selected_reasoning = (
            metadata["aiConfig"].get("reasoningEffort") if metadata else None
        )
        if (
            selected_reasoning is not None
            and selected_reasoning != request.reasoningEffort
        ):
            raise ConnectionError(
                "推理等级与当前会话配置不一致，请重新选择。", "reasoning_mismatch"
            )
        # 显式空值也可能是 Harness 的默认选项，不能被连接中的旧等级替换。
        reasoning = (
            selected_reasoning
            if selected_reasoning is not None
            else (
                request.reasoningEffort
                or (
                    saved["config"]["reasoningEffort"]
                    if model == saved["config"]["model"]
                    else ""
                )
            )
        )
        return option, reasoning

    def services(self):
        result = []
        for adapter in self.registry.adapters:
            try:
                detected = adapter.resolve()
            except ConnectionError:
                detected = ""
            result.append(
                {
                    "id": adapter.id,
                    "provider": adapter.provider,
                    "name": adapter.name,
                    "shortName": adapter.short_name,
                    "defaultPath": adapter.default_path(),
                    "detectedPath": detected,
                }
            )
        return result

    def settings(self, *, busy):
        saved = self.store.config()
        services = self.services()
        connections = self.store.connections()
        default = (
            self.registry.provider(saved["config"]["provider"])
            if saved
            else self.registry.adapters[0]
        )
        service = next(item for item in services if item["id"] == default.id)
        preference = self.store.preferences()
        result = {
            "schemaVersion": 3,
            "preferencesRevision": preference["revision"],
            "enabled": any(value["enabled"] for value in connections.values()),
            "defaultConnectionId": preference["defaultConnectionId"],
            "defaultModel": preference["defaultModel"],
            "config": saved["config"] if saved else None,
            "detection": saved["detection"] if saved else None,
            "connections": [
                {
                    "id": ident,
                    **value,
                    "state": "connected"
                    if value["enabled"] and value["check"]["status"] != "error"
                    else "disconnected",
                }
                for ident, value in connections.items()
            ],
            "services": services,
            "detectedPath": service["detectedPath"],
            "defaultPath": service["defaultPath"],
            "busy": busy,
        }
        deleted = set(self.store.deleted_connections()) - set(connections)
        if deleted:
            result["deletedConnectionIds"] = sorted(deleted)
        validate_metadata("AiSettings", result)
        return result

    async def _detect_config(self, request, adapter, expected):
        try:
            return normalized_detection(await self.probe(request))
        except ConnectionError as error:
            if error.code not in {
                "detection_busy",
                "detection_cancelled",
                "probe_busy",
                "probe_uncertain",
                "probe_resume_failed",
            }:
                current = self.store.connections().get(adapter.id)
                # 候选路径或模型的检测结果只属于本次编辑。正式连接的健康状态
                # 与用户的启停、默认模型选择分开维护，检测失败不能撤销配置。
                if (
                    current
                    and current["revision"] == expected
                    and current["config"]["executablePath"] == request.executablePath
                    and (
                        not request.model or current["config"]["model"] == request.model
                    )
                ):
                    self.store.record_connection_check(adapter.id, "error", str(error))
            raise

    async def probe_and_save(self, request, adapter):
        before = self.store.connections().get(adapter.id)
        expected = (
            request.expectedRevision
            if request.expectedRevision is not None
            else (before or {}).get("revision", 0)
        )
        if expected != (before or {}).get("revision", 0):
            raise ConnectionError(
                "连接配置已变化，请刷新后重新检测。", "configuration_conflict"
            )
        result = await self._detect_config(request, adapter, expected)
        # 检测就是建连的判断；保存成功结果，不要求用户再点启用。
        current = self.store.connections().get(adapter.id)
        if (current or {}).get("revision", 0) != expected:
            raise ConnectionError(
                "连接状态已变化，本次检测结果未应用，请重新检测。",
                "configuration_conflict",
            )
        if before and before["config"]["model"] == result["currentModel"]:
            saved_effort = before["config"]["reasoningEffort"]
            if saved_effort in {item["value"] for item in result["reasoningOptions"]}:
                result["currentReasoning"] = saved_effort
        config = {
            "provider": request.provider,
            "executablePath": request.executablePath,
            "model": result["currentModel"],
            "reasoningEffort": result["currentReasoning"],
        }
        self.store.save_connection(
            adapter.id,
            {"config": config, "detection": result, "enabled": True},
            expected_revision=expected,
        )
        return result

    def _check_config_revision(self, config):
        preference = self.store.preferences()
        adapter = self.registry.provider(config.provider)
        current = self.store.connections().get(adapter.id)
        if (
            config.expectedRevision is not None
            and config.expectedRevision != (current or {}).get("revision", 0)
        ) or (
            config.expectedPreferencesRevision is not None
            and config.expectedPreferencesRevision != preference["revision"]
        ):
            raise ConnectionError(
                "AI 配置已在其他窗口更新，请重新读取后再保存。",
                "configuration_conflict",
            )

    async def save_settings(self, config, adapter):
        self._check_config_revision(config)
        current = self.store.connections().get(adapter.id)
        # 选择已知模型不等于重新建连；程序配置未变时使用同一份目录校验。
        reusable = (
            current
            and current["enabled"]
            and current["check"]["status"] != "error"
            and current["config"]["executablePath"] == config.executablePath
        )
        if reusable:
            detection = normalized_detection(current["detection"])
        else:
            detection = await self._detect_config(
                config, adapter, (current or {}).get("revision", 0)
            )
        model_option = self.model_option(detection, config.model)
        options, _ = self.reasoning_options(detection, model_option)
        if config.reasoningEffort and config.reasoningEffort not in options:
            raise ConnectionError(
                "当前模型尚未返回该推理等级，请重新检测后选择。",
                "reasoning_unsupported",
            )
        self._check_config_revision(config)
        values = config.model_dump(
            exclude={
                "expectedRevision",
                "expectedPreferencesRevision",
                "makeDefault",
                "enabled",
            }
        )
        # 配置保留用户填写的路径；解析后的程序路径只存于检测结果。
        # 两者可能分别指向应用目录和目录内的程序，不能在保存模型时互换。
        if not reusable:
            await self.close_connection(adapter.id)
        saved = {"config": values, "detection": detection, "enabled": config.enabled}
        self.store.save_connection(
            adapter.id,
            saved,
            make_default=config.makeDefault,
            expected_revision=config.expectedRevision,
            expected_preferences_revision=config.expectedPreferencesRevision,
        )

    async def probe(self, request):
        adapter = self.registry.provider(request.provider)
        lock = self.probe_locks.setdefault(adapter.id, asyncio.Lock())
        if lock.locked():
            raise ConnectionError(
                f"{adapter.name} 正在检测连接，请等待本次结果后重试。", "detection_busy"
            )
        async with lock:
            self.probe_tasks[adapter.id] = asyncio.current_task()
            started = monotonic()
            try:
                # 为整次协议检测设定上限，避免多个 RPC 的等待时间不断累加。
                async with asyncio.timeout(PROBE_TIMEOUT):
                    return await self._probe(request, adapter)
            except asyncio.CancelledError:
                if adapter.id in self.probe_cancellations:
                    raise ConnectionError(
                        "检测已取消，连接已断开。", "detection_cancelled"
                    ) from None
                raise
            except TimeoutError as error:
                raise ConnectionError(
                    f"{adapter.name} 未在 {PROBE_TIMEOUT} 秒内完成连接检测，请检查其运行状态后重试。",
                    "detection_timeout",
                ) from error
            finally:
                self.probe_tasks.pop(adapter.id, None)
                self.probe_cancellations.discard(adapter.id)
                logger.info(
                    "Harness connection check finished: provider=%s elapsed=%.2fs",
                    adapter.provider,
                    monotonic() - started,
                )

    async def _probe(self, request, adapter):
        executable = adapter.resolve(request.executablePath)
        if not adapter.requires_probe_session:
            process = adapter.process(executable, self.workspace)
            try:
                initialized = await adapter.start(process)
                initialized["capabilities"] = adapter.public_capabilities(
                    initialized.get("capabilities", {})
                )
                options = await adapter.probe_options(process, request.model)
                return {"executablePath": executable, **initialized, **options}
            except OSError as error:
                raise ConnectionError(
                    f"无法启动 {adapter.name}，请检查程序路径及 CLI 安装。",
                    "program_start_failed",
                ) from error
            finally:
                await self.cleanup_probe(adapter, process)
        identity = [adapter.id, executable, str(adapter.home()), self.workspace]
        # 主动删除配置后重新建立检测记录；普通重试始终复用同一会话。
        deleted_revision = self.store.deleted_connections().get(adapter.id, 0)
        if deleted_revision:
            identity.append(str(deleted_revision))
        key = hashlib.sha256("\0".join(identity).encode()).hexdigest()
        if getattr(request, "resetProbe", False):
            self.store.reset_probe(key)
        record = self.store.probe(key)
        if record and not record["session_id"]:
            raise ConnectionError(
                "上次创建检测会话时连接中断，无法确认是否成功。请确认后重建检测会话。",
                "probe_uncertain",
            )
        process = adapter.process(executable, self.workspace)
        sid = None
        attached = False
        try:
            initialized = await adapter.start(process)
            initialized["capabilities"] = adapter.public_capabilities(
                initialized.get("capabilities", {})
            )
            if record:
                sid = record["session_id"]
                try:
                    session = await adapter.resume(process, sid, self.workspace)
                except ConnectionError as error:
                    if error.code == "session_busy":
                        raise ConnectionError(
                            f"连接测试会话正被其他 {adapter.name} 客户端占用。请关闭其中的连接测试会话后重新检测。",
                            "probe_busy",
                        ) from error
                    if error.code != "session_missing":
                        raise
                    raise ConnectionError(
                        "未找到原来的连接测试会话，未创建新会话。可确认后重建连接测试会话；正式对话记录仍保留。",
                        "probe_resume_failed",
                    ) from error
            else:
                # 先保存未知结果，超时或进程中断后不能盲目再建一个会话。
                self.store.save_probe(key, None)
                session = await adapter.new_session(
                    process, self.workspace, request.model
                )
                sid = session.id
                self.store.save_probe(key, sid)
                # 先保存原生编号，再读取补充选项；读取失败后仍能恢复同一会话。
                session = await adapter.inspect_session(process, session)
            attached = True
            await adapter.label_probe(process, sid)
            options = session.options
            if not options["models"]:
                raise ConnectionError(
                    "Harness 未返回可选模型，请先在 Harness 中配置模型服务。",
                    "models_missing",
                )
            if request.model:
                if request.model not in {m["value"] for m in options["models"]}:
                    raise ConnectionError(
                        "所选模型已不在可用列表中，请重新选择。", "model_missing"
                    )
                options = await adapter.select_model(
                    process, sid, request.model, session
                )
            return {"executablePath": executable, **initialized, **options}
        except OSError as error:
            raise ConnectionError(
                f"无法启动 {adapter.name}，请检查程序路径及 CLI 安装。",
                "program_start_failed",
            ) from error
        finally:
            await self.cleanup_probe(adapter, process, sid if attached else None)

    async def cleanup_probe(self, adapter, process, sid=None):
        async def cleanup():
            try:
                if sid:
                    try:
                        async with asyncio.timeout(2):
                            await adapter.release_probe(process, sid)
                    except (ConnectionError, TimeoutError):
                        logger.warning(
                            "Failed to release a Harness connection-test viewer."
                        )
            finally:
                await process.close()

        # 超时和 HTTP 取消也必须关闭本次检测创建的进程，不能留下占用会话的进程。
        task = asyncio.create_task(cleanup())
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            await task
            raise

    async def runtime(self, adapter, executable):
        async with self.lock:
            existing = self.runtimes.get(adapter.id)
            identity = (executable, str(adapter.home()))
            if existing and existing[0] == identity and adapter.is_running(existing[1]):
                return existing[1]
            await self.close_connection(adapter.id)
            self.loaded[adapter.id] = set()
            process = adapter.process(
                executable,
                self.workspace,
                lambda params: self.update(params, adapter.id),
                lambda params: self.permission(params, adapter.id),
            )
            try:
                self.runtime_info[adapter.id] = await adapter.start(process)
            except BaseException:
                await process.close()
                raise
            self.runtimes[adapter.id] = (identity, process)
            return process

    async def stop_probe(self, ident):
        task = self.probe_tasks.get(ident)
        if task and task is not asyncio.current_task():
            self.probe_cancellations.add(ident)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def close_connection(self, ident):
        existing = self.runtimes.get(ident)
        if existing:
            adapter = self.registry.connection(ident)
            # 释放本应用已恢复的会话，再关闭进程；不能只等应用退出。
            try:
                async with asyncio.timeout(3):
                    await asyncio.gather(
                        *(
                            adapter.release_session(existing[1], sid)
                            for sid in self.loaded.get(ident, set())
                        ),
                        return_exceptions=True,
                    )
            except TimeoutError:
                logger.warning(
                    "Timed out while releasing Harness sessions: connection=%s", ident
                )
            await existing[1].close()
            if self.runtimes.get(ident) is existing:
                self.runtimes.pop(ident, None)
        self.loaded.pop(ident, None)
        self.runtime_info.pop(ident, None)

    async def close(self):
        for ident in list(self.probe_tasks):
            await self.stop_probe(ident)
        for ident in list(self.runtimes):
            await self.close_connection(ident)
