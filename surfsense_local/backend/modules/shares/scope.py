"""What a link covers right now, and which of its turns may still be shown."""

from collections import defaultdict

from fastapi import HTTPException, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from modules.documents.models import Document
from modules.folders.models import Folder
from modules.shares.models import (
    ShareLink,
    ShareLinkItem,
    ShareTurn,
    ShareTurnSource,
)
from modules.source_scope.resolve import ResolvedScope, resolve_scope
from modules.source_scope.schemas import SourceScope


def stored_scope(session: Session, share: ShareLink) -> SourceScope:
    """The link's items as a source scope. Never `all`."""
    items = session.scalars(
        select(ShareLinkItem).where(ShareLinkItem.share_id == share.id)
    ).all()

    def ids(column: str, excluded: bool) -> list[int]:
        return sorted(
            getattr(item, column)
            for item in items
            if getattr(item, column) is not None and item.excluded == excluded
        )

    return SourceScope(
        folder_ids=ids("folder_id", False),
        excluded_folder_ids=ids("folder_id", True),
        document_ids=ids("document_id", False),
        excluded_document_ids=ids("document_id", True),
    )


def resolved_scope(session: Session, share: ShareLink) -> ResolvedScope:
    """The ready documents a visitor of this link may reach at this moment."""
    return resolve_scope(session, share.workspace_id, stored_scope(session, share))


def workspace_of(session: Session, scope: SourceScope) -> int:
    """The one workspace the chosen sources are in, after checking each may be shared."""
    if scope.all:
        raise _refused("choose folders or files; everything cannot be shared")
    if not scope.folder_ids and not scope.document_ids:
        raise _refused("choose at least one source")
    workspaces: set[int] = set()
    for folder_id in {*scope.folder_ids, *scope.excluded_folder_ids}:
        folder = session.get(Folder, folder_id)
        if folder is None:
            raise _refused("a chosen folder no longer exists")
        # A root's own folder holds everything under it, now and later.
        if folder.parent_id is None:
            raise _refused("the whole library cannot be shared")
        workspaces.add(folder.workspace_id)
    for document_id in {*scope.document_ids, *scope.excluded_document_ids}:
        document = session.get(Document, document_id)
        if document is None:
            raise _refused("a chosen file no longer exists")
        workspaces.add(document.workspace_id)
    if len(workspaces) != 1:
        raise _refused("chosen sources must be in one workspace")
    return workspaces.pop()


def store_scope(session: Session, share: ShareLink, scope: SourceScope) -> None:
    session.execute(delete(ShareLinkItem).where(ShareLinkItem.share_id == share.id))
    for column, ids, excluded in (
        ("folder_id", scope.folder_ids, False),
        ("folder_id", scope.excluded_folder_ids, True),
        ("document_id", scope.document_ids, False),
        ("document_id", scope.excluded_document_ids, True),
    ):
        for value in dict.fromkeys(ids):
            session.add(
                ShareLinkItem(share_id=share.id, excluded=excluded, **{column: value})
            )
    session.flush()


def sort_turns(
    session: Session, turns: list[ShareTurn], allowed: set[int]
) -> tuple[list[ShareTurn], set[int]]:
    """The turns that still exist, and the ids among them a visitor may see.

    A reply made from a source since deleted is erased here, passages and all.
    One whose source has only left the link is kept but not shown.
    """
    if not turns:
        return [], set()
    sources: dict[int, set[int]] = defaultdict(set)
    for turn_id, document_id in session.execute(
        select(ShareTurnSource.turn_id, ShareTurnSource.document_id).where(
            ShareTurnSource.turn_id.in_([turn.id for turn in turns])
        )
    ):
        sources[turn_id].add(document_id)

    kept: list[ShareTurn] = []
    visible: set[int] = set()
    for turn in turns:
        if len(sources[turn.id]) != turn.source_count:
            session.delete(turn)
            continue
        kept.append(turn)
        if sources[turn.id] <= allowed:
            visible.add(turn.id)
    session.flush()
    return kept, visible


def _refused(message: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, message)
