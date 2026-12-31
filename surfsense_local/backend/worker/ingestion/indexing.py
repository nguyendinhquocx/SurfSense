from sqlalchemy import delete, text
from sqlalchemy.orm import Session
from sqlite_vec import serialize_float32

from modules.chunks.models import Chunk
from modules.documents.models import Document
from modules.embedding import encoder
from modules.embedding.active import ActiveIndex
from modules.embedding.vector_table import checked
from worker.ingestion.chunking import Passage

# Keeps a long title or a deep outline from crowding the passage out of the model.
CONTEXT_CHARS = 160


def embed_passages(
    index: ActiveIndex, passages: list[Passage], title: str
) -> list[list[float]]:
    """Embed each passage behind the name of what it came from."""
    texts = []
    for passage in passages:
        context = "\n".join(filter(None, (title, passage.headings)))
        texts.append(f"{context[:CONTEXT_CHARS]}\n{passage.text}".lstrip())
    return encoder.embed(index.spec, texts, encoder.Purpose.DOCUMENT) if texts else []


def replace_chunks(
    session: Session,
    document: Document,
    index: ActiveIndex,
    passages: list[Passage],
    vectors: list[list[float]],
) -> None:
    """Swap a document's chunks and their vectors for a fresh set."""
    # The delete trigger clears both indexes for the old rows.
    session.execute(delete(Chunk).where(Chunk.document_id == document.id))

    rows = [
        Chunk(
            document_id=document.id,
            position=position,
            content=passage.text,
            title=document.title,
            headings=passage.headings,
            embedding=serialize_float32(vector),
            start_line=passage.start_line,
            end_line=passage.end_line,
        )
        for position, (passage, vector) in enumerate(
            zip(passages, vectors, strict=True)
        )
    ]
    session.add_all(rows)
    session.flush()  # The vector rows key on chunk ids, assigned here.

    if rows:
        session.execute(
            text(
                f"INSERT INTO {checked(index.vector_table)}(rowid, embedding) "
                "VALUES (:id, :embedding)"
            ),
            [{"id": row.id, "embedding": row.embedding} for row in rows],
        )
    document.embedding_index_id = index.id
