"""会话切换的统一判断：选择与确认不创建原生会话。"""

import json

from .errors import ConnectionError


class SessionSwitches:
    def __init__(self, store, user_records=None):
        self.store = store
        self.db = store.db
        self.user_records = user_records
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS session_switch_confirmations (
                conversation TEXT PRIMARY KEY, value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS session_rebuilds (
                conversation TEXT PRIMARY KEY, connection TEXT NOT NULL,
                turn TEXT NOT NULL
            );
        """)

    def _saved_bindings(self, ident):
        if self.user_records is None:
            return []
        header = self.user_records.entry(("conversations", "", ident))
        if not header:
            return []
        value = header["value"]
        return [
            {
                "connection_id": item["connectionId"],
                "external_id": item["externalSessionId"],
                "revision": item["revision"],
            }
            for item in value.get("bindings", [])
            if item.get("externalSessionId")
        ]

    def binding(self, ident, connection):
        # 导入或升级的对话可能尚未进入执行库，保留已有编号供适配器恢复核实。
        return self.store.binding(ident, connection) or next(
            (
                item
                for item in self._saved_bindings(ident)
                if item["connection_id"] == connection
            ),
            None,
        )

    def current(self, ident):
        # 执行取得原生编号后才算切换完成。失败的预检或仅修改选择不改变归属。
        row = self.db.execute(
            "SELECT value FROM turns WHERE conversation_id=? "
            "AND json_extract(value,'$.externalSessionId') IS NOT NULL "
            "ORDER BY rowid DESC LIMIT 1",
            (ident,),
        ).fetchone()
        if row:
            turn = json.loads(row[0])
            binding = self.store.binding(ident, turn["connectionId"])
            if binding and binding["external_id"] == turn["externalSessionId"]:
                return binding
        binding = self.store.binding(ident)
        saved = self._saved_bindings(ident)
        if saved:
            row = self.user_records.db.execute(
                "SELECT value FROM application_records WHERE kind='turns' AND owner=? "
                "AND json_extract(value,'$.externalSessionId') IS NOT NULL "
                "ORDER BY position DESC LIMIT 1",
                (ident,),
            ).fetchone()
            if row:
                turn = json.loads(row[0])
                matched = next(
                    (
                        item
                        for item in saved
                        if item["connection_id"] == turn["connectionId"]
                        and item["external_id"] == turn["externalSessionId"]
                    ),
                    None,
                )
                if matched:
                    return matched
            if len(saved) == 1:
                return saved[0]
        if not binding and (
            saved
            or self.db.execute(
                "SELECT 1 FROM bindings WHERE conversation_id=?", (ident,)
            ).fetchone()
        ):
            raise ConnectionError(
                "无法确认此对话当前的原生会话，请检查用户数据后重试。",
                "binding_mismatch",
            )
        return binding

    def plan(self, ident, target):
        current = self.current(ident)
        change = (
            {
                "fromConnectionId": current["connection_id"],
                "fromSessionId": current["external_id"],
                "toConnectionId": target,
            }
            if current and current["external_id"] and current["connection_id"] != target
            else None
        )
        row = self.db.execute(
            "SELECT value FROM session_switch_confirmations WHERE conversation=?",
            (ident,),
        ).fetchone()
        return {
            "change": change,
            "needsConfirmation": bool(
                change and (not row or json.loads(row[0]) != change)
            ),
        }

    def confirm(self, ident, target, expected):
        plan = self.plan(ident, target)
        if plan["change"] != expected:
            raise ConnectionError(
                "会话或服务已改变，请重新确认。", "service_switch_changed"
            )
        with self.db:
            if expected:
                self.db.execute(
                    "INSERT INTO session_switch_confirmations VALUES (?,?) "
                    "ON CONFLICT(conversation) DO UPDATE SET value=excluded.value",
                    (ident, json.dumps(expected)),
                )
            else:
                self.db.execute(
                    "DELETE FROM session_switch_confirmations WHERE conversation=?",
                    (ident,),
                )

    def require(self, ident, target):
        plan = self.plan(ident, target)
        if plan["needsConfirmation"]:
            raise ConnectionError(
                "服务已改变，请确认重建会话后再发送。", "service_switch_required"
            )
        return plan["change"] is not None

    def request_binding(self, request, ident):
        """核对目标服务和请求中的原生会话编号。"""
        switching = self.require(request.conversationId, ident)
        binding = self.store.binding(request.conversationId, ident)
        if (
            request.externalSessionId
            and binding
            and binding["external_id"] != request.externalSessionId
        ):
            raise ConnectionError(
                "本机保存的会话绑定与网页记录不一致，未新建或替换原会话。请恢复原本机数据或新建对话。",
                "binding_mismatch",
            )
        if binding and not binding["external_id"]:
            raise ConnectionError(
                "上次建立原生会话的结果不明，已停止自动创建。请确认 Harness 中的记录，或明确新建一条对话。",
                "session_creation_uncertain",
            )
        return binding, switching

    @staticmethod
    def validate_restart(request, binding, switching):
        """连接可用后，再核对重新创建会话的确认是否仍然有效。"""
        if (
            request.restartSession
            and not switching
            and (
                not binding
                or binding["state"] != "missing"
                or request.externalSessionId != binding["external_id"]
                or (
                    request.bindingRevision is not None
                    and request.bindingRevision != binding["revision"]
                )
            )
        ):
            raise ConnectionError(
                "原会话状态已变化，请重新读取后再确认。", "binding_mismatch"
            )

    def begin(self, ident, connection, turn):
        # 保留原绑定，单独登记创建中的请求，进程中断后不盲目重复创建。
        with self.db:
            if self.db.execute(
                "SELECT 1 FROM session_rebuilds WHERE conversation=?", (ident,)
            ).fetchone():
                raise ConnectionError(
                    "上次重建会话的结果尚未确认，请检查服务中的会话。",
                    "session_creation_uncertain",
                )
            self.db.execute(
                "INSERT INTO session_rebuilds VALUES (?,?,?)", (ident, connection, turn)
            )

    def finish(self, ident, adapter, session_id, executable, workspace, home):
        previous = self.store.binding(ident, adapter.id)
        with self.store._claim_session(ident, adapter.id, session_id):
            self.db.execute(
                "INSERT INTO bindings (conversation_id,external_id,executable,workspace,harness_home,connection_id,protocol,state,revision) "
                "VALUES (?,?,?,?,?,?,?,'bound',?) ON CONFLICT(conversation_id,connection_id) DO UPDATE SET "
                "external_id=excluded.external_id,executable=excluded.executable,workspace=excluded.workspace,"
                "harness_home=excluded.harness_home,protocol=excluded.protocol,state='bound',revision=excluded.revision",
                (
                    ident,
                    session_id,
                    executable,
                    workspace,
                    home,
                    adapter.id,
                    adapter.protocol,
                    (previous["revision"] if previous else 0) + 1,
                ),
            )
            self.db.execute(
                "DELETE FROM session_rebuilds WHERE conversation=?", (ident,)
            )

    def rejected(self, ident):
        with self.db:
            self.db.execute(
                "DELETE FROM session_rebuilds WHERE conversation=?", (ident,)
            )
