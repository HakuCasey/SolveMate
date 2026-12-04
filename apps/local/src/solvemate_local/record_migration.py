"""从已发布格式读取本机记录。数据库和备份共用同一条转换路径。"""

import json
import re
from copy import deepcopy
from pathlib import Path

from .metadata import APP_SCHEMA, public_turn
from .note_metadata import migrate_note_metadata
from .question_retirement import clean_links, contains_question, retire_records

RECORD_FORMAT = APP_SCHEMA["properties"]["schemaVersion"]["const"]
PREVIOUS_RECORD_FORMAT = 3
LEGACY_RECORD_FORMATS = (PREVIOUS_RECORD_FORMAT, 4, 5, 6, 7)
PPT_SKILL = json.loads(
    (Path(__file__).parent / "schemas" / "ppt-generation.json").read_text(
        encoding="utf-8"
    )
)
AI_DATABASE_VERSION = 7
NOTE_FILE_METADATA_PREFIX = "<!-- solvemate-note:v1 "
IMPORTED_NOTE_HEADER = NOTE_FILE_METADATA_PREFIX + '{"sourceLabels":'


def retire_lecture_skill(value):
    """清理下线预置技能的可执行配置和草稿，保留已发送问答的快照。"""
    ident = "lecture-development"
    result = deepcopy(value)
    workspace = result.get("questionResearch", {})
    if "skills" in workspace:
        workspace["skills"] = [s for s in workspace["skills"] if s["id"] != ident]
    if workspace.get("selectedSkillId") == ident:
        workspace["selectedSkillId"] = None
    result.get("skillDrafts", {}).pop(ident, None)
    drafts = result.get("drafts", {})
    for suffix in ("skill-authoring", "skill-trial"):
        drafts.pop(f"skill:{ident}:{suffix}", None)
    for item in [*result.get("conversations", []), *drafts.values()]:
        if not isinstance(item, dict):
            continue
        for draft in [item, *item.get("savedDrafts", [])]:
            if (draft.get("research") or {}).get("skillId") == ident:
                draft.pop("research")
    return value if result == value else result


def recover_skill_chat_drafts(value):
    """将已无页面入口的技能对话草稿移入机器人对话，不覆盖当前输入。"""
    skills = {s["id"] for s in value.get("questionResearch", {}).get("skills", [])}
    skills.update(value.get("skillDrafts", {}))
    returnable = {
        c["research"]["skillId"]
        for c in value.get("conversations", [])
        if c.get("status") != "deleted"
        and c.get("research", {}).get("kind") == "skill-trial"
    }
    drafts = value.get("drafts", {})
    retired = []
    for key in drafts:
        match = re.fullmatch(r"skill:(.+):(skill-authoring|skill-trial)", key)
        if match and (
            match[2] == "skill-authoring"
            or match[1] not in skills
            or match[1] not in returnable
        ):
            retired.append(key)
    if not retired:
        return value
    drafts = dict(drafts)
    target = drafts.get("robot:workspace", {"text": "", "references": []})
    if isinstance(target, str):
        target = {"text": target, "references": []}
    saved = list(target.get("savedDrafts", []))
    for key in sorted(retired):
        draft = drafts.pop(key)
        if isinstance(draft, str):
            draft = {"text": draft, "references": []}
        saved.extend(draft.get("savedDrafts", []))
        saved.append({k: v for k, v in draft.items() if k != "savedDrafts"})
    drafts["robot:workspace"] = {**target, "savedDrafts": saved}
    return {**value, "drafts": drafts}


def _migrate_imported_note_sources(value):
    library = value.get("noteLibrary")
    if not isinstance(library, dict) or not isinstance(library.get("notes"), list):
        return value
    notes = [_migrate_imported_note(note) for note in library["notes"]]
    if all(before is after for before, after in zip(library["notes"], notes)):
        return value
    return {**value, "noteLibrary": {**library, "notes": notes}}


def _migrate_imported_note(note):
    if not isinstance(note, dict) or "sourceLabels" in note:
        return note
    content = note.get("content")
    if not isinstance(content, str) or not content.startswith(IMPORTED_NOTE_HEADER):
        return note
    header, newline, body = content.partition("\n")
    header = header.rstrip()
    if not newline or not header.endswith(" -->"):
        return note
    try:
        metadata = json.loads(header[len(NOTE_FILE_METADATA_PREFIX) : -4])
    except ValueError:
        return note
    if not isinstance(metadata, dict) or set(metadata) != {"sourceLabels"}:
        return note
    labels = metadata["sourceLabels"]
    if (
        not isinstance(labels, list)
        or not labels
        or any(not isinstance(label, str) or not label.strip() for label in labels)
    ):
        return note
    return {**note, "content": body, "sourceLabels": list(dict.fromkeys(labels))}


