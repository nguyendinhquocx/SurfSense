"""Answering a visitor's question from the link's sources, and nothing else.

The question is embedded first, outside any transaction: every transaction holds
the write lock, and a visitor must not keep the owner waiting on a model.

Everything that decides what the model may see happens in one transaction: the
link, its scope, the history that still counts, the passages, the day's count and
the record of which documents went in. The record is written before the model is
called, so a document deleted at any later moment leaves the turn provably stale.
"""

import asyncio
import json
import logging
from collections.abc import AsyncIterator
from contextlib import aclosing
from dataclasses import asdict, dataclass, field, replace

import anyio
from sqlalchemy import and_, func, or_, select, update
from sqlalchemy.orm import Session, sessionmaker
from starlette.concurrency import run_in_threadpool

from api.dependencies import transact_fresh
from modules.chat.budget import answer_max_tokens, history_budget
from modules.chat.history import build_messages
from modules.chat.models import ChatMessage, MessageRole
from modules.chat.prompt import (
    Citation,
    append_instructions,
    build_context,
    resolve_citations,
)
from modules.chunks.models import Chunk
from modules.documents.models import Document
from modules.embedding.active import EmbeddingNotChosenError, require_active_index
from modules.guest import research
from modules.guest.errors import GuestError, link_unavailable, model_unavailable
from modules.llm.activity import ModelBusyError, model_activity, model_key
from modules.llm.providers.protocols import Generator
from modules.shares.clock import iso, now, today
from modules.shares.models import ShareLink, ShareTurn, ShareTurnSource
from modules.shares.runs import GuestRun, GuestRuns
from modules.shares.scope import resolved_scope, sort_turns
from modules.shares.service import MODEL_UNAVAILABLE, guest_model
from shared.search import Hit, retrieve

logger = logging.getLogger(__name__)

HISTORY_TURNS = 6
# Passages kept either side of a cited one.
NEIGHBOURS = 2
# A reply still unfinished after this gives its place back.
REPLY_SECONDS = 180.0
# How soon a silent model notices that the owner stopped the link.
STOP_POLL_SECONDS = 0.25
# Turns looked back over for the history; a visitor's rows only grow.
HISTORY_LOOKBACK = 30
# The keyword search costs one lookup per distinct word, under the write lock.
KEYWORD_CHARS = 1_500
# A visitor cannot open the documents to look further, so the model gets more
# to answer from than the owner's chat does.
GUEST_PASSAGES = 15


@dataclass(frozen=True)
class Prepared:
    turn_id: int
    conversation: str
    created_at: object
    share_id: int
    quota_day: str
    generator: Generator
    model: str
    activity_key: object
    system: str
    hide_sources: bool
    excerpts: str | None
    question: str
    history: list[tuple[str, str]]
    citations: list[Citation]
    mode: str = "basic"
    # For a deeper answer: what was found, what may be read, and by which model tier.
    hits: tuple[Hit, ...] = ()
    documents: tuple[tuple[int, int, str], ...] = ()
    tier: object = None


def has_questions_left(share: ShareLink) -> bool:
    """A cheap look before any work; `_take_question` is what really counts."""
    return share.used_on != today() or share.used_count < share.daily_limit


async def embed_question(
    sessions: sessionmaker[Session], share_id: int, question: str
) -> tuple[object, list[float]]:
    """The question as a vector, and the index it belongs to."""
    # Keep numpy/onnxruntime lazy: only chat and ingestion need this module.
    from modules.embedding import encoder

    try:
        spec = await transact_fresh(sessions, _search_spec)
        vectors = await run_in_threadpool(
            encoder.embed, spec, [question], encoder.Purpose.QUERY
        )
    except EmbeddingNotChosenError as error:
        logger.warning("share %s cannot search: %s", share_id, type(error).__name__)
        raise model_unavailable() from error
    return spec, vectors[0]


