"""内置内容只补充，不覆盖；发放版本和删除选择随用户数据库保存。"""

import hashlib
import json
import re
from copy import deepcopy
from pathlib import Path

from .initial_assets import (
    IMAGE_REFERENCE,
    install_initial_note_images,
    note_image_available,
)
from .workspace_templates import (
    PPT_TEMPLATE,
    install_workspace_templates,
    workspace_template_path,
)

CATALOG = json.loads(
    (Path(__file__).parent / "schemas/builtin-content.json").read_text(encoding="utf-8")
)
RECEIPT = "builtinContent"


def fingerprint(kind, value):
    ignored = {"updatedAt"} | ({"revision", "createdAt"} if kind == "notes" else set())
    content = {key: item for key, item in value.items() if key not in ignored}
    return hashlib.sha256(
        json.dumps(
            content, ensure_ascii=False, sort_keys=True, separators=(",", ":")
        ).encode("utf-8")
    ).hexdigest()


def content_items(value, kind):
    owner, field = (
        ("noteLibrary", "notes") if kind == "notes" else ("questionResearch", "skills")
    )
    return value.get(owner, {}).get(field, [])


def belongs(ident, preset_id):
    return (
        ident == preset_id
        or re.fullmatch(re.escape(preset_id) + r"-[0-9a-f]{12}", ident) is not None
    )


def distinct_title(title, items):
    names = {item.get("customTitle", item["title"]) for item in items}
    for number in range(1, len(names) + 2):
        suffix = "（新版）" if number == 1 else f"（新版 {number}）"
        candidate = title[: 80 - len(suffix)] + suffix
        if candidate not in names:
            return candidate


