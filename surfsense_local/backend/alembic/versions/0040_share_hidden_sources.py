"""A link can answer from its sources without showing them.

Revision ID: 0040
Revises: 0039
"""

import sqlalchemy as sa

from alembic import op

revision = "0040"
down_revision = "0039"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "share_links",
        sa.Column("hide_sources", sa.Boolean, nullable=False, server_default="0"),
    )
    # Every reply so far was written with the file names in front of the model.
    op.add_column(
        "share_turns",
        sa.Column("named_sources", sa.Boolean, nullable=False, server_default="1"),
    )


def downgrade() -> None:
    with op.batch_alter_table("share_links") as batch:
        batch.drop_column("hide_sources")
    with op.batch_alter_table("share_turns") as batch:
        batch.drop_column("named_sources")
