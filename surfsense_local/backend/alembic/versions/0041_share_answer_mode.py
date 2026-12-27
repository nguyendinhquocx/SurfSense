"""A link says how deeply a visitor's question may be answered.

Revision ID: 0041
Revises: 0040
"""

import sqlalchemy as sa

from alembic import op

revision = "0041"
down_revision = "0040"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "share_links",
        sa.Column("answer_mode", sa.String(8), nullable=False, server_default="basic"),
    )


def downgrade() -> None:
    with op.batch_alter_table("share_links") as batch:
        batch.drop_column("answer_mode")