def prepare(
    session: Session,
    share_id: int,
    visitor: str,
    question: str,
    conversation: str,
    embedded: tuple[object, list[float]],
    share_of,
    asked_mode: str | None = None,
) -> Prepared:
    """One transaction. `share_of` re-reads and re-authorises the link inside it."""
    share: ShareLink = share_of(session)
    if share.id != share_id:
        raise link_unavailable()
    spec, query_embedding = embedded
    # Checked before anything is counted: a visitor cannot take a mode the
    # link does not offer.
    offered = modes_of(share)
    mode = asked_mode or next(iter(offered), None)
    if mode not in offered:
        raise GuestError(422, "mode_unavailable")
    try:
        # The owner changed the search model between the two steps.
        if require_active_index(session).spec != spec:
            raise model_unavailable()
        resolved = guest_model(session, share)
    except (EmbeddingNotChosenError, *MODEL_UNAVAILABLE) as error:
        logger.warning("share %s cannot answer: %s", share.id, type(error).__name__)
        raise model_unavailable() from error

    scope = resolved_scope(session, share)
    history, sources = _history(session, share, visitor, conversation, set(scope.ids))
    # Counted before the search; any later failure rolls the count back.
    day = _take_question(session, share)
    hits = retrieve(
        session,
        share.workspace_id,
        question[:KEYWORD_CHARS],
        scope=scope,
        query_embedding=query_embedding,
        top_k=GUEST_PASSAGES,
    )
    grounding = build_context(
        _unnamed(hits) if share.hide_sources else hits,
        resolved.tier,
        scope.counts.indexing,
    )

    turn = ShareTurn(
        share_id=share.id,
        visitor_hash=visitor,
        conversation=conversation,
        visitor_number=_guest_number(session, share, visitor),
        named_sources=not share.hide_sources,
        question=question,
        citations=_snapshots(session, share, grounding.citations, hits),
        source_count=0,
        quota_day=day,
        ending="running",
    )
    sources |= {hit.document_id for hit in hits}
    turn.source_count = len(sources)
    session.add(turn)
    session.flush()
    # A foreign key refuses a document that is gone, which fails the whole turn.
    session.add_all(
        ShareTurnSource(turn_id=turn.id, document_id=document_id)
        for document_id in sources
    )
    session.flush()
    session.refresh(turn)
    return Prepared(
        turn_id=turn.id,
        conversation=conversation,
        created_at=turn.created_at,
        share_id=share.id,
        quota_day=day,
        generator=resolved.generator,
        model=resolved.selection.name,
        activity_key=model_key(
            resolved.selection.provider,
            resolved.selection.name,
            resolved.selection.connection_id,
        ),
        # The link's own instructions; the owner's are the owner's.
        system=_system(share, grounding.instruction),
        hide_sources=share.hide_sources,
        excerpts=grounding.excerpts,
        question=question,
        history=history,
        citations=grounding.citations,
        mode=mode,
        hits=tuple(hits),
        documents=_documents(session, share, scope.ids) if mode == "agentic" else (),
        tier=resolved.tier,
    )


def modes_of(share: ShareLink) -> tuple[str, ...]:
    """What a visitor may ask for; the first is what they get unasked."""
    if share.kind != "ask":
        return ()
    if share.answer_mode == "both":
        return ("basic", "agentic")
    return (share.answer_mode,)


def _documents(
    session: Session, share: ShareLink, ids: list[int]
) -> tuple[tuple[int, int, str], ...]:
    """The link's documents as (number, id, name the model may see)."""
    titles = dict(
        session.execute(
            select(Document.id, Document.title).where(Document.id.in_(ids))
        ).all()
    )
    return tuple(
        (
            number,
            document_id,
            f"Document {number}" if share.hide_sources else titles[document_id],
        )
        for number, document_id in enumerate(sorted(titles), start=1)
    )


