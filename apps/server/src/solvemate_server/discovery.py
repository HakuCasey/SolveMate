"""公开发现目录的完整性校验，与个人资料及技能安装状态无关。"""

from datetime import date, datetime
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

Identifier = Annotated[str, Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")]
ShortText = Annotated[str, Field(min_length=1, max_length=160)]


class DiscoveryModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class DiscoveryCategory(DiscoveryModel):
    id: Identifier
    title: ShortText
    icon: Literal["trophy", "graduation", "sparkles", "microscope"]


class DiscoverySchedule(DiscoveryModel):
    edition: ShortText
    starts_at: datetime
    ends_at: datetime
    registration_deadline: datetime | None = None

    @model_validator(mode="after")
    def valid_times(self):
        times = [self.starts_at, self.ends_at, self.registration_deadline]
        if any(value and value.utcoffset() is None for value in times):
            raise ValueError("Schedule timestamps must include a timezone.")
        if self.starts_at > self.ends_at:
            raise ValueError("Event must end after it starts.")
        if self.registration_deadline and self.registration_deadline > self.starts_at:
            raise ValueError("Registration must close before the event starts.")
        return self


class DiscoveryEntry(DiscoveryModel):
    id: Identifier
    categories: list[Identifier] = Field(min_length=1, max_length=20)
    title: ShortText
    publisher: ShortText
    description: str = Field(min_length=1, max_length=500)
    kind: Literal["competition", "project", "course", "skill", "harness", "website"]
    tags: list[ShortText] = Field(default_factory=list, max_length=8)
    url: str = Field(max_length=2048)
    source_url: str = Field(max_length=2048)
    verified_on: date
    schedule: DiscoverySchedule | None = None

    @field_validator("url", "source_url")
    @classmethod
    def public_link(cls, value: str):
        parsed = urlsplit(value)
        if (
            parsed.scheme not in ("https", "http")
            or not parsed.hostname
            or parsed.username
            or parsed.password
            or any(char.isspace() for char in value)
        ):
            raise ValueError("Expected an HTTP(S) URL without credentials.")
        return value

    @model_validator(mode="after")
    def valid_schedule(self):
        if self.schedule and self.kind != "competition":
            raise ValueError("Only a competition can have an event schedule.")
        if len(set(self.categories)) != len(self.categories):
            raise ValueError("Category references must be unique.")
        return self


class DiscoveryCatalog(DiscoveryModel):
    schema_version: Literal[1]
    updated_on: date
    categories: list[DiscoveryCategory] = Field(min_length=1, max_length=20)
    entries: list[DiscoveryEntry] = Field(max_length=1000)

    @model_validator(mode="after")
    def valid_references(self):
        category_ids = {item.id for item in self.categories}
        if "community" in category_ids or len(category_ids) != len(self.categories):
            raise ValueError("Categories must be unique; community is reserved.")
        if len({item.id for item in self.entries}) != len(self.entries):
            raise ValueError("Entry IDs must be unique.")
        for entry in self.entries:
            if not set(entry.categories) <= category_ids:
                raise ValueError("Entry refers to an unknown category.")
            if entry.verified_on > self.updated_on:
                raise ValueError("Verification must not follow publication date.")
        return self
