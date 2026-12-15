"""只补充缺失的内置笔记和技能，已有编号始终使用本地内容。"""

import json
from copy import deepcopy
from pathlib import Path

from .initial_assets import (
    IMAGE_REFERENCE,
    install_initial_note_images,
    note_image_available,
)
from .workspace_templates import PPT_TEMPLATE, install_workspace_templates

CATALOG = json.loads(
    (Path(__file__).parent / "schemas/builtin-content.json").read_text(encoding="utf-8")
)
PPT_ID = "builtin-custom-ppt-generation"


def content_items(value, kind):
    owner, field = (
        ("noteLibrary", "notes") if kind == "notes" else ("questionResearch", "skills")
    )
    return value.get(owner, {}).get(field, [])


def missing_entries(value):
    for entry in CATALOG:
        ident = entry["value"]["id"]
        if not any(item["id"] == ident for item in content_items(value, entry["kind"])):
            yield entry


def new_item(preset, template):
    item = deepcopy(preset)
    if item["id"] == PPT_ID:
        item["template"]["content"] = item["template"]["content"].replace(
            PPT_TEMPLATE.as_posix(), template.as_posix()
        )
    return item


class BuiltinContent:
    def __init__(self, images, workspace):
        self.images, self.workspace = Path(images), Path(workspace)

    def needs_assets(self, value):
        return any(
            IMAGE_REFERENCE in n["content"] for n in content_items(value, "notes")
        ) and not note_image_available(self.images)

    def pending(self, value):
        return any(missing_entries(value)) or self.needs_assets(value)

    def prepare_assets(self, value):
        if self.needs_assets(value):
            install_initial_note_images(self.images)

    def supplement(self, value):
        """升级和恢复均在备份完成后调用，模板使用实际安装返回的路径。"""
        missing = list(missing_entries(value))
        updated = deepcopy(value) if missing else value
        template = install_workspace_templates(self.workspace)
        for entry in missing:
            item = new_item(entry["value"], template)
            if entry["kind"] == "notes":
                library = updated.setdefault(
                    "noteLibrary", {"notebooks": [], "notes": [], "customTags": []}
                )
                if not any(n["id"] == item["notebookId"] for n in library["notebooks"]):
                    library["notebooks"].append(
                        {"id": item["notebookId"], "title": "未分类", "revision": 1}
                    )
                library["notes"].append(item)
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
                workspace.setdefault("skills", []).append(item)
        self.prepare_assets(updated)
        return updated

    def normalize_initial(self, value):
        # 仅首次创建用户数据时，为随包创建的技能绑定实际安装的模板。
        preset = next(e["value"] for e in CATALOG if e["value"]["id"] == PPT_ID)
        for index, skill in enumerate(content_items(value, "skills")):
            if skill == preset:
                template = install_workspace_templates(self.workspace)
                if template != PPT_TEMPLATE:
                    value = deepcopy(value)
                    value["questionResearch"]["skills"][index] = new_item(
                        preset, template
                    )
                break
        return value
