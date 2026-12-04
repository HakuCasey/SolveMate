"""本机服务领取待发送消息；关闭浏览器不会停止队列。"""

import json
import logging
import sqlite3
import time

from .acp import ConnectionError
from .execution_records import ExecutionRecords
from .material_converter import MaterialError
from .metadata import SCHEMA
from .models import TurnRequest
from .user_data import UserDataError, encoded

logger = logging.getLogger(__name__)


class ConversationQueue:
    def __init__(self, user, ai):
        self.user = user
        self.ai = ai
        self.db = user.db
        self.records = user.records
        self.executions = ExecutionRecords(user)
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS pending_questions (
                id TEXT PRIMARY KEY, conversation TEXT NOT NULL,
                position INTEGER NOT NULL, revision INTEGER NOT NULL,
                state TEXT NOT NULL, value TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS pending_questions_conversation
                ON pending_questions(conversation,position);
            CREATE TABLE IF NOT EXISTS paused_conversation_queues (
                conversation TEXT PRIMARY KEY, service_turn TEXT
            );
        """)
        columns = {
            row[1]
            for row in self.db.execute("PRAGMA table_info(paused_conversation_queues)")
        }
        if "service_turn" not in columns:
            self.db.execute(
                "ALTER TABLE paused_conversation_queues ADD COLUMN service_turn TEXT"
            )

    def service_plan(self, ident, selection=None):
        """网页预检与实际领取共用当前机器人选择和原生会话归属。"""
        header = self.records.entry(("conversations", "", ident))
        if not header or header["value"]["status"] != "active":
            raise UserDataError("此对话已归档或删除。")
        robot = self.records.entry(("robots", "", header["value"]["robotId"]))
        if not robot:
            raise UserDataError("此机器人已删除，请重新选择。")
        if selection is None:
            selection = robot["value"].get(
                "aiDefaults"
            ) or self.ai.store.preferences().get("defaultModel")
        if not selection or not selection.get("connectionId"):
            raise UserDataError("请先选择 AI 服务和模型。")
        target = selection["connectionId"]
        _, connection = self.ai.connections.resolve(target)
        model = selection.get("modelId") or connection["config"]["model"]
        option = next(
            (
                item
                for item in connection["detection"]["models"]
                if item["value"] == model
            ),
            None,
        )
        if not option:
            raise UserDataError("所选模型已不可用，请重新选择。")
        detection = connection["detection"]
        options = option.get(
            "reasoningOptions",
            detection["reasoningOptions"] if model == detection["currentModel"] else [],
        )
        default = option.get(
            "defaultReasoning",
            detection.get("currentReasoning", "")
            if model == detection["currentModel"]
            else "",
        )
        effort = selection.get("reasoningEffort")
        if effort is None:
            inherited = (
                connection["config"].get("reasoningEffort", "")
                if model == connection["config"]["model"]
                else default
            )
            effort = (
                inherited
                if inherited in {item["value"] for item in options}
                else default
            )
        if effort and effort not in {item["value"] for item in options}:
            raise UserDataError("所选推理等级已不可用，请重新选择。")
        plan = self.ai.session_switches.plan(ident, target)
        names = {item.id: item.short_name for item in self.ai.registry.adapters}
        change = plan["change"]
        return {
            **plan,
            "selection": {
                "connectionId": target,
                "modelId": model,
                "reasoningEffort": effort,
            },
            "fromName": names.get(
                change["fromConnectionId"], change["fromConnectionId"]
            )
            if change
            else "",
            "toName": names.get(target, target),
            "connectionRevision": connection["revision"],
        }

    def confirm_service(self, ident, expected, selection=None):
        plan = self.service_plan(ident, selection)
        if (
            plan["selection"] != expected["selection"]
            or plan["change"] != expected["change"]
        ):
            raise UserDataError(
                "会话或服务已改变，请重新确认。", "service_switch_changed", 409
            )
        self.ai.session_switches.confirm(
            ident, plan["selection"]["connectionId"], plan["change"]
        )
        return self.service_plan(ident, selection)

    def _service_wait(self, ident, rows):
        paused = self.db.execute(
            "SELECT service_turn FROM paused_conversation_queues WHERE conversation=?",
            (ident,),
        ).fetchone()
        # 只有实际领取消息被服务确认阻止时才提示，手动暂停不触发确认。
        if not paused or not paused["service_turn"]:
            return None
        row = next(
            (
                item
                for item in rows
                if item["id"] == paused["service_turn"]
                and item["state"] in {"initial", "waiting"}
            ),
            None,
        )
        if not row:
            return None
        try:
            plan = self.service_plan(ident)
            return {**plan, "turnId": row["id"]} if plan["needsConfirmation"] else None
        except (UserDataError, ConnectionError):
            return None

    def _items(self, ident):
        return self.db.execute(
            "SELECT rowid AS submitted,* FROM pending_questions WHERE conversation=? ORDER BY position,id",
            (ident,),
        ).fetchall()

    def state(self, ident):
        with self.user.lock:
            target = self.ai.steering_turn(ident)
            waiting = self._service_wait(ident, self._items(ident))
            return {
                **({"serviceChange": waiting} if waiting else {}),
                "paused": self._paused(ident),
                **({"canSteer": True} if target else {}),
                "items": [
                    {
                        "id": row["id"],
                        "submitted": row["submitted"],
                        "revision": row["revision"],
                        "text": value["text"],
                        **({"files": value["files"]} if value.get("files") else {}),
                        **(
                            {"imageIds": value["imageIds"]}
                            if value.get("imageIds")
                            else {}
                        ),
                        "references": value["references"],
                        "readingContext": value.get("readingContext"),
                        **(
                            {"delivery": row["state"]}
                            if row["state"] in {"steering", "unconfirmed"}
                            else {}
                        ),
                    }
                    for row in self._items(ident)
                    if row["state"] not in {"initial", "dispatching"}
                    for value in [json.loads(row["value"])]
                ],
            }

    def _paused(self, ident):
        return bool(
            self.db.execute(
                "SELECT 1 FROM paused_conversation_queues WHERE conversation=?",
                (ident,),
            ).fetchone()
        )

    def pause(self, ident):
        with self.user.lock, self.db:
            if self._items(ident):
                self.db.execute(
                    """INSERT INTO paused_conversation_queues (conversation) VALUES (?)
                       ON CONFLICT(conversation) DO UPDATE SET service_turn=NULL""",
                    (ident,),
                )

    def resume(self, ident):
        turns = self.ai.store.conversation_turns(ident)
        if (
            turns
            and turns[-1]["status"] != "running"
            and not self.checkpoint(self.ai.public_turn(turns[-1]))
        ):
            raise UserDataError(
                "上一条对话结果尚未保存，请重试。", "execution_save_failed", 503
            )
        with self.user.lock, self.db:
            self.db.execute(
                "DELETE FROM paused_conversation_queues WHERE conversation=?", (ident,)
            )
        self.advance(ident)

    def stage(self, turn):
        """问题、执行编号和待提交请求在同一事务落盘。"""
        ident = turn.conversationId
        self.ai.image_paths(turn)
        self.ai.validate_files(turn)
        message = self.records.entry(("messages", ident, turn.userMessageId))
        entry = self.records.entry(("turns", ident, turn.id))
        if (
            not message
            or not entry
            or message["value"]["content"] != turn.text
            or message["value"].get("imageIds", []) != turn.imageIds
            or message["value"].get("files", []) != [f.model_dump() for f in turn.files]
            or message["value"]["role"] != "user"
            or entry["value"]["userMessageId"] != turn.userMessageId
        ):
            raise UserDataError("提问与保存的消息不一致。")
        if entry["value"]["status"] != "running":
            return
        value = encoded(turn.model_dump(mode="json"))
        existing = self.db.execute(
            "SELECT value FROM pending_questions WHERE id=?", (turn.id,)
        ).fetchone()
        if existing:
            if existing[0] != value:
                raise self.user._record_conflict()
            return
        if (self._items(ident) and not self._paused(ident)) or self.db.execute(
            """
            SELECT 1 FROM application_records WHERE kind='turns' AND owner=? AND id<>?
            AND json_extract(value,'$.status')='running' LIMIT 1
        """,
            (ident, turn.id),
        ).fetchone():
            raise self.user._record_conflict()
        self.db.execute(
            "INSERT INTO pending_questions VALUES (?,?,-1,1,'initial',?)",
            (turn.id, ident, value),
        )

    def enqueue(self, ident, turn: TurnRequest, submitted_draft=None):
        if ident != turn.conversationId:
            raise UserDataError("消息所属对话不一致。")
        self.ai.image_paths(turn)
        self.ai.validate_files(turn)
        changes = []
        with self.user.lock, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            header = self.records.entry(("conversations", "", ident))
            if not header or header["value"]["status"] != "active":
                raise UserDataError("此对话已归档或删除。")
            rows = self._items(ident)
            value = encoded(turn.model_dump(mode="json"))
            existing = next((row for row in rows if row["id"] == turn.id), None)
            if existing:
                if existing["value"] != value:
                    raise self.user._record_conflict()
                return []
            if self.records.entry(("messages", ident, turn.userMessageId)):
                return []
            if len(rows) >= 100:
                raise UserDataError("待发送消息太多，请先发送或移除一些。")
            position = rows[-1]["position"] + 1 if rows else 0
            self.db.execute(
                "INSERT INTO pending_questions VALUES (?,?,?,1,'waiting',?)",
                (turn.id, ident, position, value),
            )
            if submitted_draft:
                key = submitted_draft["key"]
                if key != f"conversation:{ident}":
                    raise UserDataError("草稿所属对话不一致。")
                change = self.records.consume_draft(submitted_draft)
                if change:
                    self.records.put(("drafts", "", key), change["after"])
                    self.db.execute("DELETE FROM draft_writers WHERE draft=?", (key,))
                    self.db.execute("UPDATE state SET revision=revision+1 WHERE id=1")
                    changes.append(change)
        self.advance(ident)
        return changes

    def _take_draft(self, ident, row):
        """同一事务内保存普通草稿并移除队列项，原草稿只暂存、不覆盖。"""
        key = f"conversation:{ident}"
        before = self.records.entry(("drafts", "", key))
        current = before["value"] if before else {"text": "", "references": []}
        saved = list(current.get("savedDrafts", []))
        if current.get("text", "").strip() or any(
            current.get(field)
            for field in ("files", "imageIds", "references", "readingContext")
        ):
            saved.append({k: v for k, v in current.items() if k != "savedDrafts"})
        value = json.loads(row["value"])
        draft = {
            "text": value["text"],
            "references": [
                {"id": f"{row['id']}:{index}", "reference": reference}
                for index, reference in enumerate(value["references"])
            ],
            "readingContext": value.get("readingContext"),
            "research": value.get("research"),
            **{
                field: value[field]
                for field in ("files", "imageIds")
                if value.get(field)
            },
            **({"savedDrafts": saved} if saved else {}),
        }
        change = {
            "kind": "drafts",
            "owner": "",
            "id": key,
            "before": before,
            "after": {"position": 0, "value": draft},
        }
        self.user._check_chat_changes([change])
        changes = []
        if not self.records.entry(("root", "", "drafts")):
            root = {
                "kind": "root",
                "owner": "",
                "id": "drafts",
                "before": None,
                "after": {"position": 0, "value": {}},
            }
            self.records.put(("root", "", "drafts"), root["after"])
            changes.append(root)
        self.records.put(("drafts", "", key), change["after"])
        self.db.execute("DELETE FROM draft_writers WHERE draft=?", (key,))
        self.db.execute("DELETE FROM pending_questions WHERE id=?", (row["id"],))
        if not self._items(ident):
            self.db.execute(
                "DELETE FROM paused_conversation_queues WHERE conversation=?", (ident,)
            )
        self.db.execute("UPDATE state SET revision=revision+1 WHERE id=1")
        return [*changes, change]

    def take(self, ident, turn_id, revision, expected_draft):
        with self.user.lock, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            header = self.records.entry(("conversations", "", ident))
            if not header or header["value"]["status"] != "active":
                raise UserDataError("此对话已归档或删除。")
            row = next(
                (item for item in self._items(ident) if item["id"] == turn_id), None
            )
            if not row or row["revision"] != revision or row["state"] != "waiting":
                raise self.user._record_conflict()
            entry = self.records.entry(("drafts", "", f"conversation:{ident}"))
            current = entry["value"] if entry else {"text": "", "references": []}
            if current != expected_draft:
                raise self.user._record_conflict()
            return self._take_draft(ident, row)

    def remove(self, ident, turn_id, revision):
        with self.user.lock, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            row = next(
                (item for item in self._items(ident) if item["id"] == turn_id), None
            )
            if (
                not row
                or row["revision"] != revision
                or row["state"] not in {"waiting", "unconfirmed"}
            ):
                raise self.user._record_conflict()
            self.db.execute("DELETE FROM pending_questions WHERE id=?", (turn_id,))
            if not self._items(ident):
                self.db.execute(
                    "DELETE FROM paused_conversation_queues WHERE conversation=?",
                    (ident,),
                )
        self.advance(ident)

    async def steer(self, ident, turn_id, revision):
        target = self.ai.steering_turn(ident)
        if not target:
            raise UserDataError("当前回复已结束或暂停。", "steer_inactive", 409)
        with self.user.lock, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            row = next(
                (item for item in self._items(ident) if item["id"] == turn_id), None
            )
            if not row or row["revision"] != revision or row["state"] != "waiting":
                raise self.user._record_conflict()
            request = TurnRequest.model_validate_json(row["value"])
            if request.connectionId != target["connectionId"]:
                raise UserDataError(
                    "这条消息使用了不同的 AI 连接。", "steer_connection", 409
                )
            if request.model != target["model"]:
                raise UserDataError("这条消息使用了不同的模型。", "steer_model", 409)
            self.db.execute(
                "UPDATE pending_questions SET state='steering',revision=revision+1 WHERE id=?",
                (turn_id,),
            )
        try:
            await self.ai.steer(target, request)
            with self.user.lock, self.db:
                self.db.execute("BEGIN IMMEDIATE")
                change = self.executions.append_steering(
                    request, target, int(time.time() * 1000)
                )
                self.db.execute("DELETE FROM pending_questions WHERE id=?", (turn_id,))
        except (
            ConnectionError,
            MaterialError,
            sqlite3.Error,
            ValueError,
            OSError,
        ) as error:
            rejected = isinstance(error, MaterialError) or getattr(
                error, "code", ""
            ) in {
                "steer_inactive",
                "native_request_failed",
                "harness_error",
                "images_unsupported",
                "image_missing",
            }
            with self.user.lock, self.db:
                self.db.execute(
                    "UPDATE pending_questions SET state=?,revision=revision+1 WHERE id=?",
                    ("waiting" if rejected else "unconfirmed", turn_id),
                )
            if rejected:
                self.advance(ident)
                raise
            self.pause(ident)
            if self.ai.diagnostics:
                self.ai.diagnostics.record("steer_queued_question", "steer_unconfirmed")
            raise UserDataError(
                "无法确认引导是否送达，请先查看原会话。",
                "steer_unconfirmed",
                409,
            ) from error
        self.advance(ident)
        return [change] if change else []

    def reorder(self, ident, expected, ordered):
        with self.user.lock, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            rows = self._items(ident)
            current = [row["id"] for row in rows]
            if (
                current != expected
                or len(ordered) != len(current)
                or set(ordered) != set(current)
                or any(row["state"] in {"dispatching", "steering"} for row in rows)
            ):
                raise self.user._record_conflict()
            self.db.executemany(
                "UPDATE pending_questions SET position=? WHERE id=?",
                enumerate(ordered),
            )
        self.advance(ident)

    def _history(self, ident):
        rows = self.db.execute(
            """
            SELECT value FROM application_records
            WHERE kind='messages' AND owner=? ORDER BY position DESC LIMIT 24
        """,
            (ident,),
        ).fetchall()
        fields = {
            "id",
            "role",
            "content",
            "readingContext",
            "references",
            "research",
            "files",
        }
        return [
            {
                **{k: v for k, v in value.items() if k in fields},
                "content": value["content"][-5000:],
            }
            for row in reversed(rows)
            for value in [json.loads(row[0])]
        ]

    def _claim(self, ident, selected=None):
        with self.user.lock, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            rows = self._items(ident)
            paused = self._paused(ident)
            row = (
                next((row for row in rows if row["id"] == selected[0]), None)
                if selected
                else next((row for row in rows if row["state"] != "unconfirmed"), None)
            )
            if selected and (
                not paused
                or not row
                or row["revision"] != selected[1]
                or row["state"] != "waiting"
            ):
                raise self.user._record_conflict()
            header = self.records.entry(("conversations", "", ident))
            if (
                not row
                or any(item["state"] == "steering" for item in rows)
                or row["state"] in {"steering", "unconfirmed"}
                or (paused and not selected and row["state"] != "initial")
                or not header
                or header["value"]["status"] != "active"
            ):
                return None
            value = json.loads(row["value"])
            initial = row["state"] in {"initial", "dispatching"}
            # 正式发送尚未交给执行服务时，单条队列不能抢占。
            pending = self.db.execute(
                """
                SELECT id FROM application_records WHERE kind='turns' AND owner=?
                AND json_extract(value,'$.status')='running' ORDER BY position DESC LIMIT 1
            """,
                (ident,),
            ).fetchone()
            if pending and not initial:
                return None
            plan = self.service_plan(ident)
            if plan["needsConfirmation"]:
                self.db.execute(
                    """INSERT INTO paused_conversation_queues (conversation,service_turn)
                       VALUES (?,?) ON CONFLICT(conversation)
                       DO UPDATE SET service_turn=excluded.service_turn""",
                    (ident, row["id"]),
                )
                return None
            selection = plan["selection"]
            value.update(
                connectionId=selection["connectionId"],
                model=selection["modelId"],
                reasoningEffort=selection["reasoningEffort"],
                connectionRevision=plan["connectionRevision"],
            )
            if not initial:
                value["history"] = self._history(ident)
            metadata = header["value"]
            if metadata["aiConfig"] != selection:
                metadata.update(aiConfig=selection, revision=metadata["revision"] + 1)
                self.records.put(("conversations", "", ident), header)
                self.db.execute("UPDATE state SET revision=revision+1 WHERE id=1")
            metadata = header["value"]
            if metadata["robotId"] != value["teacher"]["id"]:
                raise UserDataError("对话的机器人已改变，请重新添加待发送消息。")
            value["conversationSnapshot"] = {
                key: item
                for key, item in metadata.items()
                if key in SCHEMA["$defs"]["ConversationMetadata"]["properties"]
            }
            value.pop("externalSessionId", None)
            value.pop("bindingRevision", None)
            if plan["change"]:
                value.pop("restartSession", None)
            binding = self.ai.session_switches.binding(ident, value["connectionId"])
            if binding and binding["external_id"]:
                value["externalSessionId"] = binding["external_id"]
                value["bindingRevision"] = binding["revision"]
            self.db.execute(
                "UPDATE pending_questions SET state='dispatching',value=? WHERE id=?",
                (encoded(value), row["id"]),
            )
            return value

    def send_selected(self, ident, turn_id, revision):
        self.advance(ident, (turn_id, revision))

    def advance(self, ident, selected=None):
        if any(turn["conversationId"] == ident for turn in self.ai.jobs.values()):
            if selected:
                raise UserDataError(
                    "请等当前回复结束后再发送。", "conversation_busy", 409
                )
            return
        value = None
        try:
            value = self._claim(ident, selected) if selected else self._claim(ident)
            if not value:
                if selected and not self._service_wait(ident, self._items(ident)):
                    raise UserDataError(
                        "请等当前回复结束后再发送。", "conversation_busy", 409
                    )
                return
            existing = self.ai.store.turn(value["id"])
            turn = (
                self.ai.public_turn(existing)
                if existing
                else self.ai.create_turn(TurnRequest.model_validate(value))
            )
            if not self.checkpoint(turn):
                self.pause(ident)
                return
            with self.user.lock, self.db:
                self.db.execute(
                    "DELETE FROM pending_questions WHERE id=?", (value["id"],)
                )
                if selected and not self._items(ident):
                    self.db.execute(
                        "DELETE FROM paused_conversation_queues WHERE conversation=?",
                        (ident,),
                    )
        except (UserDataError, ConnectionError, ValueError) as error:
            logger.warning(
                "Queued question could not be dispatched: %s", type(error).__name__
            )
            if value:
                with self.user.lock, self.db:
                    failed = self._fail_initial(ident, value["id"], error)
                    if failed:
                        return failed
                    self.db.execute(
                        "UPDATE pending_questions SET state='waiting' WHERE id=?",
                        (value["id"],),
                    )
            self.pause(ident)
            if selected:
                raise
            if self.ai.diagnostics:
                self.ai.diagnostics.record(
                    "send_queued_question", getattr(error, "code", "request_rejected")
                )

    def _fail_initial(self, ident, turn_id, error):
        key = ("turns", ident, turn_id)
        entry = self.records.entry(key)
        if not entry or entry["value"]["status"] != "running":
            return None
        self.db.execute("DELETE FROM pending_questions WHERE id=?", (turn_id,))
        value = {
            **entry["value"],
            "revision": entry["value"]["revision"] + 1,
            "status": "failed",
            "submissionStatus": "rejected",
            "phase": "finished",
            "error": str(error),
            "errorCode": getattr(error, "code", "request_rejected"),
            "completedAt": int(time.time() * 1000),
        }
        after = {**entry, "value": value}
        self.records.put(key, after)
        revision = self.db.execute(
            "UPDATE state SET revision=revision+1 WHERE id=1 RETURNING revision"
        ).fetchone()[0]
        self.pause(ident)
        return {
            "kind": "turns",
            "owner": ident,
            "id": turn_id,
            "before": entry,
            "after": after,
        }, revision

    def checkpoint(self, turn):
        try:
            self.executions.save(turn)
            return True
        except (sqlite3.Error, UserDataError, ValueError) as error:
            logger.error(
                "Failed to save execution in conversation: %s", type(error).__name__
            )
            if self.ai.diagnostics:
                self.ai.diagnostics.record(
                    "save_conversation_execution",
                    "execution_save_failed",
                    turnId=turn["id"],
                )
            return False

    def completed(self, turn):
        if not self.checkpoint(turn):
            self.pause(turn["conversationId"])
            return
        with self.user.lock, self.db:
            self.db.execute("DELETE FROM pending_questions WHERE id=?", (turn["id"],))
        if turn["status"] == "completed":
            self.advance(turn["conversationId"])
        else:
            self.pause(turn["conversationId"])

    def recover(self):
        with self.user.lock, self.db:
            # 旧版编辑状态只在升级/启动时转为草稿，重复启动不会重复生成。
            for row in self.db.execute(
                "SELECT * FROM pending_questions WHERE state='editing' ORDER BY position,id"
            ).fetchall():
                self._take_draft(row["conversation"], row)
        with self.user.lock, self.db:
            self.db.execute(
                """INSERT OR IGNORE INTO paused_conversation_queues (conversation)
                   SELECT DISTINCT conversation FROM pending_questions WHERE state='steering'"""
            )
            self.db.execute(
                "UPDATE pending_questions SET state='unconfirmed' WHERE state='steering'"
            )
        # 旧客户端可能离开页面，执行库已有结果但正式对话缺少这轮消息。
        for turn_id, ident, revision in self.ai.store.turn_revisions():
            with self.user.lock:
                header = self.records.entry(("conversations", "", ident))
                saved = self.executions.turn(ident, turn_id)
            if (
                header
                and header["value"]["status"] != "deleted"
                and (
                    not saved
                    or not saved["value"].get("snapshot")
                    or saved["value"]["revision"] < revision
                )
            ):
                self.checkpoint(self.ai.public_turn(self.ai.store.turn(turn_id)))
        for (ident,) in self.db.execute(
            "SELECT DISTINCT conversation FROM pending_questions"
        ).fetchall():
            turns = self.ai.store.conversation_turns(ident)
            rows = self._items(ident)
            with self.user.lock, self.db:
                for row in rows:
                    saved = self.executions.turn(ident, row["id"])
                    if saved and saved["value"].get("snapshot"):
                        self.db.execute(
                            "DELETE FROM pending_questions WHERE id=?", (row["id"],)
                        )
                rows = self._items(ident)
                if not rows:
                    self.db.execute(
                        "DELETE FROM paused_conversation_queues WHERE conversation=?",
                        (ident,),
                    )
            if not rows:
                continue
            if (
                turns
                and turns[-1]["status"] != "completed"
                and rows[0]["state"] != "initial"
            ):
                self.pause(ident)
            else:
                self.advance(ident)
