"""应用记录、课程包及浏览器迁移；数据库事务决定正式版本，原备份不删除。"""

import base64
import hashlib
import io
import json
import logging
import math
import os
import re
import shutil
import sqlite3
import tempfile
import threading
import uuid
import zipfile
from collections import Counter
from contextlib import ExitStack, closing, contextmanager
from pathlib import Path

from jsonschema import Draft202012Validator
from referencing import Registry, Resource

from .application_records import (
    DATABASE_VERSION,
    LISTS,
    MAPS,
    ORDERED,
    RECORD_MARKER,
    ApplicationRecords,
    partition,
)
from .metadata import APP_SCHEMA, SCHEMA, validate_metadata
from .question_retirement import (
    clean_links,
    finish_file_retirement,
    prepare_file_retirement,
    retire_database,
    retirement_ids,
)
from .record_migration import (
    AI_DATABASE_VERSION,
    LEGACY_RECORD_FORMATS,
    RECORD_FORMAT,
    research_rows,
    upgrade_records,
    upgrade_research_rows,
)

logger = logging.getLogger(__name__)

MAX_ROBOTS = json.loads(
    Path(__file__)
    .with_name("schemas")
    .joinpath("robot-limits.json")
    .read_text(encoding="utf-8")
)["maxCount"]
CONVERSATION_LIMITS = json.loads(
    Path(__file__)
    .with_name("schemas")
    .joinpath("conversation-limits.json")
    .read_text(encoding="utf-8")
)
VALIDATOR = Draft202012Validator(
    APP_SCHEMA,
    registry=Registry().with_resource(SCHEMA["$id"], Resource.from_contents(SCHEMA)),
)


class UserDataError(Exception):
    def __init__(self, message, code="invalid_user_data", status=422):
        super().__init__(message)
        self.code, self.status = code, status


def encoded(value):
    return json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    )


def validate_data(value):
    # 旧社区归属仅用于迁移；正式记录不再保存该字段。
    checked = (
        {key: item for key, item in value.items() if key != "officialMaterials"}
        if isinstance(value, dict)
        else value
    )
    if next(VALIDATOR.iter_errors(checked), None):
        raise UserDataError("用户数据格式不正确，原有数据已保留。")
    skill_ids = [
        skill["id"] for skill in value.get("questionResearch", {}).get("skills", [])
    ]
    if len(set(skill_ids)) != len(skill_ids):
        raise UserDataError("教研技能包含重复编号。")
    for key in ("robots", "conversations", "subjects", "officialMaterials"):
        ids = [item["id"] for item in value.get(key, [])]
        if len(set(ids)) != len(ids):
            raise UserDataError("用户数据包含重复编号。")
    if value["defaultRobotId"] is not None and value["defaultRobotId"] not in {
        r["id"] for r in value["robots"]
    }:
        raise UserDataError("默认机器人不存在。")
    for conversation in value["conversations"]:
        fields = SCHEMA["$defs"]["ConversationMetadata"]["properties"]
        if (
            set(conversation)
            - set(fields)
            - {"binding", "bindings", "turns", "messages", "example"}
        ):
            raise UserDataError("对话记录包含不支持的字段，原有记录已保留。")
        try:
            validate_metadata(
                "ConversationMetadata",
                {key: conversation[key] for key in fields if key in conversation},
            )
        except ValueError as error:
            raise UserDataError("对话元数据未通过校验，原有记录已保留。") from error
        if conversation.get("bindings") is not None and conversation["binding"]:
            raise UserDataError("对话同时包含两份会话关联，原记录已保留。")
        bindings = conversation.get(
            "bindings", [conversation["binding"]] if conversation["binding"] else []
        )
        if (
            "bindings" not in conversation
            and conversation["binding"]
            and conversation["binding"]["connectionId"]
            != conversation["aiConfig"]["connectionId"]
        ):
            raise UserDataError("对话与第三方会话的关联不一致。")
        if len({item["connectionId"] for item in bindings}) != len(bindings):
            raise UserDataError("对话包含重复的服务会话关联。")
        if any(binding["conversationId"] != conversation["id"] for binding in bindings):
            raise UserDataError("对话与第三方会话的关联不一致。")
    library = value.get("noteLibrary")
    if library:
        for key in ("notebooks", "notes", "customTags"):
            ids = [item["id"] for item in library[key]]
            if len(set(ids)) != len(ids):
                raise UserDataError("笔记记录包含重复编号。")
        books = {item["id"] for item in library["notebooks"]}
        tags = {item["id"] for item in library["customTags"]}
        for note in library["notes"]:
            if (
                note["createdAt"] is not None
                and note["updatedAt"] is not None
                and note["updatedAt"] < note["createdAt"]
            ):
                raise UserDataError("笔记更新时间早于创建时间，原记录已保留。")
            if note["notebookId"] not in books or any(
                not tag.startswith("subject:") and tag not in tags
                for tag in note["tagIds"]
            ):
                raise UserDataError("笔记本或标签的关联不完整。")


