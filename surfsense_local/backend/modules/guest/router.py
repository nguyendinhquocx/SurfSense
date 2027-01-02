"""The visitor's side of a share link. Reached only through the guest listener."""

import json
import mimetypes
import secrets
from typing import Annotated, Literal

import anyio
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, StringConstraints, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.types import Receive, Scope, Send

from api.dependencies import SessionDep, transact_fresh
from modules.documents.models import Document
from modules.documents.original_file import original_path
from modules.guest import auth
from modules.guest.errors import GuestError, not_found
from modules.guest.turns import (
    Reply,
    cited_only,
    embed_question,
    has_questions_left,
    latest_turns,
    modes_of,
    prepare,
    public_citation,
    withheld,
)
from modules.shares.clock import iso
from modules.shares.models import ShareLink, ShareTurn
from modules.shares.runs import GuestRuns
from modules.shares.scope import resolved_scope, sort_turns

router = APIRouter(prefix="/guest", tags=["guest"])

MAX_QUESTION_CHARS = 4_000
# The newest turns a visitor can read back.
SHOWN_TURNS = 50
# A question is a few kilobytes of JSON; anything far past that is not one.
_MAX_BODY_BYTES = 32_768


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Unlock(_Body):
    password: Annotated[str, StringConstraints(min_length=1, max_length=128)]


class Question(_Body):
    # Left out for a new conversation; the server then names it.
    conversation: (
        Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{8,32}$")] | None
    ) = None
    # Left out to take the link's own first choice.
    mode: Literal["basic", "agentic"] | None = None
    text: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=MAX_QUESTION_CHARS
        ),
    ]


async def _read[T: _Body](request: Request, shape: type[T]) -> T:
    """Validated here, so a refusal never echoes back what was sent."""
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > _MAX_BODY_BYTES:
            raise GuestError(422, "invalid")
    try:
        return shape.model_validate(json.loads(body or b"{}"))
    except (ValueError, ValidationError) as error:
        raise GuestError(422, "invalid") from error


def _link(request: Request, session: SessionDep) -> ShareLink:
    """The link, unlocked or not."""
    return auth.open_link(session, auth.presented_token(request))


LinkDep = Annotated[ShareLink, Depends(_link)]


def _open(request: Request, share: LinkDep) -> ShareLink:
    auth.require_unlocked(request, share)
    return share


OpenLinkDep = Annotated[ShareLink, Depends(_open)]


def _visitor(request: Request, response: Response) -> str:
    return auth.visitor_of(request) or auth.new_visitor(response)


VisitorDep = Annotated[str, Depends(_visitor)]


class GuestShare(BaseModel):
    name: str
    # "ask" or "read"; empty until the link is unlocked.
    kind: str
    password_required: bool
    unlocked: bool
    allow_download: bool
    hide_sources: bool
    modes: list[str]


def _downloadable(share: ShareLink) -> bool:
    """A file carries its own name, so a hidden source is never handed out."""
    return share.allow_download and not share.hide_sources


@router.get("/share", response_model=GuestShare)
def read_share(request: Request, share: LinkDep, visitor: VisitorDep) -> GuestShare:
    unlocked = auth.is_unlocked(request, share)
    return GuestShare(
        # A locked link gives nothing away, not even what it is called.
        name=share.name if unlocked else "",
        kind=share.kind if unlocked else "",
        password_required=share.password_hash is not None,
        unlocked=unlocked,
        allow_download=unlocked and _downloadable(share),
        hide_sources=unlocked and share.hide_sources,
        modes=list(modes_of(share)) if unlocked else [],
    )


@router.post("/unlock", status_code=204)
async def unlock(request: Request) -> Response:
    token = auth.presented_token(request)
    payload = await _read(request, Unlock)
    sessions = request.app.state.session_factory
    share = await transact_fresh(sessions, _locked_link, token)
    key = f"{share.id}:{auth.client_address(request)}"
    request.app.state.guest_guesses.count(key)
    if share.password_hash is not None and not await _check(
        request, share.password_hash, payload.password
    ):
        raise GuestError(401, "wrong_password")
    request.app.state.guest_guesses.clear(key)
    response = Response(status_code=204)
    auth.grant_unlock(response, share)
    return response


def _locked_link(session: Session, token: str) -> ShareLink:
    share = auth.open_link(session, token)
    # Read now: the row is expired once this session commits.
    session.expunge(share)
    return share


async def _check(request: Request, stored: str, password: str) -> bool:
    from starlette.concurrency import run_in_threadpool

    return await run_in_threadpool(
        request.app.state.guest_password_checks.matches, stored, password
    )


class GuestSource(BaseModel):
    id: int
    title: str
    mime_type: str | None


@router.get("/sources", response_model=list[GuestSource])
def list_sources(share: OpenLinkDep, session: SessionDep) -> list[GuestSource]:
    if share.hide_sources:
        return []
    ids = resolved_scope(session, share).ids
    documents = session.scalars(
        select(Document).where(Document.id.in_(ids)).order_by(Document.title)
    )
    return [
        GuestSource(id=row.id, title=row.title, mime_type=row.mime_type)
        for row in documents
    ]


class GuestTurn(BaseModel):
    id: int
    conversation: str
    question: str
    answer: str
    citations: list[dict]
    ending: str | None
    created_at: str


def _visible_turns(
    session: Session, share: ShareLink, turns: list[ShareTurn]
) -> list[ShareTurn]:
    kept, visible = sort_turns(session, turns, set(resolved_scope(session, share).ids))
    return [turn for turn in kept if turn.id in visible and not withheld(share, turn)]


