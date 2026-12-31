"""Find Vietnamese typed without marks, and let a chunk carry where it sits.

A question typed without diacritics matched almost none of a Vietnamese
document: the keyword index kept them, and `đ` is a letter of its own that no
`remove_diacritics` level folds. A chunk also said nothing of the document or
section it came from, so two documents worded alike could not be told apart.

The index now keeps its own folded copy. Deleting from it then needs only the
rowid, which cannot drift from what was inserted the way an external-content
delete can. Stored vectors are left as they are; a re-index adds the context.

Revision ID: 0042
Revises: 0041

"""

from collections.abc import Sequence

from alembic import op

revision: str = "0042"
down_revision: str | Sequence[str] | None = "0041"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TOKENIZER = "unicode61 remove_diacritics 2 categories 'L* N* Co M*'"
COLUMNS = ("title", "headings", "content")


def _folded(prefix: str) -> str:
    return ", ".join(
        f"replace(replace({prefix}{column}, 'đ', 'd'), 'Đ', 'D')" for column in COLUMNS
    )


def _drop_index() -> None:
    for trigger in ("insert", "delete", "update"):
        op.execute(f"DROP TRIGGER chunks_after_{trigger}")
    op.execute("DROP TABLE chunks_fts")


def upgrade() -> None:
    _drop_index()
    op.execute("ALTER TABLE chunks ADD COLUMN title VARCHAR")
    op.execute("ALTER TABLE chunks ADD COLUMN headings VARCHAR")
    op.execute(
        "UPDATE chunks SET title = "
        "(SELECT title FROM documents WHERE documents.id = chunks.document_id)"
    )
    names = ", ".join(COLUMNS)
    op.execute(
        f'CREATE VIRTUAL TABLE chunks_fts USING fts5({names}, tokenize="{TOKENIZER}")'
    )
    op.execute(
        f"INSERT INTO chunks_fts(rowid, {names}) SELECT id, {_folded('')} FROM chunks"
    )
    insert = (
        f"INSERT INTO chunks_fts(rowid, {names}) VALUES (new.id, {_folded('new.')});"
    )
    op.execute(
        f"CREATE TRIGGER chunks_after_insert AFTER INSERT ON chunks BEGIN {insert} END"
    )
    op.execute("""
        CREATE TRIGGER chunks_after_delete AFTER DELETE ON chunks BEGIN
          DELETE FROM chunks_fts WHERE rowid = old.id;
          DELETE FROM chunk_vectors WHERE rowid = old.id;
        END
    """)
    op.execute(
        "CREATE TRIGGER chunks_after_update AFTER UPDATE ON chunks BEGIN "
        f"DELETE FROM chunks_fts WHERE rowid = old.id; {insert} END"
    )
    # A rename runs no ingest, so the index follows it here.
    op.execute("""
        CREATE TRIGGER documents_after_retitle AFTER UPDATE OF title ON documents
        WHEN old.title IS NOT new.title BEGIN
          UPDATE chunks SET title = new.title WHERE document_id = new.id;
        END
    """)


def downgrade() -> None:
    op.execute("DROP TRIGGER documents_after_retitle")
    _drop_index()
    op.execute("ALTER TABLE chunks DROP COLUMN title")
    op.execute("ALTER TABLE chunks DROP COLUMN headings")
    op.execute(
        "CREATE VIRTUAL TABLE chunks_fts USING fts5("
        "content, content='chunks', content_rowid='id', "
        "tokenize=\"unicode61 categories 'L* N* Co M*'\")"
    )
    op.execute("INSERT INTO chunks_fts(chunks_fts) VALUES('rebuild')")
    op.execute("""
        CREATE TRIGGER chunks_after_insert AFTER INSERT ON chunks BEGIN
          INSERT INTO chunks_fts(rowid, content) VALUES (new.id, new.content);
        END
    """)
    op.execute("""
        CREATE TRIGGER chunks_after_delete AFTER DELETE ON chunks BEGIN
          INSERT INTO chunks_fts(chunks_fts, rowid, content)
            VALUES ('delete', old.id, old.content);
          DELETE FROM chunk_vectors WHERE rowid = old.id;
        END
    """)
    op.execute("""
        CREATE TRIGGER chunks_after_update AFTER UPDATE ON chunks BEGIN
          INSERT INTO chunks_fts(chunks_fts, rowid, content)
            VALUES ('delete', old.id, old.content);
          INSERT INTO chunks_fts(rowid, content) VALUES (new.id, new.content);
        END
    """)
