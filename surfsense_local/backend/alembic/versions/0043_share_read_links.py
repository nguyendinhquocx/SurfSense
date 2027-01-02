"""A link either answers questions or only lets its sources be read.

Revision ID: 0043
Revises: 0042
"""

import sqlalchemy as sa

from alembic import op

revision = "0043"
down_revision = "0042"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "share_links",
        sa.Column("kind", sa.String(4), nullable=False, server_default="ask"),
    )


def downgrade() -> None:
    # A read link has no model, so it must not turn into one that answers.
    op.execute("DELETE FROM share_links WHERE kind = 'read'")
    with op.batch_alter_table("share_links") as batch:
        batch.drop_column("kind")