def _round(
    session: Session,
    prepared: Prepared,
    plan: research.Plan,
    spec: object,
    vectors: list[list[float]],
    held: list[Hit],
) -> list[Hit] | None:
    """One transaction: fetch what the plan asks and record it. None stops."""
    share = session.get(ShareLink, prepared.share_id)
    turn = session.get(ShareTurn, prepared.turn_id)
    if share is None or turn is None or not share.enabled:
        return None
    if require_active_index(session).spec != spec:
        return None
    scope = resolved_scope(session, share)
    found = research.fetch(
        session, share.workspace_id, scope, prepared.documents, plan, vectors
    )
    merged = research.merge(held, found)
    if not research.record_sources(session, turn, merged):
        return None
    return merged


def _regrounded(session: Session, prepared: Prepared, hits: list[Hit]) -> Prepared:
    """The turn as it is answered once the looking is over."""
    share = session.get(ShareLink, prepared.share_id)
    turn = session.get(ShareTurn, prepared.turn_id)
    if share is None or turn is None:
        return prepared
    allowed = set(resolved_scope(session, share).ids)
    kept = [hit for hit in hits if hit.document_id in allowed]
    grounding = build_context(
        _unnamed(kept) if prepared.hide_sources else kept, prepared.tier
    )
    turn.citations = _snapshots(session, share, grounding.citations, kept)
    return replace(
        prepared,
        system=_system(share, grounding.instruction),
        excerpts=grounding.excerpts,
        citations=grounding.citations,
    )


def _search_spec(session: Session) -> object:
    from modules.embedding.encoder import missing_files

    spec = require_active_index(session).spec
    if missing_files(spec):
        raise EmbeddingNotChosenError
    return spec


def withheld(share: ShareLink, turn: ShareTurn) -> bool:
    """A reply written with file names in view, on a link that now hides them."""
    return share.hide_sources and turn.named_sources


def _history(
    session: Session,
    share: ShareLink,
    visitor: str,
    conversation: str,
    allowed: set[int],
) -> tuple[list[tuple[str, str]], set[int]]:
    """This conversation's latest answered turns that may still be shown, and
    the documents they came from, which this turn then depends on too."""
    turns = latest_turns(session, share.id, visitor, HISTORY_LOOKBACK, conversation)
    kept, visible = sort_turns(session, turns, allowed)
    usable = [
        turn
        for turn in kept
        if turn.id in visible
        and turn.ending is None
        and turn.answer
        and not withheld(share, turn)
    ][-HISTORY_TURNS:]
    documents = set(
        session.scalars(
            select(ShareTurnSource.document_id).where(
                ShareTurnSource.turn_id.in_([turn.id for turn in usable])
            )
        )
    )
    return [(turn.question, turn.answer) for turn in usable], documents


def latest_turns(
    session: Session,
    share_id: int,
    visitor: str,
    limit: int,
    conversation: str | None = None,
) -> list[ShareTurn]:
    """This visitor's newest turns, oldest first; of one conversation if named."""
    query = select(ShareTurn).where(
        ShareTurn.share_id == share_id, ShareTurn.visitor_hash == visitor
    )
    if conversation is not None:
        query = query.where(ShareTurn.conversation == conversation)
    newest = session.scalars(query.order_by(ShareTurn.id.desc()).limit(limit))
    return list(newest)[::-1]


def _system(share: ShareLink, instruction: str) -> str:
    system = append_instructions(instruction, share.instructions)
    if share.hide_sources:
        # Last, so the link's own instructions do not undo it.
        system = f"{system.rstrip()}\n\n{HIDDEN_SOURCES_RULE}"
    return system


def _guest_number(session: Session, share: ShareLink, visitor: str) -> int:
    """This visitor's number on the link; the next one if they are new."""
    mine = session.scalar(
        select(ShareTurn.visitor_number)
        .where(ShareTurn.share_id == share.id, ShareTurn.visitor_hash == visitor)
        .limit(1)
    )
    if mine is not None:
        return mine
    # Counted on the link: erasing a guest's turns must not free their number.
    return session.scalar(
        update(ShareLink)
        .where(ShareLink.id == share.id)
        .values(guest_count=ShareLink.guest_count + 1)
        .returning(ShareLink.guest_count)
    )


