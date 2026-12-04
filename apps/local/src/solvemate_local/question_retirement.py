"""一次性移除旧题目库。只根据结构化关联识别，不匹配正文或标题。"""

import json


def question_target(value):
    return isinstance(value, dict) and (
        value.get("kind") in ("questions", "question")
        or ("questionId" in value and ("materialId" in value or "courseId" in value))
        or str(value.get("materialId", "")).endswith(":questions")
    )


def contains_question(value):
    if isinstance(value, dict):
        return question_target(value) or any(
            contains_question(v) for v in value.values()
        )
    return isinstance(value, list) and any(contains_question(v) for v in value)


def retired_conversations(value):
    return {
        c["id"] for c in (value or {}).get("conversations", []) if contains_question(c)
    }


def retired_key(key, deleted=()):
    if key.startswith("question:") or ":questions" in key:
        return True
    if key.startswith("content:"):
        try:
            return json.loads(key[8:])[2] == "questions"
        except (ValueError, TypeError, IndexError):
            return False
    return any(key in (ident, f"conversation:{ident}") for ident in deleted)


def clean_links(value, deleted=()):
    """删除失效来源，保留笔记正文及其他有效引用。"""
    if isinstance(value, list):
        return [
            clean_links(item, deleted)
            for item in value
            if not (
                question_target(item)
                or isinstance(item, dict)
                and (
                    item.get("conversationId") in deleted
                    or isinstance(item.get("message"), dict)
                    and item["message"].get("conversationId") in deleted
                    or any(
                        question_target(item.get(k))
                        for k in ("selection", "material", "source")
                    )
                )
            )
        ]
    if not isinstance(value, dict):
        return value
    result = {}
    for key, item in value.items():
        if key == "notes" and isinstance(item, list):
            result[key] = [clean_links(note, deleted) for note in item]
            continue
        if key == "answerVisible":
            continue
        if key in ("source", "excerpt", "reference") and (
            contains_question(item)
            or isinstance(item, dict)
            and isinstance(item.get("message"), dict)
            and item["message"].get("conversationId") in deleted
        ):
            continue
        if key == "questionId" and "courseId" in value:
            continue
        if key in (
            "selection",
            "materialSelection",
            "material",
            "location",
        ) and question_target(item):
            result[key] = None
        elif key in ("positions", "documents", "drafts", "references") and isinstance(
            item, dict
        ):
            result[key] = {
                k: clean_links(v, deleted)
                for k, v in item.items()
                if not retired_key(k, deleted)
                and not (key == "drafts" and contains_question(v))
            }
        else:
            result[key] = clean_links(item, deleted)
    return result


def retire_records(value):
    deleted = retired_conversations(value)
    result = clean_links(value, deleted)
    result["conversations"] = [
        c for c in result.get("conversations", []) if c["id"] not in deleted
    ]
    if not result.get("selection"):
        result["selection"] = {
            "courseId": "calculus",
            "kind": "textbooks",
            "itemId": "B001",
            "version": "example-1",
            "pageNumber": 1,
        }
    for robot in result.get("robots", []):
        robot["skills"] = [s for s in robot.get("skills", []) if s != "questions"]
    if "officialMaterials" in result:
        result["officialMaterials"] = [
            m
            for m in result["officialMaterials"]
            if not question_target(m)
            and not str(m.get("id", "")).endswith(":questions")
        ]
    return result


def has_table(db, name):
    return (
        db is not None
        and db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
        ).fetchone()
        is not None
    )


def retirement_ids(value, db=None, ai_db=None):
    deleted = retired_conversations(value)
    for connection, table in ((db, "pending_questions"), (ai_db, "turns")):
        if has_table(connection, table):
            for (raw,) in connection.execute(f"SELECT value FROM {table}"):
                item = json.loads(raw)
                if contains_question(item) and item.get("conversationId"):
                    deleted.add(item["conversationId"])
    return deleted