@router.get("/turns", response_model=list[GuestTurn])
def list_turns(
    share: OpenLinkDep, session: SessionDep, visitor: VisitorDep
) -> list[GuestTurn]:
    turns = latest_turns(session, share.id, visitor, SHOWN_TURNS)
    return [
        GuestTurn(
            id=turn.id,
            conversation=turn.conversation,
            question=turn.question,
            answer=turn.answer,
            citations=[
                public_citation(entry, share.hide_sources)
                for entry in turn.citations
                if entry["used"]
            ],
            ending=turn.ending,
            created_at=iso(turn.created_at),
        )
        for turn in _visible_turns(session, share, turns)
        if turn.ending != "running"
    ]


@router.get("/turns/{turn_id}/citations/{chunk_id}")
def read_citation(
    turn_id: int,
    chunk_id: int,
    share: OpenLinkDep,
    session: SessionDep,
    visitor: VisitorDep,
) -> dict:
    turn = session.get(ShareTurn, turn_id)
    if turn is None or turn.share_id != share.id or turn.visitor_hash != visitor:
        raise not_found()
    if not _visible_turns(session, share, [turn]):
        raise not_found()
    for entry in turn.citations:
        if entry["chunk_id"] == chunk_id and entry["used"]:
            passage = entry["passage"]
            return cited_only(passage, chunk_id) if share.hide_sources else passage
    raise not_found()


@router.get("/documents/{document_id}/original", response_class=FileResponse)
def read_original(
    document_id: int, share: OpenLinkDep, session: SessionDep
) -> FileResponse:
    if not _downloadable(share):
        raise not_found()
    if document_id not in resolved_scope(session, share).ids:
        raise not_found()
    return _file(session.get(Document, document_id))


# What a reader can show. A stored html or svg is never handed out to be rendered.
_READABLE = frozenset({"text/markdown", "application/pdf"})


@router.get("/documents/{document_id}/view", response_class=FileResponse)
def view_document(
    document_id: int, share: OpenLinkDep, session: SessionDep
) -> FileResponse:
    """The whole file, for reading on the page. Only a read-only link gives it: a
    link that answers shows the passages it cites and nothing more."""
    if share.kind != "read" or document_id not in resolved_scope(session, share).ids:
        raise not_found()
    document = session.get(Document, document_id)
    if document is None or document.mime_type not in _READABLE:
        raise not_found()
    return _file(document)


def _file(document: Document | None) -> FileResponse:
    path = original_path(document) if document else None
    if path is None:
        raise not_found()
    return FileResponse(
        path,
        filename=document.title,
        media_type=document.mime_type
        or mimetypes.guess_type(path.name)[0]
        or "application/octet-stream",
        # Never inline: a stored html or svg would run its script on this origin.
        content_disposition_type="attachment",
        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store"},
    )


class _Stream(StreamingResponse):
    """Settles the turn however the response ends, even if no frame was sent: a
    client gone before the first one leaves a generator that never ran."""

    def __init__(self, reply: Reply) -> None:
        super().__init__(
            reply.frames(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )
        self._reply = reply

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            try:
                # Before the places are given back: the model call ends with it.
                with anyio.CancelScope(shield=True):
                    await self.body_iterator.aclose()
            finally:
                await self._reply.close()


@router.post("/turns")
async def ask(request: Request) -> StreamingResponse:
    token = auth.presented_token(request)
    asked = await _read(request, Question)
    question = asked.text
    conversation = asked.conversation or secrets.token_urlsafe(12)
    sessions = request.app.state.session_factory
    share = await transact_fresh(sessions, _locked_link, token)
    auth.require_unlocked(request, share)
    # Before any model or search work: this link does not answer at all.
    if share.kind != "ask":
        raise not_found()
    if not has_questions_left(share):
        raise GuestError(429, "quota_exhausted")

    minted = Response()
    visitor = auth.visitor_of(request) or auth.new_visitor(minted)
    runs: GuestRuns = request.app.state.guest_runs
    # A place before the link is read again: a change committed earlier is seen
    # by that read, and a later one finds this run here to stop it.
    run = runs.start(share.id, visitor)
    if run is None:
        raise GuestError(429, "busy")

    def authorised(session: Session) -> ShareLink:
        current = auth.open_link(session, token)
        auth.require_unlocked(request, current)
        return current

    try:
        embedded = await embed_question(sessions, share.id, question)
        prepared = await transact_fresh(
            sessions,
            prepare,
            share.id,
            visitor,
            question,
            conversation,
            embedded,
            authorised,
            asked.mode,
        )
    except BaseException:
        runs.finish(run)
        raise
    reply = Reply(prepared, run, runs, sessions)
    try:
        await reply.acquire_model()
    except BaseException:
        await reply.close()
        raise
    response = _Stream(reply)
    for name, value in minted.raw_headers:
        if name == b"set-cookie":
            response.raw_headers.append((name, value))
    return response


def guest_error(_: Request, error: GuestError) -> Response:
    body: dict = {"code": error.code}
    headers = {"Cache-Control": "no-store"}
    if error.retry_after is not None:
        body["retry_after"] = error.retry_after
        headers["Retry-After"] = str(error.retry_after)
    return Response(
        json.dumps(body),
        status_code=error.status,
        media_type="application/json",
        headers=headers,
    )
