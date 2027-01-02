"""The owner's side of share links, behind the same sign-in as the rest of /api."""

import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from api.dependencies import SessionDep, transact
from modules.llm.connections.listing import connection_models
from modules.llm.connections.router import allowed_connection
from modules.llm.model_type import ModelType
from modules.llm.models import ProviderConnection
from modules.llm.resolution import ModelResolutionError
from modules.llm.selectable import selectable_for
from modules.shares.clock import iso
from modules.shares.models import ShareLink, ShareTurn
from modules.shares.runs import GuestRuns
from modules.shares.schemas import (
    OwnerTurn,
    OwnerTurns,
    ShareCreate,
    ShareDetail,
    ShareModels,
    ShareRead,
    ShareUpdate,
)
from modules.shares.scope import resolved_scope, sort_turns, store_scope, workspace_of
from modules.shares.secrets import new_token, password_hash, token_hash
from modules.shares.service import (
    answers_visitors,
    guest_connection,
    share_detail,
    share_read,
)
from shared.secrets import encrypt

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/shares", tags=["shares"])


def _share(share_id: int, session: SessionDep) -> ShareLink:
    share = session.get(ShareLink, share_id)
    if share is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "share link not found")
    return share


ShareDep = Annotated[ShareLink, Depends(_share)]


def _runs(request: Request) -> GuestRuns:
    return request.app.state.guest_runs


RunsDep = Annotated[GuestRuns, Depends(_runs)]


def _require_guest_connection(session: Session, connection_id: int) -> None:
    try:
        guest_connection(session, connection_id)
    except ModelResolutionError as error:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "choose a connection that can write text",
        ) from error


@router.get("", response_model=list[ShareRead], summary="List share links")
def list_shares(session: SessionDep) -> list[ShareRead]:
    shares = session.scalars(select(ShareLink).order_by(ShareLink.id.desc())).all()
    return [share_read(session, share) for share in shares]


def _guest_connections(session: Session) -> list[tuple[int, str]]:
    return [
        (connection.id, connection.label)
        for connection in session.scalars(
            select(ProviderConnection).order_by(ProviderConnection.label)
        )
        if answers_visitors(connection)
    ]


@router.get(
    "/models",
    response_model=list[ShareModels],
    summary="Connections and models a link can answer with",
)
async def list_share_models(session: SessionDep) -> list[ShareModels]:
    listed: list[ShareModels] = []
    for connection_id, label in await transact(session, _guest_connections):
        names: list[str] = []
        try:
            connection = await transact(session, allowed_connection, connection_id)
            names = [
                model.name
                for model in await connection_models(session, connection)
                if not model.unusable_reason
                and (
                    not model.capability_known
                    or ModelType.TEXT_GEN
                    in selectable_for(model.types, model.capability_known)
                )
            ]
        except Exception:
            # An unreachable or blocked host still shows; its model can be typed.
            logger.warning("could not list the models of connection %s", connection_id)
        listed.append(
            ShareModels(
                connection_id=connection_id, connection_label=label, models=names
            )
        )
    return listed


@router.post(
    "",
    response_model=ShareDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Create a share link",
)
def create_share(payload: ShareCreate, session: SessionDep) -> ShareDetail:
    if payload.connection_id is not None:
        _require_guest_connection(session, payload.connection_id)
    scope = payload.scope.to_scope()
    token = new_token()
    share = ShareLink(
        workspace_id=workspace_of(session, scope),
        name=payload.name,
        token_hash=token_hash(token),
        token_ciphertext=encrypt(token),
        kind=payload.kind,
        connection_id=payload.connection_id,
        model_name=payload.model_name or "",
        password_hash=password_hash(payload.password) if payload.password else None,
        expires_at=payload.expires_at,
        allow_download=payload.allow_download,
        hide_sources=payload.hide_sources,
        answer_mode=payload.answer_mode,
        daily_limit=payload.daily_limit,
        instructions=payload.instructions,
    )
    session.add(share)
    session.flush()
    store_scope(session, share, scope)
    session.refresh(share)
    return share_detail(session, share)


@router.get("/{share_id}", response_model=ShareDetail, summary="Read a share link")
def read_share(share: ShareDep, session: SessionDep) -> ShareDetail:
    return share_detail(session, share)


@router.patch("/{share_id}", response_model=ShareDetail, summary="Change a share link")
def update_share(
    payload: ShareUpdate, share: ShareDep, session: SessionDep, runs: RunsDep
) -> ShareDetail:
    sent = payload.model_fields_set
    if share.kind == "read" and (
        payload.connection_id is not None
        or payload.model_name is not None
        or payload.hide_sources
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "a read-only link has no model and hides no sources",
        )
    if payload.connection_id is not None:
        _require_guest_connection(session, payload.connection_id)
        share.connection_id = payload.connection_id
    if payload.scope is not None:
        scope = payload.scope.to_scope()
        if workspace_of(session, scope) != share.workspace_id:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT,
                "a chosen source is not in this link's workspace",
            )
        store_scope(session, share, scope)
    for field in (
        "name",
        "model_name",
        "allow_download",
        "hide_sources",
        "answer_mode",
        "daily_limit",
        "instructions",
        "enabled",
    ):
        value = getattr(payload, field)
        if value is not None:
            setattr(share, field, value)
    if "expires_at" in sent:
        share.expires_at = payload.expires_at
    if "password" in sent:
        share.password_hash = (
            password_hash(payload.password) if payload.password else None
        )
        # Every cookie that opened the old password stops counting.
        share.password_version += 1
    session.flush()
    detail = share_detail(session, share)
    # Committed before stopping, so no reply can start on the old terms after.
    session.commit()
    runs.stop(detail.id)
    return detail


@router.delete(
    "/{share_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke a share link",
)
def delete_share(share: ShareDep, session: SessionDep, runs: RunsDep) -> Response:
    share_id = share.id
    session.delete(share)
    session.commit()
    runs.stop(share_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/{share_id}/turns",
    response_model=OwnerTurns,
    summary="Read what visitors of a link asked",
)
def list_share_turns(
    share: ShareDep,
    session: SessionDep,
    before: int | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> OwnerTurns:
    query = select(ShareTurn).where(ShareTurn.share_id == share.id)
    if before is not None:
        query = query.where(ShareTurn.id < before)
    turns = list(session.scalars(query.order_by(ShareTurn.id.desc()).limit(limit + 1)))
    has_more = len(turns) > limit
    kept, visible = sort_turns(
        session, turns[:limit], set(resolved_scope(session, share).ids)
    )
    return OwnerTurns(
        turns=[
            OwnerTurn(
                id=turn.id,
                visitor=turn.visitor_hash[:8],
                visitor_number=turn.visitor_number,
                conversation=turn.conversation,
                question=turn.question,
                answer=turn.answer,
                created_at=iso(turn.created_at),
                hidden=turn.id not in visible,
            )
            for turn in kept
        ],
        has_more=has_more,
    )