def atomic_write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, name = tempfile.mkstemp(prefix=".pending-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def migrate_uploads(root):
    """保留旧目录；完整复制校验后原子启用新目录，中断不会留下半套 uploads。"""
    old, target = root / "materials", root / "uploads"
    receipt = root / "backups" / "uploads-migration.json"
    if not old.exists() or receipt.exists():
        return target

    def verify(destination):
        for path in old.rglob("*"):
            if path.is_file():
                copied = destination / path.relative_to(old)
                with path.open("rb") as source, copied.open("rb") as output:
                    if (
                        hashlib.file_digest(source, "sha256").digest()
                        != hashlib.file_digest(output, "sha256").digest()
                    ):
                        raise OSError("Uploaded material copy verification failed.")

    def complete():
        atomic_write(
            receipt, b'{"source":"materials","target":"uploads","verified":true}\n'
        )

    if target.exists():
        # 文件已启用但回执尚未写入时，重启仍能校验并完成，不直接覆盖已有目录。
        try:
            verify(target)
        except OSError as error:
            raise UserDataError(
                "materials 和 uploads 同时存在且内容不一致，请保留两份目录并核对后再启动。"
            ) from error
        complete()
        return target
    stage = Path(tempfile.mkdtemp(prefix=".uploads-migration-", dir=root))
    try:
        shutil.copytree(old, stage, dirs_exist_ok=True)
        verify(stage)
        os.replace(stage, target)
        complete()
    finally:
        if stage.exists():
            shutil.rmtree(stage)
    return target


class UserData:
    def __init__(self, root, *, note_images_directory=None, workspace_directory=None):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(self.root / "app.sqlite3", check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        if self.db.execute("PRAGMA user_version").fetchone()[0] > DATABASE_VERSION:
            self.db.close()
            raise UserDataError(
                "用户数据由较新版本创建，请使用对应版本打开，原有数据已保留。"
            )
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript("""
          CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL, revision INTEGER NOT NULL);
          CREATE TABLE IF NOT EXISTS metadata (id TEXT PRIMARY KEY, value TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS versions (course TEXT NOT NULL, version TEXT NOT NULL, manifest TEXT NOT NULL, installed REAL NOT NULL, PRIMARY KEY(course,version));
          CREATE TABLE IF NOT EXISTS heads (course TEXT PRIMARY KEY, version TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS study_days (day TEXT PRIMARY KEY, intervals TEXT NOT NULL, milliseconds INTEGER NOT NULL);
        """)
        self.records = ApplicationRecords(self.db)
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            self.records.create()
            if self.db.execute("PRAGMA user_version").fetchone()[0] == 0:
                self.db.execute("PRAGMA user_version=1")
            self.db.execute(
                "INSERT OR IGNORE INTO metadata VALUES ('storeId',?)",
                (str(uuid.uuid4()),),
            )
        from .builtin_content import BuiltinContent

        self.builtins = BuiltinContent(
            note_images_directory or self.root / "uploads/note-images",
            workspace_directory or self.root / "ai/workspace",
        )
        self.store_id = self.db.execute(
            "SELECT value FROM metadata WHERE id='storeId'"
        ).fetchone()[0]
        from .discovery_entries import DiscoveryEntries
        from .discovery_favorites import DiscoveryFavorites
        from .window_access import WindowAccess

        self.access = WindowAccess(self.root)
        self.discovery = DiscoveryEntries(self)
        self.discovery_favorites = DiscoveryFavorites(self)

    def close(self):
        self.access.close()
        self.db.close()

    def is_initialized(self):
        with self.lock:
            return (
                self.db.execute("SELECT 1 FROM state WHERE id=1").fetchone() is not None
            )

    def list_orders(self):
        prefix = "list-order:"
        with self.lock:
            orders = {
                row["id"][len(prefix) :]: json.loads(row["value"])
                for row in self.db.execute(
                    "SELECT id, value FROM metadata WHERE id LIKE 'list-order:%'"
                )
            }
        return {"storeId": self.store_id, "orders": orders}

    def save_list_order(self, scope, ids, expected, store_id):
        if store_id != self.store_id:
            raise UserDataError(
                "本机数据目录已变化，请重新拖动。", "revision_conflict", 409
            )
        if len(set(ids)) != len(ids):
            raise UserDataError("排序包含重复条目，请重新拖动。", "invalid_order")
        key = f"list-order:{scope}"
        value = encoded(ids)
        # 按列表比较和写入。另一窗口调整其他列表时可各自保存。
        with self.lock, self.db:
            if expected is None:
                written = self.db.execute(
                    "INSERT OR IGNORE INTO metadata VALUES (?, ?)", (key, value)
                )
            else:
                written = self.db.execute(
                    "UPDATE metadata SET value=? WHERE id=? AND value=?",
                    (value, key, encoded(expected)),
                )
            if written.rowcount != 1:
                current = self.db.execute(
                    "SELECT value FROM metadata WHERE id=?", (key,)
                ).fetchone()
                if current is None or current["value"] != value:
                    raise UserDataError(
                        "另一窗口已调整顺序，请按最新顺序再拖动一次。",
                        "revision_conflict",
                        409,
                    )
        return {"storeId": self.store_id, "ids": ids}

    @contextmanager
    def read_transaction(self):
        with closing(sqlite3.connect(self.root / "app.sqlite3")) as connection:
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA query_only=ON")
            connection.execute("BEGIN")
            yield connection

    def _record(self, connection=None):
        db = connection if connection is not None else self.db
        row = db.execute("SELECT * FROM state WHERE id=1").fetchone()
        if not row:
            return None, None
        try:
            records = (
                self.records if connection is None else ApplicationRecords(connection)
            )
            value = records.load(row["value"])
            if not isinstance(value, dict):
                raise TypeError("Saved records are not an object.")
        except (ValueError, TypeError) as error:
            raise UserDataError("用户数据无法解析，原有数据已保留。") from error
        version = value.get("schemaVersion")
        if type(version) is int and version > RECORD_FORMAT:
            raise UserDataError(
                "本机数据由较新版本写入，请更新软件后再打开。",
                "record_format_newer",
                409,
            )
        return row, value

    def state(self, *, allow_legacy=False):
        with self.lock:
            return self._state(allow_legacy=allow_legacy)

    def state_snapshot(self):
        with self.read_transaction() as connection:
            return self._state(connection)

    def _state(self, connection=None, *, allow_legacy=False):
        row, value = self._record(connection)
        if row:
            version = value.get("schemaVersion")
            if version not in (*LEGACY_RECORD_FORMATS, RECORD_FORMAT):
                validate_data(value)
            upgraded = value
            if version == RECORD_FORMAT or (
                allow_legacy and version in LEGACY_RECORD_FORMATS
            ):
                upgraded = upgrade_records(value)
            if not allow_legacy and (
                version in LEGACY_RECORD_FORMATS
                or upgraded is not value
                or json.loads(row["value"]) != RECORD_MARKER
                or ApplicationRecords(
                    connection if connection is not None else self.db
                ).collection_root_changes()
            ):
                raise UserDataError(
                    "用户数据需要更新。", "record_upgrade_required", 409
                )
            value = upgraded
            validate_data(value)
        return {
            "storeId": self.store_id,
            "revision": row["revision"] if row else 0,
            "value": value,
        }

    def needs_upgrade(self):
        with self.lock:
            if self.db.execute(
                "SELECT 1 FROM metadata WHERE id='questionRetirementFiles'"
            ).fetchone():
                return True
            row = self.db.execute("SELECT value FROM state WHERE id=1").fetchone()
            if not row:
                return False
            try:
                value = json.loads(row[0])
            except ValueError:
                # 损坏的内容交给读取校验报告，不能误报为等待升级。
                return False
            if not isinstance(value, dict) or value.get("schemaVersion") not in (
                *LEGACY_RECORD_FORMATS,
                RECORD_FORMAT,
            ):
                return False
            if value != RECORD_MARKER:
                return True
            saved = self.records.load(row[0]) or {}
            # 同一格式也可能有待迁移的旧草稿；启动检查与实际读取采用同一规则。
            return (
                saved.get("schemaVersion") != RECORD_FORMAT
                or upgrade_records(saved) is not saved
                or bool(self.records.collection_root_changes())
                or self.builtins.pending(saved)
            )

    def upgrade(self, report=lambda _: None, ai_path=None):
        # 固定加锁顺序；两个数据库都通过校验后才提交，重复启动只处理尚未完成的部分。
        # 在写事务前保存数据库快照，失败恢复包含资料目录和队列，不能只备份页面 JSON。
        with self.lock:
            if self.needs_upgrade() or ai_path is not None:
                folder = self.root / "backups" / "before-question-retirement"
                folder.mkdir(parents=True, exist_ok=True)
                for source, name in (
                    (self.root / "app.sqlite3", "app.sqlite3"),
                    (ai_path, "ai.sqlite3"),
                ):
                    if (
                        source
                        and Path(source).exists()
                        and not (folder / name).exists()
                    ):
                        temporary = folder / f".{name}.{uuid.uuid4()}.tmp"
                        try:
                            with (
                                closing(sqlite3.connect(source)) as origin,
                                closing(sqlite3.connect(temporary)) as target,
                            ):
                                origin.backup(target)
                            try:
                                os.link(temporary, folder / name)
                            except FileExistsError:
                                pass  # 其他进程已发布完整快照，保留先完成的升级前备份。
                        finally:
                            temporary.unlink(missing_ok=True)
        with self.lock, ExitStack() as stack, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            report("checking")
            row, value = self._record()
            ai_db = (
                stack.enter_context(closing(sqlite3.connect(ai_path)))
                if ai_path
                else None
            )
            ai_pending = False
            if ai_db is not None:
                stack.enter_context(ai_db)
                ai_db.execute("BEGIN IMMEDIATE")
                ai_pending = (
                    ai_db.execute("PRAGMA user_version").fetchone()[0]
                    < AI_DATABASE_VERSION
                )
            upgrade_app = row is not None and json.loads(row["value"]) != RECORD_MARKER
            migrated = upgrade_records(value) if row is not None else None
            upgrades_records = (
                row is not None
                and not upgrade_app
                and (
                    migrated is not value
                    or bool(self.records.collection_root_changes())
                )
            )
            upgrades_builtins = migrated is not None and self.builtins.pending(migrated)
            if not (upgrade_app or upgrades_records or ai_pending or upgrades_builtins):
                finish_file_retirement(self.root, self.db)
                return
            pending_rows = (
                research_rows(self.db, "pending_questions")
                if upgrade_app or upgrades_records or ai_pending
                else []
            )
            turn_rows = research_rows(ai_db, "turns") if ai_pending else []
            report("backup")
            original = encoded(
                {
                    "appData": value
                    if upgrade_app or upgrades_records or upgrades_builtins
                    else None,
                    "pendingQuestions": pending_rows,
                    "aiTurns": turn_rows,
                }
            ).encode("utf-8")
            digest = hashlib.sha256(original).hexdigest()
            atomic_write(
                self.root
                / "backups"
                / f"before-records-v{RECORD_FORMAT}-{digest}.json",
                original,
            )
            report("converting")
            deleted = retirement_ids(value, self.db, ai_db)
            upgraded = (
                self.builtins.supplement(migrated) if upgrades_builtins else migrated
            )
            if upgraded is not None and deleted:
                upgraded = clean_links(upgraded, deleted)
                upgraded["conversations"] = [
                    c for c in upgraded["conversations"] if c["id"] not in deleted
                ]
            if upgraded is not None:
                validate_data(upgraded)
            pending = upgrade_research_rows(pending_rows, queue=True, deleted=deleted)
            turns = upgrade_research_rows(turn_rows, deleted=deleted)
            report("saving")
            prepare_file_retirement(self.root, self.db)
            retire_database(self.db, deleted)
            if ai_db is not None:
                retire_database(ai_db, deleted, ai=True)
            if (
                upgrade_app
                or upgrades_records
                or upgrades_builtins
                or (deleted and upgraded is not None)
            ):
                self.records.replace(upgraded, row["revision"] + 1)
                if pending:
                    self.db.executemany(
                        "UPDATE pending_questions SET value=? WHERE id=?", pending
                    )
            if ai_pending:
                if turns:
                    ai_db.executemany("UPDATE turns SET value=? WHERE id=?", turns)
                ai_db.execute(f"PRAGMA user_version={AI_DATABASE_VERSION}")
                ai_db.commit()
            self.db.commit()
            finish_file_retirement(self.root, self.db)

    def save(self, value, expected, *, window=None):
        from .material_locations import unify_locations

        if (
            value.get("schemaVersion") in LEGACY_RECORD_FORMATS
            or "officialMaterials" in value
        ):
            raise UserDataError(
                "页面版本已过期，请更新应用后重试。", "client_outdated", 409
            )
        value = unify_locations(value)
        if expected == 0:
            value = self.builtins.normalize_initial(value)
        validate_data(value)
        serialized = encoded(value)
        with self.lock, ExitStack() as access, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            current = self.state()
            if current["revision"] != expected:
                # 成功响应丢失后，相同请求可确认结果；其他修改仍必须通过版本检查。
                if (
                    current["revision"] == expected + 1
                    and encoded(current["value"]) == serialized
                ):
                    return current
                raise UserDataError(
                    "其他窗口已更新记录，本页更改尚未保存，请重新读取。",
                    "revision_conflict",
                    409,
                )
            if current["value"] is not None:
                from .window_access import object_key

                before, after = partition(current["value"]), partition(value)
                keys = {
                    object_key(*key)
                    for key in before.keys() | after.keys()
                    if before.get(key, (0, None))[1] != after.get(key, (0, None))[1]
                }
                access.enter_context(self.access.write(window, keys - {None}))
            self._validate_transition(current["value"] or {}, value)
            if current["value"] is None:
                self.builtins.prepare_assets(value)
            self.records.replace(value, expected + 1)
            return {"storeId": self.store_id, "revision": expected + 1, "value": value}

    def _validate_transition(self, previous_value, value):
        before = Counter(
            item["status"] for item in previous_value.get("conversations", [])
        )
        after = Counter(item["status"] for item in value["conversations"])
        if (
            after["active"] > CONVERSATION_LIMITS["active"]
            and after["active"] > before["active"]
        ):
            raise UserDataError(
                CONVERSATION_LIMITS["message"],
                "conversation_limit_reached",
                422,
            )
        previous_robots = previous_value.get("robots", [])
        if len(value["robots"]) > MAX_ROBOTS and len(value["robots"]) > len(
            previous_robots
        ):
            raise UserDataError(
                f"最多支持 {MAX_ROBOTS} 个机器人。", "robot_limit_reached", 422
            )
        previous = {robot["id"]: robot["name"].strip() for robot in previous_robots}
        names = Counter(robot["name"].strip() for robot in value["robots"])
        for robot in value["robots"]:
            name = robot["name"].strip()
            # 保留旧记录中的重名；新增或改名不能引入新的重名。
            if previous.get(robot["id"]) != name and names[name] > 1:
                raise UserDataError(
                    "命名重复，请重新命名。", "robot_name_duplicate", 422
                )
        self._remove_subject_materials(
            {
                subject["id"]
                for subject in value.get("subjects", [])
                if subject.get("deleted")
            }
        )

    def _remove_subject_materials(self, removed):
        if (
            removed
            and self.db.execute(
                "SELECT 1 FROM metadata WHERE id='unifiedMaterials'"
            ).fetchone()
        ):
            from .material_repository import MaterialRepository

            repository = MaterialRepository(self)
            for item in repository.list():
                if item["subjectId"] in removed and item.get("deletedAt") is None:
                    import time

                    item["deletedAt"] = int(time.time() * 1000)
                    repository.save(item)

    def save_records(
        self, store_id, changes, *, draft_write_id=None, consume_draft=None, stage=None
    ):
        """每个记录单独比对原值，互不相关的写入不争抢同一个版本号。"""
        seen = set()
        with self.lock, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            row = self.db.execute(
                "SELECT value,revision FROM state WHERE id=1"
            ).fetchone()
            if self.store_id != store_id:
                raise self._record_conflict()
            if not row or json.loads(row["value"]) != RECORD_MARKER:
                raise UserDataError(
                    "请先更新用户数据。", "record_upgrade_required", 409
                )
            if draft_write_id:
                if any(
                    item["kind"] != "drafts"
                    and (item["kind"], item["id"]) != ("root", "drafts")
                    for item in changes
                ):
                    raise UserDataError("草稿写入只能修改草稿。")
                if self.db.execute(
                    "SELECT 1 FROM submitted_draft_writes WHERE id=?", (draft_write_id,)
                ).fetchone():
                    return {
                        "storeId": self.store_id,
                        "revision": row["revision"],
                        "changes": [],
                    }
            if consume_draft:
                changes = [
                    change
                    for change in changes
                    if (change["kind"], change["id"])
                    != ("drafts", consume_draft["key"])
                ]
                draft_change = self.records.consume_draft(consume_draft)
                if draft_change:
                    changes.append(draft_change)
            orders = [item for item in changes if item["kind"] == "order"]
            changes = [item for item in changes if item["kind"] != "order"]
            chat_kinds = {"conversations", "messages", "turns", "drafts"}
            self._check_chat_changes(
                [item for item in changes if item["kind"] in chat_kinds]
            )
            other_changes = [item for item in changes if item["kind"] not in chat_kinds]
            changed = False
            applied = []
            order_groups = set()
            added = set()
            for change in changes:
                kind, owner, _ident = key = (
                    change["kind"],
                    change["owner"],
                    change["id"],
                )
                if (
                    kind not in LISTS
                    and kind not in MAPS
                    and kind not in {"root", "conversations", "messages", "turns"}
                    or bool(owner) != (kind in {"messages", "turns"})
                    or key in seen
                ):
                    raise UserDataError("记录类型或编号无效。")
                seen.add(key)
                current = self.records.entry(key)
                before, after = change["before"], change["after"]
                ordered = kind in ORDERED
                if ordered and before is None and after:
                    added.add(key)
                if ordered and (not before or not after):
                    order_groups.add((kind, owner))
                current_value = [current["value"]] if current else []
                if encoded(current_value) == encoded([after["value"]] if after else []):
                    applied.append({**change, "before": current, "after": current})
                    continue
                if encoded(current_value) != encoded(
                    [before["value"]] if before else []
                ):
                    raise self._record_conflict()
                if ordered and after:
                    position = (
                        current["position"]
                        if current
                        else self.records.next_position(
                            kind, owner, change.get("placement") == "first"
                        )
                    )
                    after = {**after, "position": position}
                self.records.put(key, after)
                applied.append({**change, "before": current, "after": after})
                if kind == "drafts":
                    if draft_write_id and change["after"]:
                        self.db.execute(
                            "INSERT OR REPLACE INTO draft_writers VALUES (?,?)",
                            (change["id"], draft_write_id),
                        )
                    else:
                        self.db.execute(
                            "DELETE FROM draft_writers WHERE draft=?", (change["id"],)
                        )
                changed = True
            for order in orders:
                group, moved = self._apply_record_order(order, added, seen)
                order_groups.add(group)
                changed = changed or moved
            # 调用方只需提交条目；空集合容器与条目在同一事务中落盘并返回。
            try:
                repairs = self.records.collection_root_changes()
            except ValueError as error:
                raise UserDataError("工作区记录格式不正确，原数据已保留。") from error
            for repair in repairs:
                key = ("root", "", repair["id"])
                requested = next(
                    (
                        item
                        for item in applied
                        if (item["kind"], item["owner"], item["id"]) == key
                    ),
                    None,
                )
                if requested and requested["after"] is None:
                    raise UserDataError("集合仍有条目，不能单独移除所属集合。")
                self.records.put(key, repair["after"])
                if requested:
                    requested["after"] = repair["after"]
                else:
                    applied.append(repair)
                other_changes.append(repair)
                changed = True
            self._check_workspace_changes(other_changes)
            if stage:
                stage()
            if changed:
                self.db.execute("UPDATE state SET revision=revision+1 WHERE id=1")
            return {
                "storeId": self.store_id,
                "revision": row["revision"] + changed,
                "changes": [
                    *applied,
                    *(
                        self.records.order_change(*group)
                        for group in sorted(order_groups)
                    ),
                ],
            }

    def _apply_record_order(self, change, added, seen):
        kind, owner = change["id"], change["owner"]
        key = ("order", owner, kind)
        if (
            kind not in ORDERED
            or bool(owner) != (kind in {"messages", "turns"})
            or key in seen
        ):
            raise UserDataError("列表顺序不正确。")
        seen.add(key)
        before, after = change["before"], change["after"]
        if (
            not before
            or not after
            or any(
                not isinstance(entry["value"], list)
                or not all(isinstance(item, str) for item in entry["value"])
                for entry in (before, after)
            )
        ):
            raise UserDataError("列表顺序不正确。")
        expected, ordered = before["value"], after["value"]
        current = self.records.order(kind, owner)
        if current != ordered:
            if (
                len(current) != len(ordered)
                or set(current) != set(ordered)
                or [item for item in current if (kind, owner, item) not in added]
                != expected
            ):
                raise self._record_conflict()
            self.records.apply_order(kind, owner, ordered)
        return (kind, owner), current != ordered

    def records_since(self, store_id, since):
        with self.read_transaction() as connection:
            row = connection.execute(
                "SELECT value,revision FROM state WHERE id=1"
            ).fetchone()
            changes = (
                ApplicationRecords(connection).changes_since(since, row[1])
                if (
                    row
                    and json.loads(row[0]) == RECORD_MARKER
                    and store_id == self.store_id
                )
                else None
            )
            return {
                "storeId": self.store_id,
                "revision": row[1] if row else 0,
                "changes": changes,
            }

    def _check_workspace_changes(self, changes):
        properties = APP_SCHEMA["properties"]
        robot_changes = []
        removed_subjects = set()
        for change in changes:
            kind, ident, after = change["kind"], change["id"], change["after"]
            path = (LISTS | MAPS).get(kind)
            if kind == "root":
                schema = properties.get(ident)
                if schema is None or (
                    after is None and ident in APP_SCHEMA["required"]
                ):
                    raise UserDataError("工作区记录字段无效。")
                if after is not None:
                    value = after["value"]
                    # 集合内容由各自的记录保存。根记录只登记字段和集合是否存在。
                    for children in (
                        LISTS | MAPS | {"conversations": ("conversations",)}
                    ).values():
                        if children[0] != ident:
                            continue
                        content = (
                            value
                            if len(children) == 1
                            else value.get(children[1])
                            if isinstance(value, dict)
                            else None
                        )
                        if content:
                            raise UserDataError("请按条目保存工作区集合。")
            else:
                root = properties[path[0]]
                collection_schema = (
                    root if len(path) == 1 else root["properties"][path[1]]
                )
                schema = collection_schema[
                    "items" if kind in LISTS else "additionalProperties"
                ]
                if after is not None:
                    parent = self.records.entry(("root", "", path[0]))
                    if not parent or (
                        len(path) == 2 and path[1] not in parent["value"]
                    ):
                        raise UserDataError("记录缺少所属集合。")
                    if kind in LISTS and after["value"].get("id") != ident:
                        raise UserDataError("记录编号不一致。")
            if after is not None and next(
                VALIDATOR.descend(after["value"], schema), None
            ):
                raise UserDataError("工作区记录格式不正确，原数据已保留。")
            if kind == "notes" and after:
                note = after["value"]
                if not self.records.entry(("notebooks", "", note["notebookId"])) or any(
                    not tag.startswith("subject:")
                    and not self.records.entry(("noteTags", "", tag))
                    for tag in note["tagIds"]
                ):
                    raise UserDataError("笔记本或标签的关联不完整。")
                if (
                    note["createdAt"] is not None
                    and note["updatedAt"] is not None
                    and note["updatedAt"] < note["createdAt"]
                ):
                    raise UserDataError("笔记更新时间早于创建时间，原记录已保留。")
            if kind in {"notebooks", "noteTags"} and after is None:
                references = self.db.execute(
                    """SELECT 1 FROM application_records WHERE kind='notes'
                    AND CASE WHEN ?='notebooks' THEN json_extract(value,'$.notebookId')=?
                    ELSE EXISTS(SELECT 1 FROM json_each(value,'$.tagIds') WHERE json_each.value=?) END LIMIT 1""",
                    (kind, ident, ident),
                ).fetchone()
                if references:
                    raise UserDataError("笔记本或标签的关联不完整。")
            if kind == "robots":
                robot_changes.append(change)
            if kind == "subjects" and after and after["value"]["deleted"]:
                removed_subjects.add(ident)
        if robot_changes or any(
            (item["kind"], item["id"]) == ("root", "defaultRobotId") for item in changes
        ):
            default = self.records.entry(("root", "", "defaultRobotId"))
            if (
                default
                and default["value"] is not None
                and not self.records.entry(("robots", "", default["value"]))
            ):
                raise UserDataError("默认机器人不存在。")
        if robot_changes:
            rows = self.db.execute(
                "SELECT value FROM application_records WHERE kind='robots'"
            ).fetchall()
            added = sum(
                int(item["before"] is None) - int(item["after"] is None)
                for item in robot_changes
            )
            if added > 0 and len(rows) > MAX_ROBOTS:
                raise UserDataError(
                    f"最多支持 {MAX_ROBOTS} 个机器人。", "robot_limit_reached", 422
                )
            names = Counter(json.loads(row[0])["name"].strip() for row in rows)
            for item in robot_changes:
                previous = (
                    item["before"]["value"]["name"].strip() if item["before"] else None
                )
                if item["after"]:
                    name = item["after"]["value"]["name"].strip()
                    if name != previous and names[name] > 1:
                        raise UserDataError(
                            "命名重复，请重新命名。", "robot_name_duplicate", 422
                        )
        self._remove_subject_materials(removed_subjects)

    @staticmethod
    def _record_conflict():
        return UserDataError(
            "其他窗口已更新记录，本页更改尚未保存，请重新读取。",
            "revision_conflict",
            409,
        )

    def _check_chat_changes(self, changes):
        headers = {
            change["id"]: change["after"]
            for change in changes
            if change["kind"] == "conversations"
        }
        capacity_change = 0
        for change in changes:
            kind, owner, ident = change["kind"], change["owner"], change["id"]
            entry = change["after"]
            if entry is None:
                if kind == "conversations":
                    raise UserDataError("请先在对话列表中标记删除。")
                continue
            value = entry["value"]
            try:
                if kind == "drafts":
                    schema = APP_SCHEMA["properties"]["drafts"]["additionalProperties"]
                    if next(VALIDATOR.descend(value, schema), None):
                        raise ValueError("Invalid draft")
                    refs = value["references"]
                    if len({item["id"] for item in refs}) != len(refs):
                        raise ValueError("Duplicate draft reference")
                elif kind == "conversations":
                    if value["id"] != ident or "messages" in value or "turns" in value:
                        raise ValueError("Invalid conversation entry")
                    schema = APP_SCHEMA["$defs"]["Conversation"]
                    if next(
                        VALIDATOR.descend(
                            {**value, "messages": [], "turns": []}, schema
                        ),
                        None,
                    ):
                        raise ValueError("Invalid conversation metadata")
                    current = self.records.entry((kind, "", ident))
                    if current != entry:
                        capacity_change += int(value["status"] == "active") - int(
                            current is not None
                            and current["value"]["status"] == "active"
                        )
                    robot = value.get("robotId")
                    if (
                        robot
                        and not current
                        and not self.records.entry(("robots", "", robot))
                    ):
                        raise ValueError("Unknown conversation robot")
                elif kind in {"messages", "turns"}:
                    header = headers.get(owner) or self.records.entry(
                        ("conversations", "", owner)
                    )
                    if (
                        not header
                        or header["value"]["status"] == "deleted"
                        or value["id"] != ident
                    ):
                        raise ValueError("Unknown conversation or invalid entry")
                    if kind == "messages":
                        if next(
                            VALIDATOR.descend(value, APP_SCHEMA["$defs"]["Message"]),
                            None,
                        ):
                            raise ValueError("Invalid message")
                    else:
                        validate_metadata("SessionTurn", value)
            except (KeyError, TypeError, ValueError) as error:
                raise UserDataError(
                    "对话或草稿记录格式不正确，原数据已保留。"
                ) from error
        if capacity_change > 0:
            count = self.db.execute("""
                SELECT COUNT(*) FROM application_records
                WHERE kind='conversations' AND json_extract(value, '$.status')='active'
            """).fetchone()[0]
            if count + capacity_change > CONVERSATION_LIMITS["active"]:
                raise UserDataError(
                    CONVERSATION_LIMITS["message"], "conversation_limit_reached", 422
                )

    def require_subject(self, ident):
        if ident is None:
            return
        with self.lock:
            row = self.db.execute("SELECT value FROM state WHERE id=1").fetchone()
            if row and json.loads(row[0]) == RECORD_MARKER:
                if not self.records.entry(("root", "", "subjects")):
                    return
                entry = self.records.entry(("subjects", "", ident))
                subject = entry["value"] if entry else None
            else:
                value = self.state(allow_legacy=True)["value"]
                if not value or "subjects" not in value:
                    return
                subject = next(
                    (item for item in value["subjects"] if item["id"] == ident), None
                )
            if subject and not subject["deleted"]:
                return
            if (
                subject is None
                and self.db.execute(
                    "SELECT 1 FROM heads WHERE course=?", (ident,)
                ).fetchone()
            ):
                return
        raise UserDataError(
            "所选学科已删除或不可用，请重新读取并选择学科。", "subject_unavailable", 409
        )

    def package_path(self, course, version):
        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", course) or not re.fullmatch(
            r"[a-f0-9]{64}", version
        ):
            raise UserDataError("课程编号或版本无效。")
        return self.root / "community" / course / version / "package.zip"

    def prepare_package(self, record):
        try:
            manifest = record["manifest"]
            course, version = manifest["course"]["id"], manifest["version"]
            path = self.package_path(course, version)
            archive = base64.b64decode(record["archive"], validate=True)
            if (
                len(archive) > 10 * 1024 * 1024
                or len(archive) != manifest["size_bytes"]
                or hashlib.sha256(archive).hexdigest() != manifest["sha256"]
                or version != manifest["sha256"]
            ):
                raise ValueError("Archive checksum mismatch.")
            files = manifest["files"]
            if any(
                item.get("kind")
                not in {
                    "textbook",
                    "textbook-pdf",
                    "textbook-pages",
                    "learning-points",
                    "discussion-points",
                }
                for item in files
            ):
                raise ValueError("Unsupported community content kind.")
            with zipfile.ZipFile(io.BytesIO(archive)) as package:
                expected = {item["path"]: item for item in files}
                names = package.namelist()
                if len(names) != len(set(names)) or set(names) != set(expected) | {
                    "course.json"
                }:
                    raise ValueError("Archive file list mismatch.")
                if (
                    sum(item.file_size for item in package.infolist())
                    > 20 * 1024 * 1024
                ):
                    raise ValueError("Archive is too large after decompression.")
                for info in package.infolist():
                    limit = (
                        expected[info.filename]["size_bytes"]
                        if info.filename in expected
                        else 256 * 1024
                    )
                    if (
                        limit > 20 * 1024 * 1024
                        or (info.file_size != limit and info.filename in expected)
                        or info.file_size > limit
                    ):
                        raise ValueError("Archive entry size mismatch.")
                    content = package.read(info)
                    if (
                        info.filename in expected
                        and hashlib.sha256(content).hexdigest()
                        != expected[info.filename]["sha256"]
                    ):
                        raise ValueError("Archive entry checksum mismatch.")
                inside = json.loads(package.read("course.json"))
                if inside["course"] != manifest["course"] or inside["files"] != files:
                    raise ValueError("Archive manifest mismatch.")
            installed = record["installedAt"]
            if (
                not isinstance(installed, (int, float))
                or isinstance(installed, bool)
                or installed < 0
                or not math.isfinite(installed)
            ):
                raise ValueError("Invalid installation time.")
        except (KeyError, ValueError, TypeError, zipfile.BadZipFile) as error:
            raise UserDataError("课程包校验失败，原有版本已保留。") from error
        # 文件完整落盘后再提交索引；失败最多留下未引用文件，不改变旧版指针。
        atomic_write(path, archive)
        atomic_write(path.with_name("manifest.json"), encoded(manifest).encode("utf-8"))
        return course, version, encoded(manifest), installed

    def content(self):
        with self.lock:
            return {
                "versions": [
                    {
                        "courseId": row["course"],
                        "version": row["version"],
                        "manifest": json.loads(row["manifest"]),
                        "installedAt": row["installed"],
                        "available": self.package_path(
                            row["course"], row["version"]
                        ).is_file(),
                    }
                    for row in self.db.execute("SELECT * FROM versions")
                ],
                "heads": [
                    {"courseId": row["course"], "version": row["version"]}
                    for row in self.db.execute("SELECT * FROM heads")
                ],
            }

    def install(self, record, expected):
        from .material_migration import prepare_package_materials, register_course
        from .material_repository import MaterialRepository

        prepared = self.prepare_package(record)
        course, version, _, _ = prepared
        with self.lock:
            unified = self.db.execute(
                "SELECT 1 FROM metadata WHERE id='unifiedMaterials'"
            ).fetchone()
        materials = prepare_package_materials(self, prepared) if unified else []
        with self.lock, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            row = self.db.execute(
                "SELECT version FROM heads WHERE course=?", (course,)
            ).fetchone()
            current = row[0] if row else None
            if current != expected and current != version:
                raise UserDataError(
                    "其他窗口已更新课程，请重新读取。", "content_conflict", 409
                )
            self.db.execute(
                "INSERT OR REPLACE INTO versions VALUES (?,?,?,?)", prepared
            )
            if materials:
                register_course(MaterialRepository(self), materials)
            self.db.execute(
                "INSERT OR REPLACE INTO heads VALUES (?,?)", (course, version)
            )
