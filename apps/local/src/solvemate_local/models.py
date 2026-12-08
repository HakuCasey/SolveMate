from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, PrivateAttr, model_validator

from .metadata import SCHEMA, upgrade_conversation_metadata, validate_metadata

Provider = Literal[tuple(SCHEMA["$defs"]["ProviderId"]["enum"])]


class RequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class ConnectionConfig(RequestModel):
    makeDefault: bool = True  # 旧客户端保存时沿用原行为；新版显式传入 False。
    enabled: bool = True
    expectedRevision: int | None = Field(default=None, ge=0)
    expectedPreferencesRevision: int | None = Field(default=None, ge=0)
    provider: Provider = "deepseek-harness"
    executablePath: str = Field(default="", max_length=2000)
    model: str = Field(default="", max_length=1000)
    reasoningEffort: str = Field(default="", max_length=100)

    @model_validator(mode="after")
    def shared_contract(self):
        validate_metadata(
            "AiConfig",
            self.model_dump(
                exclude={
                    "expectedRevision",
                    "expectedPreferencesRevision",
                    "makeDefault",
                    "enabled",
                }
            ),
        )
        return self


class PreferenceChange(RequestModel):
    expectedRevision: int | None = Field(default=None, ge=0)


class MaterialCourseChange(RequestModel):
    subjectId: str | None = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
    expectedRevision: int = Field(ge=1)


class MaterialRename(RequestModel):
    title: str = Field(min_length=1, max_length=240)
    expectedRevision: int = Field(ge=1)

    @model_validator(mode="after")
    def valid_title(self):
        self.title = self.title.strip()
        if not self.title or any(ord(char) < 32 for char in self.title):
            raise ValueError("资料名称不能为空或包含控制字符。")
        return self


class MaterialDelete(RequestModel):
    expectedRevision: int = Field(ge=1)
    deleteCopies: bool = False


class ConnectionState(RequestModel):
    expectedRevision: int = Field(ge=1)
    enabled: bool


class ConnectionDelete(RequestModel):
    expectedRevision: int = Field(ge=1)
    expectedPreferencesRevision: int = Field(ge=0)


class DefaultConnection(RequestModel):
    modelId: str | None = Field(default=None, min_length=1, max_length=1000)
    expectedRevision: int = Field(ge=0)
    connectionId: str = Field(min_length=1, max_length=100)


class DetectRequest(RequestModel):
    expectedRevision: int | None = Field(default=None, ge=0)
    provider: Provider = "deepseek-harness"
    resetProbe: bool = False
    executablePath: str = Field(default="", max_length=2000)
    model: str = Field(default="", max_length=1000)


class SessionRename(RequestModel):
    title: str = Field(min_length=1, max_length=100)
    connectionId: str = Field(min_length=1, max_length=100)
    externalSessionId: str = Field(min_length=1, max_length=1000)

    @model_validator(mode="after")
    def valid_title(self):
        self.title = self.title.strip()
        if not self.title or any(ord(char) < 32 for char in self.title):
            raise ValueError("对话名称不能为空或包含控制字符。")
        return self


class Teacher(RequestModel):
    id: str = Field(min_length=1, max_length=200)
    name: str = Field(min_length=1, max_length=100)
    prompt: str = Field(max_length=20000)
    icon: Literal["graduation-cap", "sparkles", "bot"] = "bot"


class ReadingReference(RequestModel):
    title: str = Field(max_length=500)
    content: str = Field(max_length=100000)
    pageNumbers: list[int] | None = Field(
        default=None,
        min_length=1,
        max_length=200,
        exclude_if=lambda value: value is None,
    )
    selection: dict | None
    material: dict | None = Field(default=None, exclude_if=lambda value: value is None)
    message: dict | None = Field(default=None, exclude_if=lambda value: value is None)
    note: dict | None = Field(default=None, exclude_if=lambda value: value is None)
    quoteKind: Literal["page", "selection"] | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    _resource_path: str | None = PrivateAttr(default=None)

    @model_validator(mode="after")
    def shared_reference(self):
        try:
            validate_metadata("SupportedReadingReference", self.model_dump())
        except ValueError as error:
            raise ValueError("当前版本已不支持该引用方式") from error
        if self.note and not self.content.strip():
            raise ValueError("笔记引用正文不能为空。")
        if self.pageNumbers:
            if self.pageNumbers != sorted(set(self.pageNumbers)):
                raise ValueError("参考页码必须按升序保存且不能重复。")
            if (
                not self.material
                or self.material.get("pageNumber") != self.pageNumbers[0]
            ):
                raise ValueError("参考页码与返回位置不一致。")
            if self.content:
                raise ValueError("指定页码时不重复保存提取文字。")
        return self

    def bind_resource(self, path):
        self._resource_path = str(path)


