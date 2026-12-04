"""本地自建发现条目。按条读写，与公开目录及对话数据分别维护。"""

import json
from datetime import datetime
from time import time
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID

from pydantic import Field, field_validator, model_validator

from .models import RequestModel
from .user_data import UserDataError

ShortText = Annotated[str, Field(max_length=160)]


class DiscoveryFields(RequestModel):
    category: Literal["competitions", "courses", "ai-tools", "research"]
    title: Annotated[str, Field(min_length=1, max_length=160)]
    url: Annotated[str, Field(min_length=1, max_length=2048)]
    publisher: ShortText = ""
    description: Annotated[str, Field(max_length=500)] = ""
    tags: list[ShortText] = Field(default_factory=list, max_length=8)
    registrationDeadline: datetime | None = None
    startsAt: datetime | None = None
    endsAt: datetime | None = None

    @field_validator("title", "publisher", "description", mode="before")
    @classmethod
    def trim(cls, value):
        return value.strip() if isinstance(value, str) else value

    @field_validator("registrationDeadline", "startsAt", "endsAt", mode="before")
    @classmethod
    def parse_date(cls, value):
        return datetime.fromisoformat(value) if isinstance(value, str) else value

    @field_validator("url")
    @classmethod
    def link(cls, value):
        value = value.strip()
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https"}
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or any(c.isspace() for c in value)
        ):
            raise ValueError("链接须为 HTTP 或 HTTPS 地址。")
        return value

    @field_validator("tags")
    @classmethod
    def unique_tags(cls, tags):
        return list(dict.fromkeys(t.strip() for t in tags if t.strip()))

    @model_validator(mode="after")
    def schedule(self):
        dates = [self.registrationDeadline, self.startsAt, self.endsAt]
        if any(d is not None and d.utcoffset() is None for d in dates):
            raise ValueError("时间必须包含时区。")
        if self.category != "competitions" and any(dates):
            raise ValueError("只有竞赛条目可以填写赛程。")
        if self.startsAt and self.endsAt and self.startsAt > self.endsAt:
            raise ValueError("结束时间不能早于开始时间。")
        return self


class DiscoveryEntry(DiscoveryFields):
    schemaVersion: Literal[1] = 1
    id: UUID
    revision: int = Field(ge=1)
    createdAt: int = Field(ge=0)
    updatedAt: int = Field(ge=0)


def validate_discovery_entries(db):
    """备份恢复兼容尚无该功能的旧库；已有条目必须全部通过校验。"""
    if not db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='discovery_entries'"
    ).fetchone():
        return
    for ident, revision, raw in db.execute(
        "SELECT id, revision, value FROM discovery_entries"
    ):
        entry = DiscoveryEntry.model_validate_json(raw)
        if str(entry.id) != ident or entry.revision != revision:
            raise ValueError("Invalid discovery entry identity or revision.")


class DiscoveryEntries:
    def __init__(self, user):
        self.user = user
        # 新增空表不转换或覆盖旧对象，重复启动保持已有数据。
        with user.lock, user.db:
            user.db.execute("""CREATE TABLE IF NOT EXISTS discovery_entries (
                id TEXT PRIMARY KEY, revision INTEGER NOT NULL, value TEXT NOT NULL
            )""")

    def snapshot(self):
        with self.user.lock:
            try:
                validate_discovery_entries(self.user.db)
                entries = [
                    json.loads(row[0])
                    for row in self.user.db.execute(
                        "SELECT value FROM discovery_entries ORDER BY json_extract(value, '$.createdAt') DESC, id"
                    )
                ]
            except ValueError as exc:
                raise UserDataError("本地发现内容未通过校验，原有数据已保留。") from exc
        return {"storeId": self.user.store_id, "entries": entries}

    def change(self, ident, value, expected_revision, store_id):
        if store_id != self.user.store_id:
            raise UserDataError(
                "用户数据目录已变化，请关闭表单并在当前目录重新操作。",
                "revision_conflict",
                409,
            )
        ident = str(UUID(str(ident)))
        with self.user.lock, self.user.db:
            self.user.db.execute("BEGIN IMMEDIATE")
            row = self.user.db.execute(
                "SELECT value FROM discovery_entries WHERE id=?", (ident,)
            ).fetchone()
            try:
                previous = DiscoveryEntry.model_validate_json(row[0]) if row else None
            except ValueError as exc:
                raise UserDataError("这条内容未通过校验，原有数据已保留。") from exc
            actual = previous.revision if previous else 0
            if actual != expected_revision:
                raise UserDataError(
                    "这条内容已在另一窗口修改或删除，请保留当前输入，关闭后重新编辑。",
                    "revision_conflict",
                    409,
                )
            revision = discovery_revision(self.user.db) + 1
            self.user.db.execute(
                "INSERT INTO metadata VALUES ('discoveryRevision',?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
                (str(revision),),
            )
            if value is None:
                self.user.db.execute(
                    "DELETE FROM discovery_entries WHERE id=?", (ident,)
                )
                self.user.db.execute(
                    "DELETE FROM discovery_favorites WHERE kind='local' AND resource=?",
                    (ident,),
                )
                saved = None
            else:
                now = int(time() * 1000)
                saved = DiscoveryEntry(
                    **value.model_dump(),
                    id=UUID(ident),
                    revision=revision,
                    createdAt=previous.createdAt if previous else now,
                    updatedAt=now,
                ).model_dump(mode="json")
                self.user.db.execute(
                    "INSERT INTO discovery_entries VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,value=excluded.value",
                    (ident, revision, json.dumps(saved, ensure_ascii=False)),
                )
        return {"storeId": self.user.store_id, "entry": saved}


def discovery_revision(db):
    row = db.execute(
        "SELECT value FROM metadata WHERE id='discoveryRevision'"
    ).fetchone()
    return int(row[0]) if row else 0


def restore_discovery_revisions(db, current_db):
    """恢复备份后发放新修订号，包含恢复前已经删除条目的修改历史。"""
    revision = max(discovery_revision(db), discovery_revision(current_db))
    if db.execute(
        "SELECT 1 FROM sqlite_master WHERE name='discovery_entries'"
    ).fetchone():
        for ident, raw in db.execute(
            "SELECT id,value FROM discovery_entries"
        ).fetchall():
            entry = DiscoveryEntry.model_validate_json(raw)
            revision = max(revision, entry.revision) + 1
            entry.revision = revision
            db.execute(
                "UPDATE discovery_entries SET revision=?,value=? WHERE id=?",
                (revision, entry.model_dump_json(), ident),
            )
    db.execute(
        "INSERT INTO metadata VALUES ('discoveryRevision',?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
        (str(revision),),
    )
