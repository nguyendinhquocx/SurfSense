"""A visitor's turns are kept apart by conversation.

Revision ID: 0039
Revises: 0038
"""

import sqlalchemy as sa

from alembic import op

revision = "0039"
down_revision = "0038"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The highest guest number the link has handed out, never reused.
    op.add_column(
        "share_links",
        sa.Column("guest_count", sa.Integer, nullable=False, server_default="0"),
    )
    op.add_column(
        "share_turns",
        sa.Column("conversation", sa.String(32), nullable=False, server_default=""),
    )
    op.add_column(
        "share_turns",
        sa.Column("visitor_number", sa.Integer, nullable=False, server_default="0"),
    )
    # Guest 1 is whoever asked the link first.
    op.execute(
        """
        UPDATE share_turns SET visitor_number = (
            SELECT count(DISTINCT earlier.visitor_hash) FROM share_turns AS earlier
            WHERE earlier.share_id = share_turns.share_id AND earlier.id <= (
                SELECT min(own.id) FROM share_turns AS own
                WHERE own.share_id = share_turns.share_id
                  AND own.visitor_hash = share_turns.visitor_hash
            )
        )
        """
    )
    op.execute(
        """
        UPDATE share_links SET guest_count = (
            SELECT coalesce(max(visitor_number), 0) FROM share_turns
            WHERE share_turns.share_id = share_links.id
        )
        """
    )


def downgrade() -> None:
    with op.batch_alter_table("share_links") as batch:
        batch.drop_column("guest_count")
    with op.batch_alter_table("share_turns") as batch:
        batch.drop_column("visitor_number")
        batch.drop_column("conversation")