class ChatFile(RequestModel):
    id: str = Field(pattern=r"^[0-9a-f]{32}$")
    name: str = Field(min_length=1, max_length=255)
    size: int = Field(ge=0, le=104857600)


class HistoryMessage(RequestModel):
    files: list[ChatFile] = Field(
        default_factory=list, max_length=10, exclude_if=lambda v: not v
    )
    research: dict | None = Field(default=None, exclude_if=lambda value: value is None)
    id: str | None = Field(
        default=None, max_length=200, exclude_if=lambda value: value is None
    )
    role: Literal["user", "assistant"]
    content: str = Field(max_length=100000)
    readingContext: ReadingReference | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    references: list[ReadingReference] = Field(
        default_factory=list, max_length=20, exclude_if=lambda value: not value
    )


class TurnRequest(RequestModel):
    files: list[ChatFile] = Field(
        default_factory=list, max_length=10, exclude_if=lambda v: not v
    )
    research: dict | None = Field(default=None, exclude_if=lambda value: value is None)
    _legacy_conversation_snapshot: dict | None = PrivateAttr(default=None)
    conversationSnapshot: dict | None = None
    connectionRevision: int | None = Field(default=None, ge=1)
    robotRevision: int | None = Field(default=None, ge=1)
    client: dict | None = None
    bindingRevision: int | None = Field(
        default=None, ge=1, exclude_if=lambda value: value is None
    )
    externalSessionId: str | None = Field(default=None, max_length=1000)
    connectionId: str = Field(default="", max_length=100)
    restartSession: bool = Field(default=False, exclude_if=lambda value: not value)
    id: str = Field(pattern=r"^[a-zA-Z0-9-]{1,100}$")
    conversationId: str = Field(pattern=r"^[a-zA-Z0-9-]{1,100}$")
    userMessageId: str = Field(min_length=1, max_length=200)
    text: str = Field(max_length=10000)
    imageIds: list[str] = Field(
        default_factory=list, exclude_if=lambda value: not value
    )
    teacher: Teacher
    model: str = Field(default="", max_length=1000)
    reasoningEffort: str = Field(default="", max_length=100)
    readingContext: ReadingReference | None = Field(
        default=None, exclude_if=lambda value: value is None
    )
    reference: ReadingReference | None = None
    references: list[ReadingReference] = Field(
        default_factory=list,
        max_length=SCHEMA["$defs"]["TurnInput"]["properties"]["references"]["maxItems"],
    )
    history: list[HistoryMessage] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def shared_contract(self):
        if len({f.id for f in self.files}) != len(self.files):
            raise ValueError("附件编号不能重复。")
        if not self.text.strip() and not self.imageIds and not self.files:
            raise ValueError("请输入消息或添加附件。")
        if self.conversationSnapshot:
            if self.conversationSnapshot.get("schemaVersion") == 2:
                self._legacy_conversation_snapshot = self.conversationSnapshot
            self.conversationSnapshot = upgrade_conversation_metadata(
                self.conversationSnapshot
            )
        if (
            self.readingContext
            and not self.readingContext.material
            and not self.readingContext.content.strip()
            and not self.readingContext.pageNumbers
        ):
            raise ValueError("关联内容尚未读取，不能提交只有位置的上下文。")
        if self.references and self.reference:
            raise ValueError("不能同时提交单条引用和引用列表。")
        references = self.references or ([self.reference] if self.reference else [])
        if sum(len(item.content) for item in references) > 100000:
            raise ValueError("引用内容总长度过长，请先移除部分引用。")
        value = self.model_dump()
        for field in [
            "conversationSnapshot",
            "connectionRevision",
            "robotRevision",
            "client",
        ]:
            if value[field] is None:
                value.pop(field)
        validate_metadata("TurnInput", value)
        return self


class PermissionDecision(RequestModel):
    requestId: str = Field(max_length=200)
    optionId: str = Field(max_length=500)