def renamed(value, names):
    if not isinstance(value, dict):
        raise TypeError("Saved skill data is not an object.")
    if not names.keys() & value.keys():
        return value
    if any(old in value and new in value for old, new in names.items()):
        raise ValueError("Saved skill data mixes old and new fields.")
    return {names.get(key, key): item for key, item in value.items()}


def upgrade_research(value):
    return renamed(
        value, {"skill": "instructions", "toolId": "skillId", "toolTitle": "skillTitle"}
    )


def upgrade_research_owner(value):
    updated = value
    context = value.get("research")
    if context is not None:
        if context.get("kind") == "skill-authoring":
            updated = {key: item for key, item in value.items() if key != "research"}
        else:
            research = upgrade_research(context)
            if research is not context:
                updated = {**value, "research": research}
    # 排队请求还携带历史及对话快照，必须与同一升级一起转换。
    for key in ("history", "messages", "turns"):
        if isinstance(value.get(key), list):
            entries = [upgrade_research_owner(item) for item in value[key]]
            if any(a is not b for a, b in zip(entries, value[key])):
                updated = {**updated, key: entries}
    if isinstance(value.get("conversationSnapshot"), dict):
        snapshot = upgrade_research_owner(value["conversationSnapshot"])
        if snapshot is not value["conversationSnapshot"]:
            updated = {**updated, "conversationSnapshot": snapshot}
    return updated


def _upgrade_workspace(value):
    workspace = renamed(value, {"tools": "skills", "selectedToolId": "selectedSkillId"})
    workspace = dict(workspace)
    templates = workspace.pop("templates", [])
    context = upgrade_research(workspace["context"])
    if "skills" not in workspace:
        if not any(item["id"] == context["template"]["id"] for item in templates):
            templates = [*templates, context["template"]]
        skills = [
            {
                "id": f"legacy-{index}-{template['id'][:80]}",
                "title": template["title"],
                "description": "",
                "instructions": context["instructions"],
                "template": template,
                "source": "user",
                "updatedAt": 0,
            }
            for index, template in enumerate(templates)
        ]
        workspace["selectedSkillId"] = next(
            item["id"]
            for item in skills
            if item["template"]["id"] == context["template"]["id"]
        )
    else:
        skills = [
            renamed(item, {"skill": "instructions"}) for item in workspace["skills"]
        ]
    workspace["skills"] = skills
    workspace.setdefault("selectedSkillId", None)
    workspace.pop("context", None)
    if not any(item["id"] == PPT_SKILL["id"] for item in skills):
        workspace["skills"] = [deepcopy(PPT_SKILL), *skills]
    return workspace


def upgrade_records(value):
    if not isinstance(value, dict):
        raise TypeError("Saved records are not an object.")
    version = value.get("schemaVersion")
    if version == RECORD_FORMAT:
        return recover_skill_chat_drafts(
            retire_lecture_skill(_migrate_imported_note_sources(value))
        )
    if version not in LEGACY_RECORD_FORMATS:
        raise ValueError("Unsupported local record format.")
    value = retire_records(value)
    upgraded = {
        **(
            migrate_note_metadata(value) if version == PREVIOUS_RECORD_FORMAT else value
        ),
        "schemaVersion": RECORD_FORMAT,
    }
    if "drafts" in upgraded and version == PREVIOUS_RECORD_FORMAT:
        drafts = upgraded["drafts"]
        if not isinstance(drafts, dict):
            raise ValueError("Saved drafts are not an object.")
        upgraded["drafts"] = {
            key: {"text": draft, "references": []} if isinstance(draft, str) else draft
            for key, draft in drafts.items()
        }
    if "questionResearch" in upgraded and version < 6:
        upgraded["questionResearch"] = _upgrade_workspace(upgraded["questionResearch"])
    upgraded["conversations"] = [
        {
            **upgrade_research_owner(conversation),
            **{
                key: [upgrade_research_owner(item) for item in conversation[key]]
                for key in ("messages", "turns")
                if key in conversation
            },
        }
        for conversation in upgraded["conversations"]
    ]
    return recover_skill_chat_drafts(
        retire_lecture_skill(_migrate_imported_note_sources(upgraded))
    )


def research_rows(db, table):
    if not db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
    ).fetchone():
        return []
    query = {
        "pending_questions": "SELECT id,value FROM pending_questions",
        "turns": "SELECT id,value FROM turns",
    }[table]
    return [tuple(row) for row in db.execute(query)]


def upgrade_research_rows(rows, *, queue=False, deleted=()):
    from .models import TurnRequest

    changes = []
    for ident, raw in rows:
        value = json.loads(raw)
        if contains_question(value):
            continue
        upgraded = upgrade_research_owner(
            clean_links(value, deleted) if deleted else value
        )
        if queue:
            TurnRequest.model_validate(upgraded)
        else:
            public_turn(upgraded)
        if upgraded is not value:
            changes.append((json.dumps(upgraded, ensure_ascii=False), ident))
    return changes