class BuiltinContent:
    def __init__(self, db, images, workspace):
        self.db, self.images, self.workspace = db, Path(images), Path(workspace)

    def receipts(self):
        row = self.db.execute(
            "SELECT value FROM metadata WHERE id=?", (RECEIPT,)
        ).fetchone()
        if row is None:
            return {}
        value = json.loads(row[0])
        if not isinstance(value, dict) or any(
            not isinstance(key, str)
            or not isinstance(item, dict)
            or set(item) != {"version", "deleted"}
            or not isinstance(item["version"], str)
            or re.fullmatch(r"[0-9a-f]{64}", item["version"]) is None
            or type(item["deleted"]) is not bool
            for key, item in value.items()
        ):
            raise ValueError("Invalid built-in content receipt")
        return value

    def presets(self):
        entries = deepcopy(CATALOG)
        template = workspace_template_path(self.workspace).as_posix()
        for entry in entries:
            if entry["value"]["id"] == "builtin-custom-ppt-generation":
                entry["value"]["template"]["content"] = entry["value"]["template"][
                    "content"
                ].replace(PPT_TEMPLATE.as_posix(), template)
        return entries

    def old_deletion(self, kind, ident):
        # 旧版没有发放回执时，利用仍然保留的删除记录；不根据条目名称判断。
        return any(
            belongs(row[0], ident)
            for row in self.db.execute(
                "SELECT c.id FROM application_changes c LEFT JOIN application_records r USING(kind,owner,id) WHERE c.kind=? AND c.owner='' AND r.id IS NULL",
                (kind,),
            )
        )

    def plan(self, value):
        receipts = self.receipts()
        versions = deepcopy(receipts)
        updated = value
        for entry in self.presets():
            kind, preset = entry["kind"], entry["value"]
            ident = preset["id"]
            key = f"{kind}:{ident}"
            version = fingerprint(kind, preset)
            previous = receipts.get(key)
            items = content_items(updated, kind)
            existing = next((item for item in items if item["id"] == ident), None)
            deleted = (
                previous["deleted"] if previous else self.old_deletion(kind, ident)
            )
            if previous and existing is None:
                deleted = True
            versions[key] = {"version": version, "deleted": deleted}
            if deleted or (previous and previous["version"] == version):
                continue
            if existing and fingerprint(kind, existing) == version:
                continue
            replacement = deepcopy(preset)
            if existing:
                # 只给新条目改名和编号，原条目及其草稿、关联、选择都不修改。
                replacement["id"] = ident + "-" + version[:12]
                if any(item["id"] == replacement["id"] for item in items):
                    continue
                replacement["title"] = distinct_title(preset["title"], items)
                if kind == "skills":
                    # 新编号是独立副本，不能冒用社区原项目编号参与在线更新。
                    replacement["source"] = "user"
                    replacement.pop("version", None)
                    for field in ("instructions", "template"):
                        replacement[field]["id"] = replacement["id"] + "-" + field
            updated = deepcopy(updated) if updated is value else updated
            if kind == "notes":
                library = updated.setdefault(
                    "noteLibrary", {"notebooks": [], "notes": [], "customTags": []}
                )
                if not any(
                    n["id"] == preset["notebookId"] for n in library["notebooks"]
                ):
                    library["notebooks"].append(
                        {"id": preset["notebookId"], "title": "未分类", "revision": 1}
                    )
                library["notes"] = [*items, replacement]
            else:
                workspace = updated.setdefault(
                    "questionResearch",
                    {
                        "skills": [],
                        "selectedSkillId": None,
                        "source": None,
                        "conversationId": None,
                    },
                )
                workspace["skills"] = [*items, replacement]
        return updated, versions, versions != receipts

    def needs_assets(self, value):
        return any(
            IMAGE_REFERENCE in n["content"] for n in content_items(value, "notes")
        ) and not note_image_available(self.images)

    def prepare_assets(self, value):
        if self.needs_assets(value):
            install_initial_note_images(self.images)
        # 返回的文件名与 plan 中写入新技能的路径使用同一规则。
        expected = workspace_template_path(self.workspace)
        if install_workspace_templates(self.workspace) != expected:
            raise OSError("Template changed during content installation; retry")

    def pending(self, value):
        updated, _, versions_changed = self.plan(value)
        return updated is not value or versions_changed or self.needs_assets(updated)

    def commit(self, value, versions):
        self.prepare_assets(value)
        self.db.execute(
            "INSERT OR REPLACE INTO metadata VALUES (?,?)",
            (RECEIPT, json.dumps(versions, sort_keys=True)),
        )

    def normalize_initial(self, value):
        # 首次安装的默认技能指向实际安装文件；不改用户另行指定的模板路径。
        updated = value
        original = next(
            e["value"]
            for e in CATALOG
            if e["value"]["id"] == "builtin-custom-ppt-generation"
        )
        target = next(
            e["value"] for e in self.presets() if e["value"]["id"] == original["id"]
        )
        for item in content_items(value, "skills"):
            if item == original and target != original:
                updated = deepcopy(value)
                updated["questionResearch"]["skills"] = [
                    deepcopy(target) if s["id"] == original["id"] else s
                    for s in content_items(updated, "skills")
                ]
        return updated

    def adopt_initial(self, value):
        self.commit(
            value,
            {
                f"{e['kind']}:{e['value']['id']}": {
                    "version": fingerprint(e["kind"], e["value"]),
                    "deleted": not any(
                        s["id"] == e["value"]["id"]
                        for s in content_items(value, e["kind"])
                    ),
                }
                for e in self.presets()
            },
        )

    def track_deletions(self, changes):
        receipts = self.receipts()
        changed = False
        for change in changes:
            if change["before"] is None or change["after"] is not None:
                continue
            for entry in CATALOG:
                kind, preset = entry["kind"], entry["value"]
                if change["kind"] == kind and belongs(change["id"], preset["id"]):
                    key = f"{kind}:{preset['id']}"
                    receipts[key] = {
                        "version": receipts.get(key, {}).get(
                            "version", fingerprint(kind, preset)
                        ),
                        "deleted": True,
                    }
                    changed = True
        if changed:
            self.db.execute(
                "INSERT OR REPLACE INTO metadata VALUES (?,?)",
                (RECEIPT, json.dumps(receipts, sort_keys=True)),
            )

    def track_state_deletions(self, before, after):
        self.track_deletions(
            [
                {"kind": kind, "id": item["id"], "before": item, "after": None}
                for kind in ("notes", "skills")
                for item in content_items(before, kind)
                if not any(
                    other["id"] == item["id"] for other in content_items(after, kind)
                )
            ]
        )
