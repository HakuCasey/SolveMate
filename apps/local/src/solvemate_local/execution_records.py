"""将本机执行的受理和结束结果记入正式对话。"""

import json

from .metadata import SCHEMA, validate_metadata, validator
from .user_data import UserDataError


class ExecutionRecords:
    def __init__(self, user):
        self.user = user
        self.db = user.db
        self.records = user.records

    def turn(self, ident, turn_id):
        return self.records.entry(("turns", ident, turn_id))

    def history(self, ident, *, before_position=None):
        """直接发送和重试截止到原问题前，出队时读取已落盘的最新消息。"""
        rows = self.db.execute(
            """
            SELECT value FROM application_records
            WHERE kind='messages' AND owner=? AND (? IS NULL OR position < ?)
            ORDER BY position DESC LIMIT 24
            """,
            (ident, before_position, before_position),
        ).fetchall()
        supported = validator("SupportedReadingReference").is_valid
        history = []
        for row in reversed(rows):
            message = json.loads(row[0])
            item = {
                k: message[k]
                for k in ("id", "role", "research", "files")
                if message.get(k)
            }
            item["content"] = message["content"][-5000:]
            context = message.get("readingContext")
            if context and supported(context):
                item["readingContext"] = context
            references = message.get("references") or [message.get("reference")]
            item["references"] = [r for r in references if r and supported(r)]
            history.append(item)
        return history

    def _append(self, kind, ident, item_id, value, previous=None):
        position = (
            previous["position"]
            if previous
            else self.db.execute(
                "SELECT COALESCE(MAX(position), -1) + 1 FROM application_records "
                "WHERE kind=? AND owner=?",
                (kind, ident),
            ).fetchone()[0]
        )
        self.records.put((kind, ident, item_id), {"position": position, "value": value})

    @staticmethod
    def _update_binding(header, binding):
        if not binding:
            return
        bindings = header.get(
            "bindings", [header["binding"]] if header.get("binding") else []
        )
        existing = next(
            (
                item
                for item in bindings
                if item["connectionId"] == binding["connectionId"]
            ),
            None,
        )
        if existing and existing["revision"] >= binding["revision"]:
            return
        header["binding"] = None
        header["bindings"] = [item for item in bindings if item is not existing] + [
            binding
        ]

    def save(self, turn):
        ident, turn_id = turn["conversationId"], turn["id"]
        with self.user.lock, self.db:
            self.db.execute("BEGIN IMMEDIATE")
            header_entry = self.records.entry(("conversations", "", ident))
            if not header_entry or header_entry["value"]["status"] == "deleted":
                return
            header = header_entry["value"]
            if header["robotId"] and header["robotId"] != turn["teacher"]["id"]:
                raise UserDataError("回复对应的机器人与当前对话不一致。")
            previous = self.turn(ident, turn_id)
            if (
                previous
                and previous["value"].get("snapshot")
                and (
                    previous["value"]["revision"] >= turn["revision"]
                    or previous["value"]["status"] not in {"running", "unconfirmed"}
                    and turn["status"] == "running"
                )
            ):
                return
            question_id = turn["userMessageId"]
            if not self.records.entry(("messages", ident, question_id)):
                question = {
                    "id": question_id,
                    "role": "user",
                    "content": turn["text"],
                    "createdAt": turn["startedAt"],
                    "turnId": turn_id,
                    **{
                        key: turn[key]
                        for key in (
                            "research",
                            "reference",
                            "references",
                            "readingContext",
                            "imageIds",
                            "files",
                        )
                        if turn.get(key)
                    },
                }
                self._append("messages", ident, question_id, question)
            if turn["content"]:
                reply_id = turn["assistantMessageId"]
                self._append(
                    "messages",
                    ident,
                    reply_id,
                    {
                        "id": reply_id,
                        "role": "assistant",
                        "content": turn["content"],
                        "createdAt": turn.get("completedAt", turn["startedAt"]),
                        "turnId": turn_id,
                        "botId": turn["teacher"]["id"],
                        "botName": turn["teacher"]["name"],
                        "botIcon": turn["teacher"]["icon"],
                        "model": turn["model"],
                    },
                    self.records.entry(("messages", ident, reply_id)),
                )
            fields = SCHEMA["$defs"]["SessionTurn"]["properties"]
            summary = {
                key: value
                for key, value in turn.items()
                if key in fields and value is not None
            }
            summary.update(
                snapshot=turn["snapshot"],
                dispatch=turn["dispatch"],
                reportedModelId=turn["reportedModelId"],
            )
            if previous:
                summary["startedAt"] = previous["value"]["startedAt"]
            validate_metadata("SessionTurn", summary)
            self._append("turns", ident, turn_id, summary, previous)
            self._update_binding(header, turn.get("binding"))
            activity = turn.get("completedAt", turn["lastActivityAt"])
            header.update(
                revision=header["revision"] + 1,
                example=False,
                updatedAt=max(header["updatedAt"], activity),
                lastActivityAt=max(header["lastActivityAt"] or 0, activity),
            )
            if not header["aiConfig"]["connectionId"]:
                header["aiConfig"] = {
                    "connectionId": turn["connectionId"],
                    "modelId": turn["snapshot"]["requestedModelId"],
                    "reasoningEffort": turn["snapshot"]["reasoningEffort"],
                }
            self.records.put(("conversations", "", ident), header_entry)
            self.db.execute("UPDATE state SET revision=revision+1 WHERE id=1")

    def append_steering(self, request, current_turn, received_at):
        ident, message_id = request.conversationId, request.userMessageId
        key = ("messages", ident, message_id)
        previous = self.records.entry(key)
        if previous:
            return None
        value = {
            "id": message_id,
            "role": "user",
            "content": request.text,
            "createdAt": received_at,
            "turnId": current_turn["id"],
            **{
                key: field
                for key, field in request.model_dump(
                    include={
                        "references",
                        "readingContext",
                        "research",
                        "imageIds",
                        "files",
                    }
                ).items()
                if field
            },
        }
        self._append("messages", ident, message_id, value)
        self.db.execute("UPDATE state SET revision=revision+1 WHERE id=1")
        return {
            "kind": "messages",
            "owner": ident,
            "id": message_id,
            "before": None,
            "after": self.records.entry(key),
        }

    def read(self, ident, turn_id):
        with self.user.lock, self.db:
            self.db.execute("BEGIN")
            header = self.records.entry(("conversations", "", ident))
            turn = self.turn(ident, turn_id)
            changes = []
            if header and header["value"]["status"] != "deleted" and turn:
                entries = [
                    ("conversations", "", ident, header),
                    ("turns", ident, turn_id, turn),
                ]
                for message_id in (
                    turn["value"]["userMessageId"],
                    turn_id + "-assistant",
                ):
                    message = self.records.entry(("messages", ident, message_id))
                    if message:
                        entries.append(("messages", ident, message_id, message))
                changes = [
                    {
                        "kind": kind,
                        "owner": owner,
                        "id": key,
                        "before": None,
                        "after": value,
                    }
                    for kind, owner, key, value in entries
                ]
            revision = self.db.execute(
                "SELECT revision FROM state WHERE id=1"
            ).fetchone()
            return {
                "storeId": self.user.store_id,
                "revision": revision[0] if revision else 0,
                "changes": changes,
            }
