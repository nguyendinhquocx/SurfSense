"""A share link, the sources it covers, and what its visitors asked.

The sources are real foreign keys that cascade. SQLite hands a deleted row's id
out again, so a stored list of ids would sooner or later point a link at a file
the owner never shared. For the same reason these tables never reuse their own.
"""

from datetime import datetime

from sqlalchemy import (
    JSON,
    CheckConstraint,
    ForeignKey,
    Index,
    LargeBinary,
    func,
    true,
)
from sqlalchemy.orm import Mapped, mapped_column

from shared.db import Base


class ShareLink(Base):
    __tablename__ = "share_links"
    __table_args__ = (
        Index("share_links_token_hash", "token_hash", unique=True),
        CheckConstraint("daily_limit > 0", name="daily_limit"),
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE")
    )
    name: Mapped[str]
    token_hash: Mapped[str]
    # Kept so the owner can copy the link again; lookups use the hash alone.
    token_ciphertext: Mapped[bytes] = mapped_column(LargeBinary)
    connection_id: Mapped[int | None] = mapped_column(
        ForeignKey("provider_connections.id", ondelete="SET NULL")
    )
    model_name: Mapped[str]
    password_hash: Mapped[str | None]
    password_version: Mapped[int] = mapped_column(server_default="0")
    expires_at: Mapped[datetime | None]
    enabled: Mapped[bool] = mapped_column(server_default=true())
    allow_download: Mapped[bool] = mapped_column(server_default="0")
    # Answer from the sources without showing which they are.
    hide_sources: Mapped[bool] = mapped_column(server_default="0")
    # "ask" answers questions; "read" only shows the sources, and has no model.
    kind: Mapped[str] = mapped_column(server_default="ask")
    # "basic", "agentic" (the model may search again first) or "both".
    answer_mode: Mapped[str] = mapped_column(server_default="basic")
    daily_limit: Mapped[int]
    guest_count: Mapped[int] = mapped_column(server_default="0")
    instructions: Mapped[str] = mapped_column(server_default="")
    # The day in Vietnam `used_count` counts, so a new day starts from nothing.
    used_on: Mapped[str | None]
    used_count: Mapped[int] = mapped_column(server_default="0")
    last_used_at: Mapped[datetime | None]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class ShareLinkItem(Base):
    """One folder or file the owner ticked, or unticked inside a ticked folder."""

    __tablename__ = "share_link_items"
    __table_args__ = (
        CheckConstraint(
            "(document_id IS NULL) <> (folder_id IS NULL)", name="one_source"
        ),
        Index("share_link_items_share", "share_id"),
        Index("share_link_items_document", "document_id"),
        Index("share_link_items_folder", "folder_id"),
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    share_id: Mapped[int] = mapped_column(
        ForeignKey("share_links.id", ondelete="CASCADE")
    )
    document_id: Mapped[int | None] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE")
    )
    folder_id: Mapped[int | None] = mapped_column(
        ForeignKey("folders.id", ondelete="CASCADE")
    )
    excluded: Mapped[bool] = mapped_column(server_default="0")


class ShareTurn(Base):
    """One question a visitor asked and the reply to it."""

    __tablename__ = "share_turns"
    __table_args__ = (
        Index("share_turns_visitor", "share_id", "visitor_hash"),
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    share_id: Mapped[int] = mapped_column(
        ForeignKey("share_links.id", ondelete="CASCADE")
    )
    visitor_hash: Mapped[str]
    # The visitor's own split of their questions; the model sees one at a time.
    conversation: Mapped[str] = mapped_column(server_default="")
    # "Guest N" for the owner: kept, so erasing another guest renames nobody.
    visitor_number: Mapped[int] = mapped_column(server_default="0")
    # The model saw file names, so the reply may repeat them.
    named_sources: Mapped[bool] = mapped_column(server_default="1")
    question: Mapped[str]
    answer: Mapped[str] = mapped_column(server_default="")
    # What the reply could cite, each with the passage as it read at the time.
    citations: Mapped[list] = mapped_column(JSON, default=list)
    # How many documents went into the prompt. A source deleted since leaves
    # fewer rows than this, which is how the reply is known to be stale.
    source_count: Mapped[int]
    quota_day: Mapped[str]
    refunded: Mapped[bool] = mapped_column(server_default="0")
    # "running" until it settles; then None, "error" or "stopped".
    ending: Mapped[str | None]
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class ShareTurnSource(Base):
    __tablename__ = "share_turn_sources"
    __table_args__ = (Index("share_turn_sources_document", "document_id"),)

    turn_id: Mapped[int] = mapped_column(
        ForeignKey("share_turns.id", ondelete="CASCADE"), primary_key=True
    )
    document_id: Mapped[int] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True
    )