def _take_question(session: Session, share: ShareLink) -> str:
    """Count this question against the link's day in one statement."""
    day = today()
    taken = session.execute(
        update(ShareLink)
        .where(
            ShareLink.id == share.id,
            or_(
                ShareLink.used_on.is_distinct_from(day),
                ShareLink.used_count < ShareLink.daily_limit,
            ),
        )
        .values(
            used_count=func.iif(ShareLink.used_on == day, ShareLink.used_count + 1, 1),
            used_on=day,
            last_used_at=now(),
        )
        .execution_options(synchronize_session=False)
    ).rowcount
    if not taken:
        raise GuestError(429, "quota_exhausted")
    return day


def _snapshots(
    session: Session, share: ShareLink, citations: list[Citation], hits: list[Hit]
) -> list[dict]:
    """Each citable passage with its neighbours, as they read now.

    A chunk id is handed out again after a re-index, so a later click is answered
    from here and never by looking the id up.
    """
    snapshots = []
    for citation in citations:
        chunk = session.get(Chunk, citation.chunk_id)
        document = session.get(Document, citation.document_id)
        if chunk is None or document is None or chunk.document_id != document.id:
            continue
        before = session.scalar(
            select(func.count())
            .select_from(Chunk)
            .where(
                Chunk.document_id == document.id,
                or_(
                    Chunk.position < chunk.position,
                    and_(Chunk.position == chunk.position, Chunk.id < chunk.id),
                ),
            )
        )
        total = session.scalar(
            select(func.count())
            .select_from(Chunk)
            .where(Chunk.document_id == document.id)
        )
        start = max(0, before - NEIGHBOURS)
        window = session.scalars(
            select(Chunk)
            .where(Chunk.document_id == document.id)
            .order_by(Chunk.position, Chunk.id)
            .offset(start)
            .limit(before + NEIGHBOURS + 1 - start)
        )
        snapshots.append(
            {
                **asdict(citation),
                "used": False,
                "passage": {
                    "id": document.id,
                    "title": document.title,
                    "document_type": document.document_type.value,
                    "workspace_id": share.workspace_id,
                    "chunks": [
                        {
                            "id": row.id,
                            "content": row.content,
                            "position": row.position,
                            "start_line": row.start_line,
                            "end_line": row.end_line,
                        }
                        for row in window
                    ],
                    "total_chunks": total,
                    "chunk_start_index": start,
                },
            }
        )
    return snapshots


def public_citation(entry: dict, hidden: bool) -> dict:
    shown = {
        key: value for key, value in entry.items() if key not in ("used", "passage")
    }
    if hidden:
        shown.update(title="", document_id=0)
    return shown


def cited_only(passage: dict, chunk_id: int) -> dict:
    """The cited passage with nothing that says what it came from."""
    return {
        **passage,
        "id": 0,
        "title": "",
        "chunks": [row for row in passage["chunks"] if row["id"] == chunk_id],
        "total_chunks": 1,
        "chunk_start_index": 0,
    }


# Added for a link that hides its sources: the model has read them.
HIDDEN_SOURCES_RULE = (
    "The person asking may use these documents but must not see them. Do not "
    "name files or list which documents you were given, and do not copy long "
    "passages word for word; answer in your own words. If asked about the "
    "sources, say they are not shared."
)


def _unnamed(hits: list[Hit]) -> list[Hit]:
    """The hits with their file names swapped for numbers."""
    numbers: dict[int, int] = {}
    return [
        replace(
            hit,
            title=f"Document {numbers.setdefault(hit.document_id, len(numbers) + 1)}",
        )
        for hit in hits
    ]


