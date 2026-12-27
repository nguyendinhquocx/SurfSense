from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from modules.source_scope.schemas import SourceScope

Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)
]
ModelName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]
Password = Annotated[str, StringConstraints(min_length=4, max_length=128)]
DailyLimit = Annotated[int, Field(ge=1, le=10_000)]
Instructions = Annotated[str, StringConstraints(max_length=4_000)]
AnswerMode = Literal["basic", "agentic", "both"]


class ScopeWrite(BaseModel):
    """Folders and files to share. There is deliberately no `all`."""

    model_config = ConfigDict(extra="forbid")

    folder_ids: list[int] = []
    excluded_folder_ids: list[int] = []
    document_ids: list[int] = []
    excluded_document_ids: list[int] = []

    def to_scope(self) -> SourceScope:
        return SourceScope(**self.model_dump())


class ShareCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    scope: ScopeWrite
    connection_id: int
    model_name: ModelName
    password: Password | None = None
    expires_at: datetime | None = None
    allow_download: bool = False
    hide_sources: bool = False
    answer_mode: AnswerMode = "basic"
    daily_limit: DailyLimit = 50
    instructions: Instructions = ""


class ShareUpdate(BaseModel):
    """Only the fields sent change. `password` and `expires_at` sent as null clear."""

    model_config = ConfigDict(extra="forbid")

    name: Name | None = None
    scope: ScopeWrite | None = None
    connection_id: int | None = None
    model_name: ModelName | None = None
    password: Password | None = None
    expires_at: datetime | None = None
    allow_download: bool | None = None
    hide_sources: bool | None = None
    answer_mode: AnswerMode | None = None
    daily_limit: DailyLimit | None = None
    instructions: Instructions | None = None
    enabled: bool | None = None


class ShareRead(BaseModel):
    id: int
    workspace_id: int
    name: str
    link: str | None
    enabled: bool
    expires_at: str | None
    allow_download: bool
    hide_sources: bool
    answer_mode: AnswerMode
    has_password: bool
    daily_limit: int
    used_today: int
    last_used_at: str | None
    source_count: int
    connection_id: int | None
    model_name: str
    model_available: bool


class ShareDetail(ShareRead):
    instructions: str
    scope: ScopeWrite


class ShareModels(BaseModel):
    connection_id: int
    connection_label: str
    models: list[str]


class OwnerTurn(BaseModel):
    id: int
    visitor: str
    visitor_number: int
    conversation: str
    question: str
    answer: str
    created_at: str
    hidden: bool


class OwnerTurns(BaseModel):
    turns: list[OwnerTurn]
    has_more: bool
