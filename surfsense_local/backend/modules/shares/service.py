"""A link's model and how the owner sees the link."""

from sqlalchemy.orm import Session

from api.config import get_settings
from modules.egress.service import EgressDeniedError
from modules.llm.connections.serves import served_by
from modules.llm.model_type import ModelType
from modules.llm.models import ProviderConnection, SelectedModel
from modules.llm.resolution import (
    ModelResolutionError,
    ResolvedGeneration,
    resolve_generation_of,
)
from modules.shares.clock import iso, today
from modules.shares.models import ShareLink
from modules.shares.schemas import ScopeWrite, ShareDetail, ShareRead
from modules.shares.scope import resolved_scope, stored_scope
from shared.secrets import UnreadableSecretError, decrypt

MODEL_UNAVAILABLE = (ModelResolutionError, EgressDeniedError, UnreadableSecretError)


def answers_visitors(connection: ProviderConnection) -> bool:
    """Any connection that writes text, a signed-in subscription included.

    The owner picks which one pays for each link.
    """
    if connection.auth_kind == "chatgpt" and connection.oauth_ciphertext is None:
        return False
    return ModelType.TEXT_GEN in served_by(connection.auth_kind)


def guest_connection(session: Session, connection_id: int | None) -> ProviderConnection:
    connection = (
        session.get(ProviderConnection, connection_id) if connection_id else None
    )
    if connection is None or not answers_visitors(connection):
        raise ModelResolutionError("this link's connection cannot write text now")
    return connection


def guest_model(session: Session, share: ShareLink) -> ResolvedGeneration:
    """The link's own model, never the one the owner has selected."""
    connection = guest_connection(session, share.connection_id)
    return resolve_generation_of(
        session,
        SelectedModel(
            model_type=ModelType.TEXT_GEN,
            provider=connection.provider,
            name=share.model_name,
            connection_id=connection.id,
        ),
    )


def link_url(share: ShareLink) -> str | None:
    try:
        token = decrypt(share.token_ciphertext)
    except UnreadableSecretError:
        return None
    # The token rides in the fragment, which a browser never sends to a server.
    return f"{get_settings().guest_origin.rstrip('/')}/s#{token}"


def share_read(session: Session, share: ShareLink) -> ShareRead:
    available = True
    # A read-only link needs no model, so none can be missing.
    if share.kind == "ask":
        try:
            guest_model(session, share)
        except MODEL_UNAVAILABLE:
            available = False
    return ShareRead(
        workspace_id=share.workspace_id,
        id=share.id,
        name=share.name,
        kind=share.kind,
        link=link_url(share),
        enabled=share.enabled,
        expires_at=iso(share.expires_at) if share.expires_at else None,
        allow_download=share.allow_download,
        hide_sources=share.hide_sources,
        answer_mode=share.answer_mode,
        has_password=share.password_hash is not None,
        daily_limit=share.daily_limit,
        used_today=share.used_count if share.used_on == today() else 0,
        last_used_at=iso(share.last_used_at) if share.last_used_at else None,
        source_count=len(resolved_scope(session, share).ids),
        connection_id=share.connection_id,
        model_name=share.model_name,
        model_available=available,
    )


def share_detail(session: Session, share: ShareLink) -> ShareDetail:
    scope = stored_scope(session, share)
    return ShareDetail(
        **share_read(session, share).model_dump(),
        instructions=share.instructions,
        scope=ScopeWrite(**scope.model_dump(exclude={"all"})),
    )
