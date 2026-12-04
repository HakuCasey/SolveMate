"""发现收藏按来源和稳定编号保存；收藏不复制目录内容或下载文件。"""

from typing import Literal
from urllib.parse import urlsplit

from pydantic import Field, model_validator

from .models import RequestModel
from .user_data import UserDataError


class FavoriteIdentity(RequestModel):
    source: str = Field(max_length=2048)
    kind: Literal["discovery", "material", "skill", "local"]
    resourceId: str = Field(min_length=1, max_length=1024)

    @model_validator(mode="after")
    def identity(self):
        if self.kind == "local":
            if self.source:
                raise ValueError("本地收藏不使用远端来源。")
        else:
            parsed = urlsplit(self.source)
            if (
                parsed.scheme not in {"http", "https"}
                or not parsed.hostname
                or parsed.username
                or parsed.password
                or parsed.query
                or parsed.fragment
                or any(c.isspace() for c in self.source)
            ):
                raise ValueError("收藏来源须为有效的内容服务地址。")
            self.source = self.source.rstrip("/")
        return self


class FavoriteWrite(FavoriteIdentity):
    storeId: str = Field(min_length=1)
    saved: bool


def validate_discovery_favorites(db):
    # 首次升级或恢复旧备份时允许没有收藏表；已有内容必须通过校验。
    if not db.execute(
        "SELECT 1 FROM sqlite_master WHERE name='discovery_favorites'"
    ).fetchone():
        return
    for source, kind, ident in db.execute(
        "SELECT source,kind,resource FROM discovery_favorites"
    ):
        value = FavoriteIdentity(source=source, kind=kind, resourceId=ident)
        if value.source != source:
            raise ValueError("Invalid discovery favorite source.")


class DiscoveryFavorites:
    def __init__(self, user):
        self.user = user
        with user.lock, user.db:
            user.db.execute("""CREATE TABLE IF NOT EXISTS discovery_favorites (
                source TEXT NOT NULL, kind TEXT NOT NULL, resource TEXT NOT NULL,
                PRIMARY KEY(source,kind,resource)
            )""")

    def snapshot(self):
        with self.user.lock:
            try:
                validate_discovery_favorites(self.user.db)
            except ValueError as exc:
                raise UserDataError("收藏数据未通过校验，原有数据已保留。") from exc
            entries = [
                {"source": source, "kind": kind, "resourceId": ident}
                for source, kind, ident in self.user.db.execute(
                    "SELECT source,kind,resource FROM discovery_favorites ORDER BY source,kind,resource"
                )
            ]
            return {"storeId": self.user.store_id, "entries": entries}

    def change(self, value: FavoriteWrite):
        with self.user.lock, self.user.db:
            if value.storeId != self.user.store_id:
                raise UserDataError(
                    "用户数据目录已变化，请重新读取后再收藏。",
                    "revision_conflict",
                    409,
                )
            self.user.db.execute("BEGIN IMMEDIATE")
            if (
                value.saved
                and value.kind == "local"
                and not self.user.db.execute(
                    "SELECT 1 FROM discovery_entries WHERE id=?", (value.resourceId,)
                ).fetchone()
            ):
                raise UserDataError(
                    "这条内容已删除，请刷新后重试。", "content_missing", 404
                )
            key = (value.source, value.kind, value.resourceId)
            # 明确设置目标状态，重复请求幂等；不同条目的写入互不覆盖。
            if value.saved:
                self.user.db.execute(
                    "INSERT OR IGNORE INTO discovery_favorites VALUES (?,?,?)", key
                )
            else:
                self.user.db.execute(
                    "DELETE FROM discovery_favorites WHERE source=? AND kind=? AND resource=?",
                    key,
                )
            return {
                "storeId": self.user.store_id,
                "entry": FavoriteIdentity(
                    source=value.source, kind=value.kind, resourceId=value.resourceId
                ).model_dump(),
                "saved": value.saved,
            }
