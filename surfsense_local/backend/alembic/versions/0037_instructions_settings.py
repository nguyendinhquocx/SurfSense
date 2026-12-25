"""Store the Basic and Agentic instructions edited in Settings.

Revision ID: 0037
Revises: 0036
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0037"
down_revision: str | Sequence[str] | None = "0036"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "instructions_settings",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("basic", sa.Text(), server_default="", nullable=False),
        sa.Column("agentic", sa.Text(), server_default="", nullable=False),
        sa.CheckConstraint("id = 1", name="singleton"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_instructions_settings")),
    )
    op.execute(
        sa.text(
            "INSERT INTO instructions_settings (id, basic, agentic) VALUES (1, '', '')"
        )
    )


def downgrade() -> None:
    op.drop_table("instructions_settings")
