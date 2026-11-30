"""用户标注与资料版本绑定，阅读 PDF 和社区内容保持独立。"""

import json
from typing import Literal
from uuid import UUID, uuid4

from pydantic import Field, FiniteFloat, model_validator

from .models import RequestModel
from .user_data import UserDataError, encoded


class AnnotationPoint(RequestModel):
    x: FiniteFloat
    y: FiniteFloat


class AnnotationQuad(RequestModel):
    upperLeft: AnnotationPoint
    upperRight: AnnotationPoint
    lowerLeft: AnnotationPoint
    lowerRight: AnnotationPoint


class AnnotationPage(RequestModel):
    pageNumber: int = Field(ge=1)
    quads: list[AnnotationQuad] = Field(min_length=1, max_length=15000)


class AnnotationContent(RequestModel):
    kind: Literal["highlight", "underline", "comment"]
    pages: list[AnnotationPage] = Field(min_length=1, max_length=10000)
    color: Literal["red", "green", "yellow"] | None = None
    text: str | None = Field(default=None, max_length=10000)

    @model_validator(mode="after")
    def validate_shape(self):
        numbers = [page.pageNumber for page in self.pages]
        if numbers != sorted(set(numbers)):
            raise ValueError("标注页码必须按顺序且不能重复。")
        if self.kind == "highlight" and not self.color:
            raise ValueError("请选择高亮颜色。")
        if self.kind == "comment":
            self.text = (self.text or "").strip()
            if not self.text:
                raise ValueError("请输入批注正文。")
        if (self.color and self.kind != "highlight") or (
            self.text is not None and self.kind != "comment"
        ):
            raise ValueError("标注类型与内容不匹配。")
        return self


class AnnotationRecord(AnnotationContent):
    id: str
    revision: int = Field(ge=1)

    @model_validator(mode="after")
    def validate_id(self):
        if str(UUID(self.id)) != self.id:
            raise ValueError("标注编号不正确。")
        return self


class AnnotationWrite(RequestModel):
    expectedStoreId: str
    expectedRevision: int = Field(ge=0)
    content: AnnotationContent


class AnnotationDelete(RequestModel):
    expectedStoreId: str
    expectedRevision: int = Field(ge=1)


def reset_annotation_store(db):
    db.execute(
        "INSERT OR REPLACE INTO metadata VALUES ('pdfAnnotationStoreId',?)",
        (str(uuid4()),),
    )


def validate_annotations(db):
    """恢复旧备份时尚无此表，已有表必须通过同一套元数据校验。"""
    if not db.execute(
        "SELECT 1 FROM sqlite_master WHERE name='pdf_annotations'"
    ).fetchone():
        return
    for material, version, ident, value in db.execute(
        "SELECT material, version, id, value FROM pdf_annotations"
    ):
        record = AnnotationRecord.model_validate_json(value)
        target = db.execute(
            "SELECT value FROM material_versions WHERE material=? AND version=?",
            (material, version),
        ).fetchone()
        if (
            not target
            or record.id != ident
            or record.pages[-1].pageNumber
            > (json.loads(target[0]).get("pageCount") or 0)
        ):
            raise ValueError("Invalid PDF annotation target")


class PdfAnnotations:
    def __init__(self, materials):
        self.materials = materials
        self.repository = materials.repository
        self.db = self.repository.db
        with self.repository.transaction():
            self.db.execute(
                "INSERT OR IGNORE INTO metadata VALUES ('pdfAnnotationStoreId',?)",
                (str(uuid4()),),
            )
            self.store_id = self.db.execute(
                "SELECT value FROM metadata WHERE id='pdfAnnotationStoreId'"
            ).fetchone()[0]
            self.db.execute("""
                CREATE TABLE IF NOT EXISTS pdf_annotations (
                    material TEXT NOT NULL,
                    version TEXT NOT NULL,
                    id TEXT NOT NULL,
                    value TEXT NOT NULL,
                    PRIMARY KEY (material, version, id)
                )
            """)

    def target(self, material, version):
        record = self.materials.get(material, version)
        if record["kind"] != "textbooks":
            raise UserDataError("该资料不支持 PDF 标注。")
        return record["version"]

    def list(self, material, version):
        with self.repository.lock:
            self.target(material, version)
            return {
                "storeId": self.store_id,
                "items": [
                    json.loads(row[0])
                    for row in self.db.execute(
                        "SELECT value FROM pdf_annotations WHERE material=? AND version=? ORDER BY rowid",
                        (material, version),
                    )
                ],
            }

    def check_store(self, expected):
        if expected != self.store_id:
            raise UserDataError(
                "用户数据已变化，请重新读取标注。", "store_changed", 409
            )

    def current(self, key):
        row = self.db.execute(
            "SELECT value FROM pdf_annotations WHERE material=? AND version=? AND id=?",
            key,
        ).fetchone()
        return AnnotationRecord.model_validate_json(row[0]) if row else None

    @staticmethod
    def conflict():
        return UserDataError(
            "标注已在其他窗口修改，请核对后重试。", "revision_conflict", 409
        )

    def save(self, material, version, ident, body):
        key = (material, version, str(ident))
        with self.repository.transaction():
            self.check_store(body.expectedStoreId)
            target = self.target(material, version)
            if target["status"] != "ready" or body.content.pages[-1].pageNumber > (
                target.get("pageCount") or 0
            ):
                raise UserDataError("标注位置超出资料范围，请重新选择。")
            current = self.current(key)
            content = body.content.model_dump()
            revision = current.revision if current else 0
            if revision != body.expectedRevision:
                if (
                    current
                    and revision == body.expectedRevision + 1
                    and (current.model_dump(exclude={"id", "revision"}) == content)
                ):
                    return current
                raise self.conflict()
            record = AnnotationRecord(**content, id=str(ident), revision=revision + 1)
            self.db.execute(
                """INSERT INTO pdf_annotations (material, version, id, value)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT(material, version, id) DO UPDATE SET value=excluded.value""",
                (*key, encoded(record.model_dump())),
            )
            return record

    def delete(self, material, version, ident, body):
        key = (material, version, str(ident))
        with self.repository.transaction():
            self.check_store(body.expectedStoreId)
            self.target(material, version)
            current = self.current(key)
            if current and current.revision != body.expectedRevision:
                raise self.conflict()
            self.db.execute(
                "DELETE FROM pdf_annotations WHERE material=? AND version=? AND id=?",
                key,
            )