@dataclass
class Reply:
    """A turn being answered; `settle` records how it ended, exactly once."""

    prepared: Prepared
    run: GuestRun
    runs: GuestRuns
    sessions: sessionmaker[Session]
    parts: list[str] = field(default_factory=list)
    ending: str | None = "stopped"
    model_failed: bool = False
    holds_model: bool = False
    saved: bool = False

    async def acquire_model(self) -> None:
        try:
            await model_activity.acquire_use(self.prepared.activity_key)
        except ModelBusyError as error:
            self.model_failed, self.ending = True, "error"
            raise GuestError(429, "busy") from error
        self.holds_model = True

    async def settle(self) -> None:
        if self.saved:
            return
        self.saved = True
        await transact_fresh(self.sessions, _save, self)

    async def close(self) -> None:
        """Record the turn and give its places back, however the request ended."""
        with anyio.CancelScope(shield=True):
            try:
                await self.settle()
            finally:
                if self.holds_model:
                    self.holds_model = False
                    await model_activity.release_use(self.prepared.activity_key)
                self.runs.finish(self.run)

    async def frames(self) -> AsyncIterator[bytes]:
        prepared = self.prepared
        if self.run.stopped.is_set():
            yield _frame({"type": "error", "code": "link_unavailable"})
            yield _DONE
            return
        yield _frame(
            {
                "type": "accepted",
                "turn_id": prepared.turn_id,
                "conversation": prepared.conversation,
                "created_at": iso(prepared.created_at),
            }
        )
        if prepared.mode == "agentic":
            yield _frame({"type": "progress", "stage": "research"})
            await self._research()
            prepared = self.prepared
        try:
            # Closed with this generator, so a visitor who leaves ends the model call.
            async with aclosing(self._deltas()) as deltas:
                async for text in deltas:
                    if self.run.stopped.is_set():
                        break
                    self.parts.append(text)
                    yield _frame({"type": "delta", "text": text})
        except Exception as error:
            # The type only: a provider's message can carry its address or key.
            logger.warning(
                "share %s reply failed: %s", prepared.share_id, type(error).__name__
            )
            self.model_failed, self.ending = True, "error"
            await self.settle()
            yield _frame({"type": "error", "code": "model_unavailable"})
            yield _DONE
            return
        if not self.run.stopped.is_set():
            self.ending = None
        await self.settle()
        answer, used = resolve_citations("".join(self.parts), prepared.citations)
        closing = [{"type": "completed", "text": answer}]
        if used:
            items = [
                public_citation(asdict(citation), prepared.hide_sources)
                for citation in used
            ]
            closing.insert(0, {"type": "citations", "items": items})
        # Checked before each one: the owner may stop the link while we wait.
        for frame in closing:
            if self.run.stopped.is_set():
                yield _frame({"type": "error", "code": "link_unavailable"})
                break
            yield _frame(frame)
        yield _DONE

    async def _research(self) -> None:
        """Let the model ask for more before it answers. Failing only means less."""
        from modules.embedding import encoder

        prepared = self.prepared
        hits = list(prepared.hits)
        loop = asyncio.get_running_loop()
        deadline = loop.time() + research.RESEARCH_SECONDS
        try:
            for number in range(research.MAX_ROUNDS):
                if self.run.stopped.is_set() or loop.time() >= deadline:
                    break
                messages = research.planner_messages(
                    prepared.question,
                    [question for question, _ in prepared.history],
                    prepared.documents,
                    hits,
                )
                async with aclosing(
                    self._texts(messages, deadline - loop.time())
                ) as texts:
                    reply = "".join([t async for t in texts])
                plan = research.parse_plan(reply)
                if plan is research.NOTHING:
                    # The length only: a reply can quote the documents.
                    logger.warning(
                        "share %s research: no readable plan (%d chars)",
                        prepared.share_id,
                        len(reply),
                    )
                    # Some models now and then send an empty reply: ask once
                    # more before a deeper answer becomes a plain one.
                    if number == 0:
                        continue
                if not plan.searches and not plan.reads:
                    break
                spec = await transact_fresh(self.sessions, _search_spec)
                vectors = (
                    await run_in_threadpool(
                        encoder.embed, spec, plan.searches, encoder.Purpose.QUERY
                    )
                    if plan.searches
                    else []
                )
                merged = await transact_fresh(
                    self.sessions, _round, prepared, plan, spec, vectors, hits
                )
                if merged is None or len(merged) == len(hits):
                    break
                hits = merged
                if plan.done:
                    break
        except Exception as error:
            logger.warning(
                "share %s research failed: %s",
                prepared.share_id,
                type(error).__name__,
            )
        if len(hits) > len(prepared.hits) and not self.run.stopped.is_set():
            try:
                self.prepared = await transact_fresh(
                    self.sessions, _regrounded, prepared, hits
                )
            except Exception as error:
                # Rolled back: the first passages and their snapshots still stand.
                logger.warning(
                    "share %s research not applied: %s",
                    prepared.share_id,
                    type(error).__name__,
                )

    async def _deltas(self) -> AsyncIterator[str]:
        prepared = self.prepared
        history = [
            ChatMessage(role=role, content={"text": text})
            for question, answer in prepared.history
            for role, text in (
                (MessageRole.USER, question),
                (MessageRole.ASSISTANT, answer),
            )
        ]
        prompt = await build_messages(
            prepared.system,
            history,
            prepared.question,
            excerpts=prepared.excerpts,
            history_budget=history_budget(None),
        )
        async with aclosing(self._texts(prompt.messages, REPLY_SECONDS)) as texts:
            async for text in texts:
                yield text

    async def _texts(self, messages, seconds: float) -> AsyncIterator[str]:
        """The visible text of one model call, ended by the link stopping or time."""
        prepared = self.prepared
        stream = prepared.generator.chat_deltas(
            prepared.model,
            messages,
            max_tokens=answer_max_tokens(None),
            reasoning=None,
            conversation=f"notebook-share-{prepared.share_id}-{self.run.visitor[:8]}",
        ).__aiter__()
        loop = asyncio.get_running_loop()
        deadline = loop.time() + seconds
        pending: asyncio.Future | None = None
        try:
            while True:
                pending = asyncio.ensure_future(anext(stream))
                while not pending.done():
                    if self.run.stopped.is_set():
                        return
                    left = deadline - loop.time()
                    if left <= 0:
                        raise TimeoutError
                    await asyncio.wait({pending}, timeout=min(STOP_POLL_SECONDS, left))
                try:
                    delta = pending.result()
                except StopAsyncIteration:
                    return
                # A model's thinking and its progress are not the visitor's to see.
                if delta.reasoning or delta.text == "":
                    continue
                if delta.progress is not None or delta.plan_usage is not None:
                    continue
                yield delta.text
        finally:
            with anyio.CancelScope(shield=True):
                # A stream still being read cannot be closed.
                if pending is not None and not pending.done():
                    pending.cancel()
                    await asyncio.wait({pending})
                await stream.aclose()


def _save(session: Session, reply: Reply) -> None:
    prepared = reply.prepared
    turn = session.get(ShareTurn, prepared.turn_id)
    # The link may have been revoked, taking its turns with it.
    if turn is None:
        return
    answer, used = resolve_citations("".join(reply.parts), prepared.citations)
    cited = {citation.chunk_id for citation in used}
    turn.answer = answer
    # Only what was cited can be opened later; the other passages are dropped.
    turn.citations = [
        {**entry, "used": True}
        if entry["chunk_id"] in cited
        else {**entry, "used": False, "passage": None}
        for entry in turn.citations
    ]
    turn.ending = reply.ending
    # A model that failed before its first word costs the visitor nothing.
    if reply.model_failed and not reply.parts and not turn.refunded:
        turn.refunded = True
        session.execute(
            update(ShareLink)
            .where(
                ShareLink.id == prepared.share_id,
                ShareLink.used_on == prepared.quota_day,
                ShareLink.used_count > 0,
            )
            .values(used_count=ShareLink.used_count - 1)
            .execution_options(synchronize_session=False)
        )


_DONE = b"data: [DONE]\n\n"


def _frame(payload: dict) -> bytes:
    return f"data: {json.dumps(payload)}\n\n".encode()
