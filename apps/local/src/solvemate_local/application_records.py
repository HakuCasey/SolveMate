"""SQLite 记录的拆分与组装。工作区视图不作为写入单元。"""

import json
import time
from copy import deepcopy

DATABASE_VERSION = 4
# 已打开的旧版进程也会按记录格式拒绝写入。
RECORD_MARKER = {"schemaVersion": 6, "recordStorage": DATABASE_VERSION}
LEGACY_MARKERS = tuple(
    {"schemaVersion": 5, "recordStorage": version} for version in (2, 3, 4)
)
DELTA_HISTORY = 2048

LISTS = {
    "robots": ("robots",),
    "subjects": ("subjects",),
    "notebooks": ("noteLibrary", "notebooks"),
    "notes": ("noteLibrary", "notes"),
    "noteTags": ("noteLibrary", "customTags"),
    "skills": ("questionResearch", "skills"),
}
MAPS = {
    "drafts": ("drafts",),
    "skillDrafts": ("skillDrafts",),
    "positions": ("readingProgress", "positions"),
    "documents": ("readingProgress", "documents"),
}
ORDERED = frozenset((*LISTS, "conversations", "messages", "turns"))


def dumps(value):
    return json.dumps(
        value,
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    )


def partition(value):
    root = dict(value)
    for key in ("noteLibrary", "questionResearch", "readingProgress"):
        if key in root:
            root[key] = dict(root[key])
    rows = {}

    def take(path, empty):
        parent = root if len(path) == 1 else root.get(path[0], {})
        key = path[-1]
        if key not in parent:
            return empty
        items = parent[key]
        parent[key] = empty
        return items

    for kind, path in LISTS.items():
        for position, item in enumerate(take(path, [])):
            rows[(kind, "", item["id"])] = (position, item)
    for kind, path in MAPS.items():
        for ident, item in take(path, {}).items():
            rows[(kind, "", ident)] = (0, item)
    for position, conversation in enumerate(take(("conversations",), [])):
        ident = conversation["id"]
        header = dict(conversation)
        for kind in ("messages", "turns"):
            for index, item in enumerate(header.pop(kind)):
                rows[(kind, ident, item["id"])] = (index, item)
        rows[("conversations", "", ident)] = (position, header)
    rows.update({("root", "", key): (0, item) for key, item in root.items()})
    return rows


