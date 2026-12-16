import asyncio
import logging
import os
import sqlite3
from contextlib import asynccontextmanager
from copy import deepcopy
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request, WebSocket
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles

from .acp import ConnectionError
from .backups import (
    Backups,
    Maintenance,
    MaintenanceMiddleware,
    file_io,
)
from .backups import (
    router as backup_router,
)
from .chat_files import ChatFiles
from .chat_files import router as chat_files_router
from .conversation_queue import ConversationQueue
from .data_cleanup import DataLease, inspect_cleanup, remove_user_data
from .data_location import DataLocation
from .data_upgrade import DataUpgrade
from .diagnostics import DiagnosticLog
from .diagnostics import router as diagnostics_router
from .file_exports import EXPORT_TYPES
from .file_exports import router as file_exports_router
from .initial_assets import install_initial_note_images
from .material_converter import MaterialError
from .material_routes import router as material_router
from .materials import Materials
from .metadata import SCHEMA
from .models import (
    ConnectionConfig,
    ConnectionDelete,
    ConnectionState,
    DefaultConnection,
    DetectRequest,
    PermissionDecision,
    PreferenceChange,
    SessionRename,
    TurnRequest,
)
from .note_images import chat_images_router
from .note_images import router as note_images_router
from .output_paths import OutputPaths
from .path_routes import router as path_router
from .pdf_export import router as pdf_export_router
from .record_migration import AI_DATABASE_VERSION
from .service import AiService
from .store import Store
from .study_time import router as study_router
from .translation import Translations
from .translation import router as translation_router
from .user_data import UserData, UserDataError, migrate_uploads
from .user_routes import router as user_router
from .window_access import edit_conversation

ROOT = Path(__file__).resolve().parents[4]


class DesktopWebFiles(StaticFiles):
    def file_response(self, full_path, stat_result, scope, status_code=200):
        if Path(full_path).name == "index.html":
            # 同一端口会服务不同安装版本，入口 HTML 必须来自当前安装包。
            return FileResponse(
                full_path,
                stat_result=stat_result,
                status_code=status_code,
                headers={"Cache-Control": "no-store"},
            )
        return super().file_response(full_path, stat_result, scope, status_code)