def retire_database(db, deleted, *, ai=False):
    """由调用方控制事务；不操作第三方 Harness 的数据库或会话。"""
    tables = (
        (("turns", "conversation_id"), ("bindings", "conversation_id"))
        if ai
        else (
            ("pending_questions", "conversation"),
            ("paused_conversation_queues", "conversation"),
        )
    )
    for table, column in tables:
        if has_table(db, table):
            db.executemany(
                f"DELETE FROM {table} WHERE {column}=?", ((ident,) for ident in deleted)
            )
    if not ai and has_table(db, "materials"):
        ids = [
            ident
            for ident, raw in db.execute("SELECT id,value FROM materials")
            if question_target(json.loads(raw)) or ident.endswith(":questions")
        ]
        for table, column in (
            ("material_versions", "material"),
            ("material_removed_copies", "material"),
            ("materials", "id"),
        ):
            if has_table(db, table):
                db.executemany(
                    f"DELETE FROM {table} WHERE {column}=?", ((ident,) for ident in ids)
                )
    if not ai and has_table(db, "metadata"):
        for key, raw in db.execute(
            "SELECT id,value FROM metadata WHERE id LIKE 'list-order:%'"
        ).fetchall():
            scope = key[len("list-order:") :]
            if retired_key(scope, deleted) or '"questions"' in scope:
                db.execute("DELETE FROM metadata WHERE id=?", (key,))
                continue
            ids = json.loads(raw)
            kept = [ident for ident in ids if not retired_key(ident, deleted)]
            if kept != ids:
                db.execute(
                    "UPDATE metadata SET value=? WHERE id=?", (json.dumps(kept), key)
                )
    if not ai and has_table(db, "draft_writers"):
        for (key,) in db.execute("SELECT draft FROM draft_writers").fetchall():
            if retired_key(key, deleted):
                db.execute("DELETE FROM draft_writers WHERE draft=?", (key,))


def prepare_file_retirement(root, db):
    """删除旧包前先保留 PDF 文件；待数据库提交后再移除已登记的旧文件。"""
    from pathlib import Path
    from zipfile import ZipFile

    from .user_data import atomic_write

    root = Path(root)
    pending = set()
    prior = db.execute(
        "SELECT value FROM metadata WHERE id='questionRetirementFiles'"
    ).fetchone()
    if prior:
        pending.update(json.loads(prior[0]))
    if has_table(db, "versions"):
        for course, version, raw in db.execute(
            "SELECT course,version,manifest FROM versions"
        ).fetchall():
            manifest = json.loads(raw)
            if not any(f.get("kind") == "questions" for f in manifest.get("files", [])):
                continue
            directory = root / "community" / course / version
            if not directory.resolve().is_relative_to((root / "community").resolve()):
                raise ValueError("Invalid retired package path.")
            package = directory / "package.zip"
            if package.is_file():
                with ZipFile(package) as archive:
                    for entry in manifest["files"]:
                        target = directory / "files" / entry["path"]
                        if not target.resolve().is_relative_to(
                            (directory / "files").resolve()
                        ):
                            raise ValueError("Invalid retired package entry.")
                        if entry["kind"] == "questions":
                            pending.add(target.relative_to(root).as_posix())
                        elif not target.exists():
                            atomic_write(target, archive.read(entry["path"]))
                pending.add(package.relative_to(root).as_posix())
            db.execute(
                "DELETE FROM heads WHERE course=? AND version=?", (course, version)
            )
            db.execute(
                "DELETE FROM versions WHERE course=? AND version=?", (course, version)
            )
    community = root / "community"
    if community.exists():
        for file in community.glob("*/*/files/questions/*.json"):
            pending.add(file.relative_to(root).as_posix())
        # 旧课程记忆属于社区内容，不是用户笔记；只去掉已下线的题号关联。
        for file in community.glob("*/*/files/memory/*.json"):
            value = json.loads(file.read_text(encoding="utf-8"))
            changed = False
            for point in value.get("points", []):
                if "question_ids" in point.get("source", {}):
                    point["source"].pop("question_ids")
                    changed = True
            if changed:
                backup = (
                    root
                    / "backups"
                    / "before-question-retirement"
                    / file.relative_to(root)
                )
                if not backup.exists():
                    atomic_write(backup, file.read_bytes())
                atomic_write(
                    file, json.dumps(value, ensure_ascii=False).encode("utf-8")
                )
    db.execute(
        "INSERT OR REPLACE INTO metadata VALUES ('questionRetirementFiles',?)",
        (json.dumps(sorted(pending)),),
    )


def finish_file_retirement(root, db):
    from pathlib import Path

    from .user_data import atomic_write

    root = Path(root)
    row = db.execute(
        "SELECT value FROM metadata WHERE id='questionRetirementFiles'"
    ).fetchone()
    if not row:
        return
    for name in json.loads(row[0]):
        file = root / name
        if not file.resolve().is_relative_to((root / "community").resolve()):
            raise ValueError("Invalid retired file path.")
        if file.is_file():
            backup = root / "backups" / "before-question-retirement" / name
            if not backup.exists():
                atomic_write(backup, file.read_bytes())
            file.unlink()
            if file.parent.name == "questions" and not any(file.parent.iterdir()):
                file.parent.rmdir()
    db.execute("DELETE FROM metadata WHERE id='questionRetirementFiles'")
    db.commit()
