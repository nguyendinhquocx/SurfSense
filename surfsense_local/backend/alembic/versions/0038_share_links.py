"""Share links and what their visitors asked. Adds tables, changes none.

Revision ID: 0038
Revises: 0037
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0038"
down_revision: str | Sequence[str] | None = "0037"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _column(name: str, kind: type, **kwargs: object) -> sa.Column:
    kwargs.setdefault("nullable", False)
    return sa.Column(name, kind(), **kwargs)


def _created_at() -> sa.Column:
    return _column(
        "created_at", sa.DateTime, server_default=sa.text("(CURRENT_TIMESTAMP)")
    )


def _flag(name: str, default: bool) -> sa.Column:
    return _column(name, sa.Boolean, server_default="1" if default else "0")


def _fk(table: str, column: str, target: str, ondelete: str = "CASCADE"):
    return sa.ForeignKeyConstraint(
        [column],
        [f"{target}.id"],
        name=op.f(f"fk_{table}_{column}_{target}"),
        ondelete=ondelete,
    )


def upgrade() -> None:
    op.create_table(
        "share_links",
        _column("id", sa.Integer),
        _column("workspace_id", sa.Integer),
        _column("name", sa.String),
        _column("token_hash", sa.String),
        _column("token_ciphertext", sa.LargeBinary),
        _column("connection_id", sa.Integer, nullable=True),
        _column("model_name", sa.String),
        _column("password_hash", sa.String, nullable=True),
        _column("password_version", sa.Integer, server_default="0"),
        _column("expires_at", sa.DateTime, nullable=True),
        _flag("enabled", True),
        _flag("allow_download", False),
        _column("daily_limit", sa.Integer),
        _column("instructions", sa.String, server_default=""),
        _column("used_on", sa.String, nullable=True),
        _column("used_count", sa.Integer, server_default="0"),
        _column("last_used_at", sa.DateTime, nullable=True),
        _created_at(),
        sa.CheckConstraint("daily_limit > 0", name="daily_limit"),
        _fk("share_links", "workspace_id", "workspaces"),
        _fk("share_links", "connection_id", "provider_connections", "SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_share_links")),
        sqlite_autoincrement=True,
    )
    op.create_index(
        "share_links_token_hash", "share_links", ["token_hash"], unique=True
    )
    op.create_table(
        "share_link_items",
        _column("id", sa.Integer),
        _column("share_id", sa.Integer),
        _column("document_id", sa.Integer, nullable=True),
        _column("folder_id", sa.Integer, nullable=True),
        _flag("excluded", False),
        sa.CheckConstraint(
            "(document_id IS NULL) <> (folder_id IS NULL)", name="one_source"
        ),
        _fk("share_link_items", "share_id", "share_links"),
        _fk("share_link_items", "document_id", "documents"),
        _fk("share_link_items", "folder_id", "folders"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_share_link_items")),
        sqlite_autoincrement=True,
    )
    for column in ("share", "document", "folder"):
        op.create_index(
            f"share_link_items_{column}", "share_link_items", [f"{column}_id"]
        )
    op.create_table(
        "share_turns",
        _column("id", sa.Integer),
        _column("share_id", sa.Integer),
        _column("visitor_hash", sa.String),
        _column("question", sa.String),
        _column("answer", sa.String, server_default=""),
        _column("citations", sa.JSON),
        _column("source_count", sa.Integer),
        _column("quota_day", sa.String),
        _flag("refunded", False),
        _column("ending", sa.String, nullable=True),
        _created_at(),
        _fk("share_turns", "share_id", "share_links"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_share_turns")),
        sqlite_autoincrement=True,
    )
    op.create_index("share_turns_visitor", "share_turns", ["share_id", "visitor_hash"])
    op.create_table(
        "share_turn_sources",
        _column("turn_id", sa.Integer),
        _column("document_id", sa.Integer),
        _fk("share_turn_sources", "turn_id", "share_turns"),
        _fk("share_turn_sources", "document_id", "documents"),
        sa.PrimaryKeyConstraint(
            "turn_id", "document_id", name=op.f("pk_share_turn_sources")
        ),
    )
    op.create_index(
        "share_turn_sources_document", "share_turn_sources", ["document_id"]
    )


def downgrade() -> None:
    op.drop_table("share_turn_sources")
    op.drop_table("share_turns")
    op.drop_table("share_link_items")
    op.drop_table("share_links")
