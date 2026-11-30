"""从已发布格式读取本机记录。数据库和备份共用同一条转换路径。"""

from .metadata import APP_SCHEMA
from .note_metadata import migrate_note_metadata

RECORD_FORMAT = APP_SCHEMA["properties"]["schemaVersion"]["const"]
PREVIOUS_RECORD_FORMAT = 3


def upgrade_records(value):
    if not isinstance(value, dict):
        raise TypeError("Saved records are not an object.")
    version = value.get("schemaVersion")
    if version == RECORD_FORMAT:
        return value
    if version != PREVIOUS_RECORD_FORMAT:
        raise ValueError("Unsupported local record format.")
    upgraded = {**migrate_note_metadata(value), "schemaVersion": RECORD_FORMAT}
    if "drafts" in upgraded:
        drafts = upgraded["drafts"]
        if not isinstance(drafts, dict):
            raise ValueError("Saved drafts are not an object.")
        upgraded["drafts"] = {
            key: {"text": draft, "references": []} if isinstance(draft, str) else draft
            for key, draft in drafts.items()
        }
    return upgraded
