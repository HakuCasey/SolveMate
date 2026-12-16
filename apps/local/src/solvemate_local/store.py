import hashlib
import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from time import time

from filelock import FileLock, Timeout

from .errors import ConnectionError
from .metadata import (
    LEGACY_CONNECTIONS,
    normalized_detection,
    public_turn,
    upgrade_turn,
    validate_metadata,
)
from .record_migration import AI_DATABASE_VERSION, upgrade_research_owner


class Store:
    def __init__(self, directory: Path, *, defer_recovery=False):
        directory.mkdir(parents=True, exist_ok=True)
        self.directory = directory
        self.db = sqlite3.connect(directory / "state.sqlite3")
        self.db.row_factory = sqlite3.Row
        if self.db.execute("PRAGMA user_version").fetchone()[0] > AI_DATABASE_VERSION:
            self.db.close()
            raise ValueError("AI database has an unsupported schema version.")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS bindings (
                conversation_id TEXT PRIMARY KEY, external_id TEXT NOT NULL,
                executable TEXT NOT NULL, workspace TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS turns (
                id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, value TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS turns_conversation ON turns(conversation_id);
            CREATE INDEX IF NOT EXISTS turns_running ON turns(conversation_id,id)
                WHERE json_extract(value, '$.status')='running';
            CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS deleted_connections (
                id TEXT PRIMARY KEY, revision INTEGER NOT NULL, deleted_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS probes (id TEXT PRIMARY KEY, session_id TEXT);
        """)
        columns = {
            row["name"] for row in self.db.execute("PRAGMA table_info(bindings)")
        }
        if "harness_home" not in columns:
            self.db.execute(
                "ALTER TABLE bindings ADD COLUMN harness_home TEXT NOT NULL DEFAULT ''"
            )
            self.db.commit()
        if "connection_id" not in columns:
            self.db.execute(
                "ALTER TABLE bindings ADD COLUMN connection_id TEXT NOT NULL DEFAULT 'deepseek-local'"
            )
        try:
            self._migrate_metadata()
            self._migrate_connections()
            self._migrate_default_model()
        except BaseException:
            self.db.close()
            raise
        for name, definition in [
            ("protocol", "TEXT"),
            ("revision", "INTEGER NOT NULL DEFAULT 1"),
            ("state", "TEXT NOT NULL DEFAULT 'bound'"),
        ]:
            if name not in {
                row["name"] for row in self.db.execute("PRAGMA table_info(bindings)")
            }:
                self.db.execute(f"ALTER TABLE bindings ADD COLUMN {name} {definition}")
        with self.db:
            self.db.execute(
                "UPDATE bindings SET protocol=CASE WHEN connection_id='codex-local' THEN 'codex-app-server' ELSE 'acp' END WHERE protocol IS NULL"
            )
            self.db.execute(
                "UPDATE bindings SET state='uncertain' WHERE external_id='' AND state='bound'"
            )
        self._migrate_session_bindings()
        if not self.db.execute("SELECT 1 FROM turns LIMIT 1").fetchone():
            self.db.execute(f"PRAGMA user_version={AI_DATABASE_VERSION}")
        if not defer_recovery:
            self.recover_interrupted()

    def _turn_lock(self, ident):
        # 只锁定本次提问。服务退出时系统释放锁，遗留文件本身不表示仍在运行。
        key = hashlib.sha256(ident.encode()).hexdigest()
        return FileLock(self.directory / f".turn-{key}.lock", timeout=0)

    def _running_ids(self, conversation=None):
        sql = "SELECT id FROM turns WHERE json_extract(value, '$.status')='running'"
        if conversation is None:
            return self.db.execute(sql).fetchall()
        return self.db.execute(
            sql + " AND conversation_id=?", (conversation,)
        ).fetchall()

    def running_turns(self, conversation=None):
        for row in self._running_ids(conversation):
            turn = self.current_turn(row["id"])
            if turn and turn["status"] == "running":
                yield turn

    def recover_interrupted(self):
        for row in self._running_ids():
            self.current_turn(row["id"])

    def claim_turn(self, ident):
        lock = self._turn_lock(ident)
        try:
            lock.acquire()
        except Timeout:
            return None
        return lock

    def current_turn(self, ident):
        turn = self.turn(ident)
        # 发出前先保存 dispatch。已发出的执行必须由适配器核对，存储层不能判定结果。
        if not turn or turn["status"] != "running" or turn.get("dispatch"):
            return turn
        lock = self.claim_turn(ident)
        if lock is None:
            return self.turn(ident)
        try:
            turn = self.turn(ident)
            if turn and turn["status"] == "running" and not turn.get("dispatch"):
                turn.pop("waitingForProgress", None)
                turn.update(
                    status="interrupted",
                    phase="finished",
                    error="本机服务在发送前中断，请重试回复。",
                    permissions=[],
                    completedAt=int(time() * 1000),
                )
                self.save_turn(turn)
            return turn
        finally:
            lock.release()

    def latest_turn_id(self, conversation):
        row = self.db.execute(
            "SELECT id FROM turns WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1",
            (conversation,),
        ).fetchone()
        return row["id"] if row else None

    def begin_recovery(self, ident, *, recheck=False):
        lock = self.claim_turn(ident)
        if lock is None:
            return None
        try:
            with self.db:
                self.db.execute("BEGIN IMMEDIATE")
                turn = self.turn(ident)
                if not turn or not turn.get("dispatch"):
                    return None
                if turn["status"] != "running":
                    if not recheck or turn["status"] != "unconfirmed":
                        return None
                    if self._running_ids(turn["conversationId"]):
                        return None
                # 已断开的本机权限请求不再有效，不能把旧按钮交给新的连接。
                for key in ("errorCode", "completedAt", "waitingForProgress"):
                    turn.pop(key, None)
                turn.update(
                    status="running", phase="recovering", error="", permissions=[]
                )
                self.save_turn(turn)
            claimed, lock = lock, None
            return turn, claimed
        finally:
            if lock is not None:
                lock.release()

    def start_turn(self, turn):
        # 登记执行与检查同一对话的并发请求必须在同一写事务中完成。
        lock = self._turn_lock(turn["id"])
        try:
            lock.acquire()
        except Timeout as error:
            raise ConnectionError(
                "这次提问正在处理，请稍后查看。", "conversation_busy"
            ) from error
        try:
            with self.db:
                self.db.execute("BEGIN IMMEDIATE")
                if self.turn(turn["id"]):
                    raise ConnectionError(
                        "这次提问已提交，请刷新对话。", "request_conflict"
                    )
                if self._running_ids(turn["conversationId"]):
                    raise ConnectionError(
                        "这个会话正在生成，请等待完成或先停止。", "conversation_busy"
                    )
                self.save_turn(turn)
            return lock
        except BaseException:
            lock.release()
            raise

    def close(self):
        self.db.close()

    def _migrate_metadata(self):
        row = self.db.execute("SELECT value FROM config WHERE id=1").fetchone()
        old = json.loads(row[0]) if row else None
        version = self.db.execute("PRAGMA user_version").fetchone()[0]
        if version > AI_DATABASE_VERSION:
            raise ValueError("AI database has an unsupported schema version.")
        if version >= 2:
            return
        with self.db:
            self.db.execute(
                "CREATE TABLE IF NOT EXISTS metadata_backups (version INTEGER PRIMARY KEY, value TEXT NOT NULL)"
            )
            backup = {
                table: [
                    dict(item) for item in self.db.execute(f"SELECT * FROM {table}")
                ]
                for table in ["config", "connections", "bindings", "turns", "probes"]
            }
            self.db.execute(
                "INSERT OR IGNORE INTO metadata_backups VALUES (1, ?)",
                (json.dumps(backup, ensure_ascii=False),),
            )
            connections = self.connections()
            if old and "config" in old:
                ident = LEGACY_CONNECTIONS[old["config"]["provider"]]
                connections.setdefault(ident, old)
                default_id = ident
            else:
                default_id = old.get("defaultConnectionId") if old else None
            for ident, value in connections.items():
                value = {
                    "config": {
                        "executablePath": "",
                        "reasoningEffort": "",
                        **value["config"],
                    },
                    "detection": normalized_detection(value["detection"]),
                    "revision": value.get("revision", 1),
                    "enabled": bool(old),
                    "check": {"status": "ready", "checkedAt": None, "error": None},
                }
                validate_metadata("AiConnection", {"id": ident, **value})
                self.db.execute(
                    "INSERT OR REPLACE INTO connections VALUES (?,?)",
                    (ident, json.dumps(value, ensure_ascii=False)),
                )
            preference = {
                "schemaVersion": 2,
                "revision": old.get("revision", 1) if old else 0,
                "enabled": bool(old),
                "defaultConnectionId": default_id,
            }
            self.db.execute(
                "INSERT OR REPLACE INTO config VALUES (1,?)", (json.dumps(preference),)
            )
            for row in self.db.execute("SELECT id,value FROM turns").fetchall():
                turn = upgrade_turn(upgrade_research_owner(json.loads(row["value"])))
                public_turn(turn)
                self.db.execute(
                    "UPDATE turns SET value=? WHERE id=?",
                    (json.dumps(turn, ensure_ascii=False), row["id"]),
                )
            self.db.execute("PRAGMA user_version=2")

    def _migrate_connections(self):
        if self.db.execute("PRAGMA user_version").fetchone()[0] >= 3:
            return
        with self.db:
            backup = {
                table: [dict(row) for row in self.db.execute(f"SELECT * FROM {table}")]
                for table in ["config", "connections", "bindings", "turns", "probes"]
            }
            self.db.execute(
                "CREATE TABLE IF NOT EXISTS metadata_backups (version INTEGER PRIMARY KEY, value TEXT NOT NULL)"
            )
            self.db.execute(
                "INSERT OR IGNORE INTO metadata_backups VALUES (2,?)",
                (json.dumps(backup, ensure_ascii=False),),
            )
            preference = json.loads(
                self.db.execute("SELECT value FROM config WHERE id=1").fetchone()[0]
            )
            for ident, value in self.connections().items():
                value.update(
                    enabled=value.get("enabled", preference["enabled"]),
                    check=value.get(
                        "check", {"status": "unknown", "checkedAt": None, "error": None}
                    ),
                )
                validate_metadata("AiConnection", {"id": ident, **value})
                self.db.execute(
                    "UPDATE connections SET value=? WHERE id=?",
                    (json.dumps(value, ensure_ascii=False), ident),
                )
            preference["schemaVersion"] = 3
            self.db.execute(
                "UPDATE config SET value=? WHERE id=1", (json.dumps(preference),)
            )
            self.db.execute("PRAGMA user_version=3")

    def _migrate_default_model(self):
        row = self.db.execute("SELECT value FROM config WHERE id=1").fetchone()
        if row and "defaultModel" in json.loads(row[0]):
            return
        value = self.preferences()
        if row:
            value["revision"] += 1
        with self.db:
            self.db.execute(
                "INSERT OR REPLACE INTO config VALUES (1, ?)", (json.dumps(value),)
            )

    def preferences(self):
        row = self.db.execute("SELECT value FROM config WHERE id=1").fetchone()
        value = (
            json.loads(row[0])
            if row
            else {
                "schemaVersion": 3,
                "revision": 0,
                "enabled": False,
                "defaultConnectionId": None,
            }
        )
        # 旧默认连接在读取边界转换为明确的模型引用，不改写历史会话。
        if "defaultModel" not in value:
            ident = value.get("defaultConnectionId")
            saved = self.connections().get(ident)
            value["defaultModel"] = (
                {"connectionId": ident, "modelId": saved["config"]["model"]}
                if saved
                and saved["enabled"]
                and saved["check"]["status"] != "error"
                and saved["config"]["model"]
                else None
            )
        value["defaultConnectionId"] = (
            value["defaultModel"]["connectionId"] if value["defaultModel"] else None
        )
        return value

    def config(self):
        # 旧内部调用的只读投影；保存源仅为默认连接编号与连接表。
        preference = self.preferences()
        saved = self.connections().get(preference["defaultConnectionId"])
        return saved if saved and saved["enabled"] else None

    def save_config(self, config):
        self.save_connection(
            LEGACY_CONNECTIONS[config["config"]["provider"]], config, make_default=True
        )

    def clear_config(self, expected_revision=None):
        from .errors import ConnectionError

        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            previous = self.preferences()
            if (
                expected_revision is not None
                and previous["revision"] != expected_revision
            ):
                raise ConnectionError(
                    "AI 配置已在其他窗口更新，请重新读取后再停用。",
                    "configuration_conflict",
                )
            previous.update(
                enabled=False,
                defaultConnectionId=None,
                defaultModel=None,
                revision=previous["revision"] + 1,
            )
            for ident, connection in self.connections().items():
                connection.update(enabled=False, revision=connection["revision"] + 1)
                self.db.execute(
                    "UPDATE connections SET value=? WHERE id=?",
                    (json.dumps(connection), ident),
                )
            self.db.execute(
                "INSERT OR REPLACE INTO config VALUES (1,?)", (json.dumps(previous),)
            )

    def _migrate_session_bindings(self):
        if self.db.execute("PRAGMA user_version").fetchone()[0] >= 4:
            return
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            rows = [dict(row) for row in self.db.execute("SELECT * FROM bindings")]
            self.db.execute(
                "CREATE TABLE IF NOT EXISTS metadata_backups (version INTEGER PRIMARY KEY, value TEXT NOT NULL)"
            )
            self.db.execute(
                "INSERT OR IGNORE INTO metadata_backups VALUES (3,?)",
                (json.dumps({"bindings": rows}, ensure_ascii=False),),
            )
            self.db.execute("ALTER TABLE bindings RENAME TO bindings_v3")
            self.db.execute("""CREATE TABLE bindings (
                conversation_id TEXT NOT NULL, external_id TEXT NOT NULL,
                executable TEXT NOT NULL, workspace TEXT NOT NULL,
                harness_home TEXT NOT NULL DEFAULT '', connection_id TEXT NOT NULL,
                protocol TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
                state TEXT NOT NULL DEFAULT 'bound',
                PRIMARY KEY(conversation_id, connection_id)
            )""")
            self.db.execute("""INSERT INTO bindings
                (conversation_id, external_id, executable, workspace, harness_home,
                 connection_id, protocol, revision, state)
                SELECT conversation_id, external_id, executable, workspace, harness_home,
                       connection_id, protocol, revision, state FROM bindings_v3""")
            self.db.execute("DROP TABLE bindings_v3")
            self.db.execute("""CREATE TABLE IF NOT EXISTS session_receipts (
                connection_id TEXT NOT NULL, external_id TEXT NOT NULL,
                kind TEXT NOT NULL, receipt_key TEXT NOT NULL,
                PRIMARY KEY(connection_id, external_id, kind, receipt_key)
            )""")
            self.db.execute("PRAGMA user_version=4")

    def binding(self, conversation_id, connection_id=None):
        if connection_id:
            row = self.db.execute(
                "SELECT * FROM bindings WHERE conversation_id=? AND connection_id=?",
                (conversation_id, connection_id),
            ).fetchone()
            return dict(row) if row else None
        rows = self.db.execute(
            "SELECT * FROM bindings WHERE conversation_id=?", (conversation_id,)
        ).fetchall()
        # 旧调用仅可读取唯一关联，不能按行顺序猜测当前服务。
        return dict(rows[0]) if len(rows) == 1 else None

    def require_session_owner(self, conversation_id, connection_id, external_id):
        if (
            external_id
            and self.db.execute(
                "SELECT 1 FROM bindings WHERE connection_id=? AND external_id=? AND conversation_id<>? LIMIT 1",
                (connection_id, external_id, conversation_id),
            ).fetchone()
        ):
            raise ConnectionError(
                "此服务的会话编号已关联其他对话。请新建对话后提问。",
                "binding_mismatch",
            )

    @contextmanager
    def _claim_session(self, conversation_id, connection_id, external_id):
        # 两个窗口或进程同时恢复时，检查归属和写入绑定必须在同一个写事务中。
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            self.require_session_owner(conversation_id, connection_id, external_id)
            if (
                external_id
                and self.db.execute(
                    "SELECT 1 FROM turns WHERE conversation_id<>? "
                    "AND json_extract(value,'$.connectionId')=? "
                    "AND json_extract(value,'$.externalSessionId')=? LIMIT 1",
                    (conversation_id, connection_id, external_id),
                ).fetchone()
            ):
                raise ConnectionError(
                    "此服务的会话编号曾用于另一条对话。请新建对话后提问。",
                    "binding_mismatch",
                )
            yield

    def receipts(self, connection_id, external_id):
        result = {"content": set(), "message": set()}
        for row in self.db.execute(
            "SELECT kind,receipt_key FROM session_receipts WHERE connection_id=? AND external_id=?",
            (connection_id, external_id),
        ):
            if row["kind"] in {"skill", "template"}:
                result.setdefault("instructions", {})[row["kind"]] = row["receipt_key"]
            else:
                result[row["kind"]].add(row["receipt_key"])
        return result

    def confirm_receipts(
        self,
        connection_id,
        external_id,
        contents,
        messages,
        turn=None,
        *,
        instruction_keys=None,
    ):
        with self.db:
            self.db.executemany(
                "INSERT OR IGNORE INTO session_receipts VALUES (?,?,?,?)",
                [
                    (connection_id, external_id, kind, key)
                    for kind, keys in [("content", contents), ("message", messages)]
                    for key in keys
                ],
            )
            if turn is not None or instruction_keys is not None:
                # 指令保留最后一次确认值，而不是历史集合；与确认时间一并提交。
                for kind, key in (
                    instruction_keys
                    if instruction_keys is not None
                    else turn.get("dispatch", {}).get("instructionKeys", {})
                ).items():
                    if kind not in {"skill", "template"}:
                        raise ValueError("Unknown instruction receipt kind.")
                    self.db.execute(
                        "DELETE FROM session_receipts WHERE connection_id=? AND external_id=? AND kind=?",
                        (connection_id, external_id, kind),
                    )
                    self.db.execute(
                        "INSERT INTO session_receipts VALUES (?,?,?,?)",
                        (connection_id, external_id, kind, key),
                    )
            if turn is not None:
                # 收件记录与执行中的确认时间在同一事务中保存。
                saved = {key: value for key, value in turn.items() if key != "task"}
                self.save_turn(saved)
                turn.update(saved)

    def retain_binding_revision(
        self, conversation_id, connection_id, external_id, revision
    ):
        if revision is None:
            return
        # 同一原生编号在本机备份恢复后保持单调修订号，不以版本差异阻止恢复。
        with self.db:
            self.db.execute(
                "UPDATE bindings SET revision=MAX(revision,?) WHERE conversation_id=? AND connection_id=? AND external_id=?",
                (revision, conversation_id, connection_id, external_id),
            )

    def bind(
        self,
        conversation_id,
        external_id,
        executable,
        workspace,
        harness_home="",
        connection_id="deepseek-local",
        protocol="acp",
        revision=1,
    ):
        with self._claim_session(conversation_id, connection_id, external_id):
            self.db.execute(
                "INSERT INTO bindings (conversation_id, external_id, executable, workspace, harness_home, connection_id,protocol,state,revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    conversation_id,
                    external_id,
                    executable,
                    workspace,
                    harness_home,
                    connection_id,
                    protocol,
                    "bound" if external_id else "creating",
                    revision,
                ),
            )

    def update_binding_protocol(self, conversation_id, connection_id, protocol):
        """恢复原编号成功后更新传输协议，不改写历史执行或重新绑定。"""
        with self.db:
            self.db.execute(
                "UPDATE bindings SET protocol=?,revision=revision+1 WHERE conversation_id=? AND connection_id=? AND protocol<>?",
                (protocol, conversation_id, connection_id, protocol),
            )

    def complete_binding(self, conversation_id, external_id, connection_id=None):
        binding = self.binding(conversation_id, connection_id)
        if not binding:
            raise ValueError("Session binding was not found.")
        with self._claim_session(
            conversation_id, binding["connection_id"], external_id
        ):
            cursor = self.db.execute(
                "UPDATE bindings SET external_id=?,state='bound',revision=revision+1 WHERE conversation_id=? AND connection_id=? AND external_id=''",
                (external_id, conversation_id, binding["connection_id"]),
            )

            if cursor.rowcount != 1:
                raise ConnectionError(
                    "会话关联已变化，请重新打开对话。", "binding_mismatch"
                )

    def turn(self, ident):
        row = self.db.execute("SELECT value FROM turns WHERE id=?", (ident,)).fetchone()
        return json.loads(row[0]) if row else None

    def save_turn(self, turn):
        previous = self.turn(turn["id"])
        updated = upgrade_turn(turn)
        updated["revision"] = (previous or {}).get("revision", 0) + 1
        public_turn(updated)
        turn.update(updated)
        with self.db:
            self.db.execute(
                "INSERT INTO turns VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
                (
                    turn["id"],
                    turn["conversationId"],
                    json.dumps(turn, ensure_ascii=False),
                ),
            )

    def conversation_turns(self, ident):
        rows = self.db.execute(
            "SELECT value FROM turns WHERE conversation_id=? ORDER BY rowid DESC LIMIT 100",
            (ident,),
        ).fetchall()
        turns = [json.loads(row[0]) for row in reversed(rows)]
        return [
            self.current_turn(turn["id"]) if turn["status"] == "running" else turn
            for turn in turns
        ]

    def turn_revisions(self):
        return self.db.execute(
            "SELECT id, conversation_id, json_extract(value, '$.revision') FROM turns ORDER BY rowid"
        )

    def connections(self):
        return {
            row["id"]: json.loads(row["value"])
            for row in self.db.execute("SELECT * FROM connections")
        }

    def deleted_connections(self):
        return {
            row["id"]: row["revision"]
            for row in self.db.execute("SELECT id,revision FROM deleted_connections")
        }

    def delete_connection(
        self, ident, expected_revision, expected_preferences_revision
    ):
        from .errors import ConnectionError

        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            previous = self.connections().get(ident)
            deleted = self.deleted_connections().get(ident)
            # 同一次删除应答丢失后可以重试，不能删除后来重新配置的连接。
            if previous is None and deleted == expected_revision + 1:
                return
            preference = self.preferences()
            if (
                previous is None
                or previous["revision"] != expected_revision
                or preference["revision"] != expected_preferences_revision
            ):
                raise ConnectionError(
                    "AI 配置已在其他窗口更新，请重新读取后再删除。",
                    "configuration_conflict",
                )
            self.db.execute("DELETE FROM connections WHERE id=?", (ident,))
            self.db.execute(
                "INSERT OR REPLACE INTO deleted_connections VALUES (?,?,?)",
                (ident, expected_revision + 1, int(time() * 1000)),
            )
            if preference["defaultConnectionId"] == ident:
                preference["defaultConnectionId"] = None
                preference["defaultModel"] = None
            preference.update(
                revision=preference["revision"] + 1,
                enabled=any(value["enabled"] for value in self.connections().values()),
            )
            self.db.execute(
                "UPDATE config SET value=? WHERE id=1", (json.dumps(preference),)
            )

    def save_connection(
        self,
        ident,
        value,
        *,
        make_default=False,
        expected_revision=None,
        expected_preferences_revision=None,
    ):
        from .errors import ConnectionError

        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            previous = self.connections().get(ident)
            preference = self.preferences()
            if (
                expected_revision is not None
                and expected_revision != (previous or {}).get("revision", 0)
            ) or (
                expected_preferences_revision is not None
                and expected_preferences_revision != preference["revision"]
            ):
                raise ConnectionError(
                    "AI 配置已在其他窗口更新，请重新读取后再保存。",
                    "configuration_conflict",
                )
            normalized = {
                "config": value["config"],
                "detection": normalized_detection(value["detection"]),
                "revision": max(
                    (previous or {}).get("revision", 0),
                    self.deleted_connections().get(ident, 0),
                )
                + 1,
                "enabled": value.get("enabled", (previous or {}).get("enabled", True)),
                "check": value.get(
                    "check",
                    {"status": "ready", "checkedAt": int(time() * 1000), "error": None},
                ),
            }
            validate_metadata("AiConnection", {"id": ident, **normalized})
            if (
                previous
                and previous["config"]["provider"] != normalized["config"]["provider"]
            ):
                raise ValueError("A connection cannot change its Harness service.")
            self.db.execute(
                "INSERT OR REPLACE INTO connections VALUES (?, ?)",
                (ident, json.dumps(normalized, ensure_ascii=False)),
            )
            default = preference.get("defaultModel")
            if (
                default
                and default["connectionId"] == ident
                and (
                    not normalized["enabled"]
                    or default["modelId"]
                    not in {item["value"] for item in normalized["detection"]["models"]}
                )
            ):
                preference.update(
                    defaultConnectionId=None,
                    defaultModel=None,
                    revision=preference["revision"] + 1,
                )
                self.db.execute(
                    "UPDATE config SET value=? WHERE id=1", (json.dumps(preference),)
                )
            if make_default:
                if not normalized["enabled"]:
                    raise ConnectionError(
                        "请先检测连接，再设置全局默认模型。", "connection_disabled"
                    )
                preference.update(
                    enabled=True,
                    defaultConnectionId=ident,
                    defaultModel={
                        "connectionId": ident,
                        "modelId": normalized["config"]["model"],
                    },
                    revision=preference["revision"] + 1,
                )
                self.db.execute(
                    "INSERT OR REPLACE INTO config VALUES (1, ?)",
                    (json.dumps(preference),),
                )

    def set_default(self, ident, expected_revision, model_id=None):
        from .errors import ConnectionError

        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            preference = self.preferences()
            if preference["revision"] != expected_revision:
                raise ConnectionError(
                    "全局默认已在其他窗口更新，请重新读取。", "configuration_conflict"
                )
            connection = self.connections().get(ident)
            if (
                not connection
                or not connection["enabled"]
                or connection["check"]["status"] == "error"
            ):
                raise ConnectionError(
                    "该服务未连接，请先检测连接。",
                    "connection_unavailable",
                )
            selected = model_id or connection["config"]["model"]
            if selected not in {m["value"] for m in connection["detection"]["models"]}:
                raise ConnectionError(
                    "所选模型不在当前目录中，请重新检测。", "model_missing"
                )
            if connection["config"]["model"] != selected:
                connection["config"] = {
                    **connection["config"],
                    "model": selected,
                    "reasoningEffort": "",
                }
                connection["revision"] += 1
                self.db.execute(
                    "UPDATE connections SET value=? WHERE id=?",
                    (json.dumps(connection), ident),
                )
            preference.update(
                defaultConnectionId=ident,
                defaultModel={"connectionId": ident, "modelId": selected},
                enabled=True,
                revision=preference["revision"] + 1,
            )
            self.db.execute(
                "UPDATE config SET value=? WHERE id=1", (json.dumps(preference),)
            )

    def set_connection_state(self, ident, enabled, expected_revision):
        from .errors import ConnectionError

        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            value = self.connections().get(ident)
            if not value:
                raise ConnectionError("请先配置并保存该服务。", "not_configured")
            if value["revision"] != expected_revision:
                raise ConnectionError(
                    "连接配置已在其他窗口更新，请重新读取。", "configuration_conflict"
                )
            value.update(enabled=enabled, revision=value["revision"] + 1)
            self.db.execute(
                "UPDATE connections SET value=? WHERE id=?", (json.dumps(value), ident)
            )
            if not enabled:
                preference = self.preferences()
                if preference["defaultConnectionId"] == ident:
                    preference.update(
                        defaultConnectionId=None,
                        defaultModel=None,
                        revision=preference["revision"] + 1,
                    )
                    self.db.execute(
                        "UPDATE config SET value=? WHERE id=1",
                        (json.dumps(preference),),
                    )

    def record_connection_check(self, ident, status, error=None):
        # 检测状态独立更新，失败时不覆盖已保存的安装位置和模型目录。
        with self.db:
            self.db.execute("BEGIN IMMEDIATE")
            value = self.connections().get(ident)
            if value:
                value.update(
                    check={
                        "status": status,
                        "checkedAt": int(time() * 1000),
                        "error": error,
                    },
                    revision=value["revision"] + 1,
                )
                self.db.execute(
                    "UPDATE connections SET value=? WHERE id=?",
                    (json.dumps(value, ensure_ascii=False), ident),
                )

    def binding_metadata(self, ident, connection_id=None):
        value = self.binding(ident, connection_id)
        if value is None:
            return None
        result = {
            "conversationId": ident,
            "connectionId": value["connection_id"],
            "protocol": value["protocol"],
            "externalSessionId": value["external_id"] or None,
            "state": value["state"],
            "revision": value["revision"],
        }
        validate_metadata("SessionBinding", result)
        return result

    def mark_binding(self, ident, state, connection_id=None):
        binding = self.binding(ident, connection_id)
        if not binding:
            return
        with self.db:
            self.db.execute(
                "UPDATE bindings SET state=?,revision=revision+1 WHERE conversation_id=? AND connection_id=?",
                (state, ident, binding["connection_id"]),
            )

    def probe(self, ident):
        row = self.db.execute(
            "SELECT session_id FROM probes WHERE id=?", (ident,)
        ).fetchone()
        return dict(row) if row else None

    def save_probe(self, ident, sid):
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO probes VALUES (?, ?)", (ident, sid))

    def reset_probe(self, ident):
        with self.db:
            self.db.execute("DELETE FROM probes WHERE id=?", (ident,))