def create_app(
    directory=None,
    registry=None,
    allowed_origins=None,
    materials_directory=None,
    user_directory=None,
    web_directory=None,
    startup_progress=None,
    startup_failure=None,
):
    configured_root = user_directory or os.environ.get("SOLVEMATE_USER_DIR")
    directory = Path(
        directory
        or os.environ.get(
            "SOLVEMATE_LOCAL_DATA", Path(configured_root or ROOT / "user") / "ai"
        )
    )
    origins = set(
        allowed_origins
        or os.environ.get(
            "SOLVEMATE_LOCAL_ORIGINS",
            "http://127.0.0.1:4173,http://localhost:4173,http://127.0.0.1:5173,http://localhost:5173",
        ).split(",")
    )

    default_root = Path(configured_root or directory.parent)
    uploads_override = materials_directory or os.environ.get("SOLVEMATE_MATERIALS_DIR")
    default_uploads = Path(uploads_override or default_root / "uploads")
    configurable = (
        directory.resolve() == (default_root / "ai").resolve()
        and default_uploads.resolve() == (default_root / "uploads").resolve()
    )
    maintenance = Maintenance()

    @asynccontextmanager
    async def lifespan(app):
        location = DataLocation(default_root, configurable)
        app.state.data_location = location
        app.state.pdf_export_lock = asyncio.Lock()
        app.state.maintenance = maintenance
        app.state.ai = app.state.materials = app.state.user = None
        app.state.backups = None
        app.state.data_lease = None
        app.state.upgrade = DataUpgrade(location.current)

        async def close_resources():
            upgrade = app.state.upgrade
            if upgrade.task and not upgrade.task.done():
                await asyncio.gather(upgrade.task, return_exceptions=True)
            if app.state.materials is not None:
                await app.state.materials.close()
                app.state.materials = None
            if app.state.ai is not None:
                await app.state.ai.close()
                app.state.ai.store.close()
                app.state.ai = None
            if app.state.user is not None:
                await app.state.user.access.disconnect_all()
                app.state.user.close()
                app.state.user = None

        def open_directory(root):
            nonlocal user_root, ai_directory, uploads
            app.state.diagnostics = DiagnosticLog(root)
            root.mkdir(parents=True, exist_ok=True)
            app.state.data_lease = DataLease(root)
            app.state.upgrade = DataUpgrade(root)
            user_root = root
            ai_directory = root / "ai" if configurable else directory
            uploads = root / "uploads" if configurable else default_uploads
            app.state.backups = Backups(
                root, ai_directory, uploads, lease=app.state.data_lease
            )
            if not uploads_override:
                migrate_uploads(root)
            try:
                open_resources()
            except (ValueError, OSError, sqlite3.Error, UserDataError) as error:
                app.state.diagnostics.record(
                    "open_data_directory",
                    "startup_failed",
                    errorType=type(error).__name__,
                )
                raise

        user_root, ai_directory, uploads = location.current, directory, default_uploads

        def open_resources():
            # 恢复与正常启动共用资源创建，路由始终读取当前服务对象。
            app.state.user = UserData(
                user_root,
                note_images_directory=uploads / "note-images",
                workspace_directory=ai_directory / "workspace",
            )
            app.state.note_images_directory = uploads / "note-images"
            if not app.state.user.is_initialized():
                install_initial_note_images(app.state.note_images_directory)
            app.state.chat_images_directory = uploads / "chat-images"
            app.state.chat_files = ChatFiles(uploads / "chat-files")
            app.state.materials = Materials(
                uploads,
                subject_check=app.state.user.require_subject,
                user=app.state.user,
                diagnostics=app.state.diagnostics,
            )
            app.state.ai = AiService(
                Store(ai_directory, defer_recovery=True),
                registry=registry,
                diagnostics=app.state.diagnostics,
                prepare_reference=app.state.materials.prepare_reference,
                chat_images_directory=app.state.chat_images_directory,
                chat_files=app.state.chat_files,
                user_records=app.state.user.records,
            )
            app.state.output_paths = OutputPaths(app.state.user, app.state.ai.workspace)
            app.state.ai.output_paths = app.state.output_paths
            app.state.conversation_queue = ConversationQueue(
                app.state.user, app.state.ai
            )
            app.state.ai.on_turn_finished = app.state.conversation_queue.completed
            app.state.ai.on_turn_checkpoint = app.state.conversation_queue.checkpoint
            app.state.upgrade.required = (
                app.state.user.needs_upgrade()
                or app.state.ai.store.db.execute("PRAGMA user_version").fetchone()[0]
                < AI_DATABASE_VERSION
            )
            if not app.state.upgrade.required:
                activate_resources()

        def activate_resources():
            app.state.ai.recover_turns()
            app.state.conversation_queue.recover()

        app.state.open_resources = open_resources
        app.state.close_resources = close_resources
        app.state.activate_resources = activate_resources

        async def close_directory():
            await close_resources()
            if app.state.backups is not None:
                app.state.backups.close()
                app.state.backups = None
            if app.state.data_lease is not None:
                app.state.data_lease.close()
                app.state.data_lease = None

        def cleanup_plan():
            plan = inspect_cleanup(location.default)
            if (
                not configurable
                or plan["directory"] != str(location.current)
                or plan["storeId"] != app.state.user.store_id
            ):
                return {**plan, "storeId": None}
            return plan

        async def clean_directory(directory, store_id):
            async with maintenance.exclusive():
                if cleanup_plan() != {"directory": directory, "storeId": store_id}:
                    raise UserDataError("用户数据目录已变化或不可用，请重新确认。")
                app.state.backups.assert_idle(app, "删除用户数据")
                if app.state.backups.working:
                    raise UserDataError(
                        "正在备份用户数据，请完成后重试。", "data_busy", 409
                    )
                root = location.current
                try:
                    await close_directory()
                except (OSError, sqlite3.Error) as error:
                    maintenance.unavailable = (
                        "无法关闭用户数据目录，请重启本机服务后再试。"
                    )
                    raise UserDataError(
                        maintenance.unavailable, "data_directory_unavailable", 503
                    ) from error
                try:
                    await file_io(
                        remove_user_data, location.default, directory, store_id
                    )
                    location.pending = None
                    location.error = ""
                finally:
                    try:
                        open_directory(root)
                    except (OSError, ValueError, sqlite3.Error, UserDataError) as error:
                        maintenance.unavailable = (
                            "无法重新打开用户数据目录，请检查目录后重启本机服务。"
                        )
                        raise UserDataError(
                            maintenance.unavailable, "data_directory_unavailable", 503
                        ) from error

        app.state.cleanup_plan = cleanup_plan
        app.state.clean_directory = clean_directory

        try:
            if location.pending:
                try:
                    target = location.prepare(startup_progress)
                    open_directory(target)
                    app.state.user.state(allow_legacy=True)
                    location.write(target)
                except (OSError, ValueError, sqlite3.Error, UserDataError) as error:
                    await close_directory()
                    location.failed(error)
            if app.state.user is None:
                open_directory(location.current)
            yield
        except (OSError, ValueError, sqlite3.Error, UserDataError) as error:
            if startup_failure:
                startup_failure(error, user_root)
            raise
        finally:
            await close_directory()

    app = FastAPI(title="SolveMate Local", lifespan=lifespan)
    app.include_router(backup_router)

    app.include_router(material_router)
    app.include_router(user_router)
    app.include_router(path_router)
    app.include_router(note_images_router)
    app.include_router(chat_images_router)
    app.include_router(chat_files_router)
    app.include_router(study_router)
    app.include_router(diagnostics_router)
    app.include_router(pdf_export_router)
    app.include_router(file_exports_router)
    app.state.translations = Translations()
    app.include_router(translation_router)

    def record_failure(request, code, error):
        route = request.scope.get("route")
        fields = getattr(error, "diagnostic_fields", {}).copy()
        if route is not None:
            fields["route"] = route.path
            fields["method"] = request.method
        if isinstance(error, OSError) and error.errno is not None:
            fields["errno"] = error.errno
        if getattr(error, "sqlite_errorname", None):
            fields["sqliteError"] = error.sqlite_errorname
        app.state.diagnostics.record(
            getattr(route, "name", "request"),
            code,
            errorType=type(error).__name__,
            **fields,
        )

    @app.exception_handler(UserDataError)
    async def user_error(request, error):
        if (
            request.url.path.startswith(
                (
                    "/local-api/v1/user/paths",
                    "/local-api/v1/user/open",
                    "/local-api/v1/user/chat-files",
                )
            )
            or error.status >= 500
            or error.code in {"study_duration_exceeded", "record_upgrade_failed"}
            or (request.method == "GET" and error.code == "invalid_user_data")
        ):
            record_failure(request, error.code, error)
        return JSONResponse(
            {"detail": str(error), "code": error.code}, status_code=error.status
        )

    async def storage_failure(request, error):
        record_failure(request, "local_storage_failed", error)
        logging.getLogger(__name__).error(
            "Local storage operation failed: %s", type(error).__name__
        )
        return JSONResponse(
            {
                "detail": "本机数据读写失败，请检查磁盘空间、目录权限或数据库占用后重试。原有记录和文件已保留。",
                "code": "local_storage_failed",
            },
            status_code=503,
        )

    app.add_exception_handler(OSError, storage_failure)
    app.add_exception_handler(sqlite3.Error, storage_failure)

    @app.exception_handler(MaterialError)
    async def material_error(request, error):
        if error.status >= 500:
            record_failure(request, error.code, error)
        return JSONResponse(
            {"detail": str(error), "code": error.code}, status_code=error.status
        )

    @app.websocket("/local-api/v1/user/window")
    async def window(socket: WebSocket):
        host = urlsplit("http://" + socket.headers.get("host", "")).hostname
        user = app.state.user
        if (
            host not in {"127.0.0.1", "localhost", "testserver"}
            or socket.headers.get("origin") not in origins
            or user is None
            or app.state.upgrade.required
        ):
            await socket.close()
            return
        await user.access.serve(socket, user.store_id)

    @app.middleware("http")
    async def local_browser_boundary(request: Request, call_next):
        # 同源代理保留网页 Origin；拒绝其他站点通过浏览器调用本机 AI。
        host = urlsplit("http://" + request.headers.get("host", "")).hostname
        if host not in {"127.0.0.1", "localhost", "testserver"}:
            return JSONResponse(
                {"detail": "不允许的本机服务地址。", "code": "host_denied"},
                status_code=403,
            )
        origin = request.headers.get("origin")
        if origin and origin not in origins:
            return JSONResponse(
                {"detail": "不允许该网页访问本机 AI 服务。", "code": "origin_denied"},
                status_code=403,
            )
        if request.method not in {"GET", "HEAD"}:
            if (
                request.url.path.startswith("/local-api/v1/user/")
                and request.url.path != "/local-api/v1/user/backups/inspect"
            ):
                length = request.headers.get("content-length", "0")
                if not length.isdigit() or int(length) > 128 * 1024 * 1024:
                    return JSONResponse(
                        {
                            "detail": "单次保存或迁移超过 128 MiB，本次操作未执行，原有数据已保留。"
                        },
                        status_code=413,
                    )
            if (
                origin not in origins
                or request.headers.get("x-solvemate-client") != "web"
            ):
                return JSONResponse(
                    {"detail": "请求缺少本机网页访问凭据。", "code": "client_required"},
                    status_code=403,
                )
            upload = request.method == "POST" and request.url.path in {
                "/local-api/v1/materials",
                "/local-api/v1/materials/images",
                "/local-api/v1/user/note-images",
                "/local-api/v1/user/chat-images",
                "/local-api/v1/user/chat-files",
                "/local-api/v1/user/backups/inspect",
            }
            if (
                request.method == "POST"
                and request.url.path == "/local-api/v1/user/exports/save"
            ):
                expected_types = EXPORT_TYPES.values()
            else:
                expected_types = {
                    "application/octet-stream" if upload else "application/json"
                }
            if (
                request.headers.get("content-type", "").split(";")[0]
                not in expected_types
            ):
                return JSONResponse(
                    {"detail": "请求内容格式不符合接口要求。"}, status_code=415
                )
        elif (
            request.url.path.startswith("/local-api/")
            and request.headers.get("x-solvemate-client") != "web"
        ):
            return JSONResponse(
                {"detail": "请求缺少客户端标识。", "code": "client_required"},
                status_code=403,
            )
        try:
            if (
                request.app.state.upgrade.required
                and request.url.path.startswith("/local-api/")
                and (
                    request.method not in {"GET", "HEAD"}
                    or request.url.path.startswith(
                        (
                            "/local-api/v1/turns/",
                            "/local-api/v1/conversations/",
                            "/local-api/v1/user/send-queue/",
                        )
                    )
                    or request.url.path.endswith("/records")
                )
                and request.url.path
                not in {
                    "/local-api/v1/user/state/upgrade",
                    "/local-api/v1/user/diagnostics",
                }
                and not request.url.path.startswith("/local-api/v1/user/backups")
            ):
                return JSONResponse(
                    {"detail": "请先更新用户数据。", "code": "record_upgrade_required"},
                    status_code=409,
                )
            return await call_next(request)
        except Exception as error:
            record_failure(request, "unexpected_error", error)
            raise

    @app.exception_handler(ConnectionError)
    async def connection_error(request, error):
        if request.scope["route"].name == "detect":
            record_failure(request, error.code, error)
        status = (
            409
            if error.code
            in {
                "connection_busy",
                "conversation_busy",
                "request_conflict",
                "configuration_conflict",
                "conversation_mismatch",
            }
            else 422
        )
        return JSONResponse(
            {"detail": str(error), "code": error.code}, status_code=status
        )

    @app.get("/healthz")
    async def health():
        return {"status": "ok", "service": "solvemate-local"}

    @app.get("/local-api/v1/settings")
    async def settings(request: Request):
        return request.app.state.ai.settings()

    @app.post("/local-api/v1/detect")
    async def detect(body: DetectRequest, request: Request):
        return await request.app.state.ai.probe(body)

    @app.put("/local-api/v1/settings")
    async def save_settings(body: ConnectionConfig, request: Request):
        return await request.app.state.ai.save_settings(body)

    @app.delete("/local-api/v1/settings")
    async def disable_settings(body: PreferenceChange, request: Request):
        return await request.app.state.ai.disable(body.expectedRevision)

    @app.patch("/local-api/v1/connections/{ident}")
    async def connection_state(ident: str, body: ConnectionState, request: Request):
        return await request.app.state.ai.set_connection_state(
            ident, body.enabled, body.expectedRevision
        )

    @app.put("/local-api/v1/default-connection")
    async def default_connection(body: DefaultConnection, request: Request):
        return await request.app.state.ai.set_default(
            body.connectionId, body.expectedRevision, body.modelId
        )

    @app.delete("/local-api/v1/connections/{ident}")
    async def delete_connection(ident: str, body: ConnectionDelete, request: Request):
        return await request.app.state.ai.delete_connection(
            ident, body.expectedRevision, body.expectedPreferencesRevision
        )

    @app.put("/local-api/v1/conversations/{ident}/native-title")
    async def rename_session(ident: str, body: SessionRename, request: Request):
        with edit_conversation(request, ident):
            return await request.app.state.ai.rename_session(ident, body)

    @app.post("/local-api/v1/turns", status_code=202)
    async def start_turn(body: TurnRequest, request: Request):
        with edit_conversation(request, body.conversationId):
            return request.app.state.ai.create_turn(body)

    @app.get("/local-api/v1/turns/{ident}")
    async def get_turn(ident: str, request: Request):
        turn = request.app.state.ai.observe_turn(ident)
        if not turn:
            raise HTTPException(404, "没有找到这次提问。")
        return request.app.state.ai.public_turn(turn)

    @app.get("/local-api/v1/turns/{ident}/events")
    async def turn_events(ident: str, request: Request):
        service = request.app.state.ai
        if not service.store.turn(ident):
            raise HTTPException(404, "没有找到这次提问。")
        return StreamingResponse(
            service.stream(ident),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache, no-transform",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get("/local-api/v1/conversations/{ident}/turns")
    async def get_conversation(
        ident: str, request: Request, recheck: str | None = None
    ):
        service = request.app.state.ai
        turns = service.store.conversation_turns(ident)
        for index, turn in enumerate(turns):
            if turn["status"] == "running" or turn["id"] == recheck:
                turns[index] = service.observe_turn(
                    turn["id"], recheck=turn["id"] == recheck
                )
        return [service.public_turn(turn) for turn in turns]

    @app.post("/local-api/v1/turns/{ident}/cancel")
    async def cancel(ident: str, request: Request):
        turn = request.app.state.ai.store.current_turn(ident)
        if not turn:
            raise HTTPException(404, "没有找到这次提问。")
        with edit_conversation(request, turn["conversationId"]):
            if turn["status"] == "running":
                request.app.state.ai.require_local_control(ident)
                request.app.state.conversation_queue.pause(turn["conversationId"])
            return await request.app.state.ai.cancel(ident)

    @app.post("/local-api/v1/turns/{ident}/permission")
    async def permission(ident: str, body: PermissionDecision, request: Request):
        turn = request.app.state.ai.store.turn(ident)
        if not turn:
            raise HTTPException(404, "没有找到这次提问。")
        with edit_conversation(request, turn["conversationId"]):
            request.app.state.ai.decide(ident, body.requestId, body.optionId)
        return {"status": "accepted"}

    original_openapi = app.openapi

    def metadata_openapi():
        document = original_openapi()

        def convert(value):
            if isinstance(value, dict):
                return {key: convert(item) for key, item in value.items()}
            if isinstance(value, list):
                return [convert(item) for item in value]
            return (
                value.replace("#/$defs/", "#/components/schemas/")
                if isinstance(value, str)
                else value
            )

        document.setdefault("components", {}).setdefault("schemas", {}).update(
            convert(deepcopy(SCHEMA["$defs"]))
        )
        model = document["components"]["schemas"].get("TurnRequest", {})
        for name, target in [
            ("conversationSnapshot", "ConversationMetadata"),
            ("client", "ClientRuntime"),
        ]:
            if name in model.get("properties", {}):
                model["properties"][name] = {
                    "anyOf": [
                        {"$ref": f"#/components/schemas/{target}"},
                        {"type": "null"},
                    ]
                }
        for path, operations in document.get("paths", {}).items():
            for method, operation in operations.items():
                if not isinstance(operation, dict) or "responses" not in operation:
                    continue
                target = (
                    "AiSettings"
                    if path.endswith(("/settings", "/default-connection"))
                    or "/connections/" in path
                    else "Detection"
                    if path.endswith("/detect")
                    else "AiTurn"
                    if "/turns" in path
                    and not path.endswith(("/events", "/permission"))
                    else None
                )
                if not target:
                    continue
                schema = {"$ref": f"#/components/schemas/{target}"}
                if path.endswith("/turns") and method == "get":
                    schema = {"type": "array", "items": schema}
                for code, response in operation["responses"].items():
                    if code.startswith("2"):
                        response.setdefault("content", {})["application/json"] = {
                            "schema": schema
                        }
        return document

    app.add_middleware(MaintenanceMiddleware, maintenance=maintenance)
    app.openapi = metadata_openapi
    web_root = web_directory or os.environ.get("SOLVEMATE_WEB_DIR")
    if web_root:
        # 安装版由本机服务提供现有网页，保证页面和接口使用同一来源。
        app.mount(
            "/",
            DesktopWebFiles(directory=Path(web_root), html=True, check_dir=True),
            name="web",
        )
    return app