class ApplicationRecords:
    def __init__(self, db):
        self.db = db

    def create(self):
        # 启动与恢复旧备份时清理已停用的内置内容指纹，不读取旧值。
        self.db.execute("DELETE FROM metadata WHERE id='builtinContent'")
        self.db.execute("""
            CREATE TABLE IF NOT EXISTS application_records (
                kind TEXT NOT NULL,
                owner TEXT NOT NULL,
                id TEXT NOT NULL,
                position INTEGER NOT NULL,
                value TEXT NOT NULL,
                PRIMARY KEY (kind, owner, id)
            ) WITHOUT ROWID
        """)
        self.db.execute("""
            CREATE TABLE IF NOT EXISTS submitted_draft_writes (
                id TEXT PRIMARY KEY, expires INTEGER NOT NULL
            )
        """)
        self.db.execute("""
            CREATE TABLE IF NOT EXISTS draft_writers (
                draft TEXT PRIMARY KEY, write_id TEXT NOT NULL
            )
        """)
        self.db.execute(
            "CREATE INDEX IF NOT EXISTS application_record_order ON application_records(kind,owner,position,id)"
        )
        self.db.execute("""
            CREATE TABLE IF NOT EXISTS application_changes (
                kind TEXT NOT NULL, owner TEXT NOT NULL, id TEXT NOT NULL,
                revision INTEGER NOT NULL, PRIMARY KEY(kind, owner, id)
            ) WITHOUT ROWID
        """)
        self.db.execute(
            "CREATE INDEX IF NOT EXISTS application_change_revision ON application_changes(revision)"
        )
        revision = "COALESCE((SELECT revision FROM state WHERE id=1), 0) + 1"
        # 变更表只保存编号，与正式记录一同提交，也记录已删除编号。
        for event, row, value_test, order_test in (
            ("INSERT", "new", "1", "1"),
            ("DELETE", "old", "1", "1"),
            ("UPDATE", "new", "new.value<>old.value", "new.position<>old.position"),
        ):
            self.db.execute(f"""
                CREATE TRIGGER IF NOT EXISTS application_change_{event.lower()}
                AFTER {event} ON application_records BEGIN
                    INSERT INTO application_changes
                    SELECT {row}.kind, {row}.owner, {row}.id, {revision} WHERE {value_test}
                    ON CONFLICT(kind,owner,id) DO UPDATE SET revision=excluded.revision;
                    INSERT INTO application_changes
                    SELECT 'order', {row}.owner, {row}.kind, {revision}
                    WHERE {row}.kind NOT IN ('root','drafts','positions','documents') AND ({order_test})
                    ON CONFLICT(kind,owner,id) DO UPDATE SET revision=excluded.revision;
                END
            """)
        self.db.execute(f"""
            CREATE TRIGGER IF NOT EXISTS application_change_cleanup
            AFTER UPDATE OF revision ON state WHEN new.revision % 128 = 0 BEGIN
                DELETE FROM application_changes WHERE revision <= new.revision - {DELTA_HISTORY};
            END
        """)

    def reset_changes(self, revision):
        self.db.execute("DELETE FROM application_changes")
        self.db.execute(
            "INSERT OR REPLACE INTO metadata VALUES ('recordsDeltaFloor', ?)",
            (str(revision),),
        )

    def order(self, kind, owner):
        return [
            row[0]
            for row in self.db.execute(
                "SELECT id FROM application_records WHERE kind=? AND owner=? ORDER BY position,id",
                (kind, owner),
            )
        ]

    def apply_order(self, kind, owner, ids):
        self.db.executemany(
            """
            UPDATE application_records SET position=?
            WHERE kind=? AND owner=? AND id=? AND position<>?
        """,
            (
                (position, kind, owner, ident, position)
                for position, ident in enumerate(ids)
            ),
        )

    def next_position(self, kind, owner, first=False):
        limit, step = ("MIN", -1) if first else ("MAX", 1)
        current = self.db.execute(
            f"SELECT {limit}(position) FROM application_records WHERE kind=? AND owner=?",
            (kind, owner),
        ).fetchone()[0]
        return 0 if current is None else current + step

    def order_change(self, kind, owner):
        return {
            "kind": "order",
            "owner": owner,
            "id": kind,
            "before": None,
            "after": {"position": 0, "value": self.order(kind, owner)},
        }

    def changes_since(self, since, revision):
        floor = self.db.execute(
            "SELECT value FROM metadata WHERE id='recordsDeltaFloor'"
        ).fetchone()
        if since > revision or since < max(
            int(floor[0]) if floor else 0, revision - DELTA_HISTORY
        ):
            return None
        rows = self.db.execute(
            """
            SELECT changes.kind, changes.owner, changes.id, records.position, records.value
            FROM application_changes AS changes
            LEFT JOIN application_records AS records USING(kind, owner, id)
            WHERE changes.revision > ? AND changes.revision <= ?
            ORDER BY changes.revision, changes.kind, changes.owner, changes.id LIMIT 4097
        """,
            (since, revision),
        ).fetchall()
        if len(rows) > 4096:
            return None
        return [
            self.order_change(ident, owner)
            if kind == "order"
            else {
                "kind": kind,
                "owner": owner,
                "id": ident,
                "before": None,
                "after": {"position": position, "value": json.loads(value)}
                if value is not None
                else None,
            }
            for kind, owner, ident, position, value in rows
        ]

    def collection_root_changes(self, collections=None):
        """集合结构由存储层维护；只根据现存条目补齐空容器，不推测业务元数据。"""
        collections = (
            collections
            if collections is not None
            else LISTS | MAPS | {"conversations": ("conversations",)}
        )
        kinds = set(collections)
        present = {
            row[0]
            for row in self.db.execute(
                "SELECT DISTINCT kind FROM application_records WHERE kind IN ("
                + ",".join("?" for _ in kinds)
                + ")",
                tuple(kinds),
            )
        }
        roots = {}
        for kind in sorted(present):
            path = collections[kind]
            ident = path[0]
            if ident in roots:
                continue
            before = self.entry(("root", "", ident))
            value = deepcopy(before["value"]) if before else None
            nested = [(k, p) for k, p in collections.items() if p[0] == ident]
            if len(path) == 1:
                empty = {} if kind in MAPS else []
                if before and not isinstance(value, type(empty)):
                    raise ValueError(f"Invalid collection root: {ident}")
                after = value if before else empty
            else:
                if before and not isinstance(value, dict):
                    raise ValueError(f"Invalid collection root: {ident}")
                after = value if before else {}
                for child_kind, child in nested:
                    empty = {} if child_kind in MAPS else []
                    if child[1] in after and not isinstance(
                        after[child[1]], type(empty)
                    ):
                        raise ValueError(f"Invalid collection root: {ident}.{child[1]}")
                    after.setdefault(child[1], empty)
            roots[ident] = {
                "kind": "root",
                "owner": "",
                "id": ident,
                "before": before,
                "after": {
                    "position": before["position"] if before else 0,
                    "value": after,
                },
            }
        return [
            change for change in roots.values() if change["before"] != change["after"]
        ]

    def read(self, *, legacy=False):
        lists = (
            {key: path for key, path in LISTS.items() if key != "skills"}
            | {"tools": ("questionResearch", "tools")}
            if legacy
            else LISTS
        )
        # 先重建可确定的结构，才能进入现有升级校验；读取本身不修改数据库。
        repaired = {
            change["id"]: change["after"]["value"]
            for change in self.collection_root_changes(
                lists | MAPS | {"conversations": ("conversations",)}
            )
        }
        value = dict(repaired)
        conversations = {}
        for kind, owner, ident, content in self.db.execute("""
            SELECT kind, owner, id, value FROM application_records
            ORDER BY CASE kind WHEN 'root' THEN 0 WHEN 'conversations' THEN 1 ELSE 2 END,
                     kind, owner, position, id
        """):
            item = json.loads(content)
            if kind == "root":
                value[ident] = repaired.get(ident, item)
            elif kind == "conversations":
                conversation = {**item, "messages": [], "turns": []}
                conversations[ident] = conversation
                value["conversations"].append(conversation)
            elif kind in ("messages", "turns"):
                if owner not in conversations:
                    raise ValueError(
                        f"Missing conversation for application record: {owner}"
                    )
                conversations[owner][kind].append(item)
            else:
                path = (lists | MAPS).get(kind)
                if path is None:
                    raise ValueError(f"Unknown application record kind: {kind}")
                parent = value if len(path) == 1 else value[path[0]]
                if kind in lists:
                    parent[path[-1]].append(item)
                else:
                    parent[path[-1]][ident] = item
        return value

    def replace(self, value, revision):
        """整份写入只用于初次建立、导入和从旧版本迁移。"""
        rows = partition(value)
        keys = set(self.db.execute("SELECT kind,owner,id FROM application_records"))
        self.db.executemany(
            "DELETE FROM application_records WHERE kind=? AND owner=? AND id=?",
            (tuple(key) for key in keys if tuple(key) not in rows),
        )
        self.db.executemany(
            """
            INSERT INTO application_records VALUES (?,?,?,?,?)
            ON CONFLICT(kind,owner,id) DO UPDATE SET
                position=excluded.position, value=excluded.value
            WHERE position<>excluded.position OR value<>excluded.value
            """,
            ((*key, position, dumps(item)) for key, (position, item) in rows.items()),
        )
        self.db.execute(
            "INSERT OR REPLACE INTO state VALUES (1,?,?)",
            (dumps(RECORD_MARKER), revision),
        )
        # 整份迁移也要清理已不存在草稿的写入标识，与逐项删除保持一致。
        self.db.execute(
            """DELETE FROM draft_writers WHERE NOT EXISTS (
                SELECT 1 FROM application_records
                WHERE kind='drafts' AND owner='' AND id=draft_writers.draft
            )"""
        )
        self.reset_changes(revision)
        self.db.execute(f"PRAGMA user_version={DATABASE_VERSION}")

    def load(self, raw):
        value = json.loads(raw)
        return (
            self.read(legacy=value in LEGACY_MARKERS and value["recordStorage"] < 4)
            if value in (RECORD_MARKER, *LEGACY_MARKERS)
            else value
        )

    def entry(self, key):
        row = self.db.execute(
            "SELECT position,value FROM application_records WHERE kind=? AND owner=? AND id=?",
            key,
        ).fetchone()
        return {"position": row[0], "value": json.loads(row[1])} if row else None

    def put(self, key, entry):
        if entry is None:
            self.db.execute(
                "DELETE FROM application_records WHERE kind=? AND owner=? AND id=?", key
            )
        else:
            self.db.execute(
                """INSERT INTO application_records VALUES (?,?,?,?,?)
                ON CONFLICT(kind,owner,id) DO UPDATE SET position=excluded.position, value=excluded.value""",
                (*key, entry["position"], dumps(entry["value"])),
            )

    def consume_draft(self, submitted):
        ident = submitted["key"]
        key = ("drafts", "", ident)
        write_id = submitted.get("supersededWriteId")
        if write_id:
            now = int(time.time())
            self.db.execute(
                "DELETE FROM submitted_draft_writes WHERE expires<?", (now,)
            )
            self.db.execute(
                "INSERT OR IGNORE INTO submitted_draft_writes VALUES (?,?)",
                (write_id, now + 86400),
            )
        entry = self.entry(key)
        if not entry:
            return None
        writer = self.db.execute(
            "SELECT write_id FROM draft_writers WHERE draft=?", (ident,)
        ).fetchone()
        value = entry["value"]
        text = value["text"]
        sent = set(submitted["referenceIds"])
        references = [item for item in value["references"] if item["id"] not in sent]
        sent_files = set(submitted.get("fileIds", []))
        files = [f for f in value.get("files", []) if f["id"] not in sent_files]
        sent_images = set(submitted.get("imageIds", []))
        images = [
            ident for ident in value.get("imageIds", []) if ident not in sent_images
        ]
        if (writer and writer[0] == write_id) or text.strip() == submitted[
            "text"
        ].strip():
            text = ""
        updated = {"text": text, "references": references}
        for field in ("research", "savedDrafts"):
            if field in value:
                updated[field] = value[field]
        if images:
            updated["imageIds"] = images
        if files:
            updated["files"] = files
        if updated == value:
            return None
        after = (
            {"position": 0, "value": updated}
            if text.strip()
            or references
            or images
            or files
            or "research" in updated
            or updated.get("savedDrafts")
            else None
        )
        return {
            "kind": "drafts",
            "owner": "",
            "id": ident,
            "before": entry,
            "after": after,
        }
