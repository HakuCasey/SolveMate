"""内置内容按固定编号补齐；只更新能够确认未经修改的条目。"""

import hashlib
import json
import re
import time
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
            or set(item) not in ({"version"}, {"version", "deleted"})
            or not isinstance(item["version"], str)
            or re.fullmatch(r"[0-9a-f]{64}", item["version"]) is None
            or ("deleted" in item and type(item["deleted"]) is not bool)
            for key, item in value.items()
        ):
            raise ValueError("Invalid built-in content receipt")
        # 旧删除标记不再参与补充判断，下次提交时移除。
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

    def plan(self, value):
        receipts = self.receipts()
        versions = {key: {"version": item["version"]} for key, item in receipts.items()}
        updated = value
        for entry in self.presets():
            kind, preset = entry["kind"], entry["value"]
            ident = preset["id"]
            key = f"{kind}:{ident}"
            version = fingerprint(kind, preset)
            previous = receipts.get(key)
            items = content_items(updated, kind)
            existing = next((item for item in items if item["id"] == ident), None)
            versions[key] = {"version": version}
            if existing:
                current = fingerprint(kind, existing)
                # 没有旧基线、用户改过内容或仍有编辑草稿时保留原条目。
                # 不按名称认领条目，也不为同一内置项创建另一份新版。
                if (
                    current == version
                    or not previous
                    or current != previous["version"]
                    or (kind == "skills" and ident in updated.get("skillDrafts", {}))
                ):
                    continue
            replacement = deepcopy(preset)
            if existing:
                replacement["updatedAt"] = max(
                    time.time_ns() // 1_000_000, (existing.get("updatedAt") or 0) + 1
                )
                if kind == "notes":
                    replacement["createdAt"] = existing["createdAt"]
                    replacement["revision"] = existing["revision"] + 1
            result = [replacement if item["id"] == ident else item for item in items]
            if existing is None:
                result.append(replacement)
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
                library["notes"] = result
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
                workspace["skills"] = result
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
                }
                for e in self.presets()
            },
        )
