"""A read-only link: its sources can be read, and nothing else can be done."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from tests.share_world import SECRET, World, token_of

pytestmark = pytest.mark.integration

NOTE = "# Warranty\n\n| Product | Months |\n| --- | --- |\n| Lamp | 12 |\n"


async def read_link(world: World, **changes: Any) -> dict:
    body = {
        "name": "Manual",
        "kind": "read",
        "scope": {"folder_ids": [world.folder_id]},
        **changes,
    }
    reply = await world.owner.post("/shares", json=body)
    assert reply.status_code == 201, reply.text
    return reply.json()


def view(document_id: int) -> str:
    return f"/api/guest/documents/{document_id}/view"


async def test_a_reader_gets_the_links_documents_and_no_others(world: World) -> None:
    note = await world.upload(world.folder_id, "note.md", NOTE)
    share = await read_link(world)
    assert (share["kind"], share["model_available"]) == ("read", True)
    reader = world.visitor()

    info = (await reader.get("/api/guest/share", headers=token_of(share))).json()
    assert (info["kind"], info["modes"], info["allow_download"]) == ("read", [], False)
    titles = await reader.get("/api/guest/sources", headers=token_of(share))
    assert "note.md" in [row["title"] for row in titles.json()]

    reply = await reader.get(view(note), headers=token_of(share))
    assert reply.status_code == 200
    assert reply.text == NOTE
    assert reply.headers["content-disposition"].startswith("attachment")
    assert reply.headers["x-content-type-options"] == "nosniff"

    outside = await reader.get(view(world.secret_id), headers=token_of(share))
    assert outside.status_code == 404
    assert SECRET not in outside.text
    # Reading is allowed; keeping the file is a separate choice.
    download = await reader.get(
        f"/api/guest/documents/{note}/original", headers=token_of(share)
    )
    assert download.status_code == 404
    # A plain text file is listed but has no reader.
    unreadable = await reader.get(view(world.public_id), headers=token_of(share))
    assert unreadable.status_code == 404


async def test_a_read_link_answers_nothing(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    def spent(*_: object) -> None:
        raise AssertionError("a read-only link must cost no model work")

    monkeypatch.setattr("modules.guest.router.embed_question", spent)
    share = await read_link(world)
    reader = world.visitor()

    for body in ({"text": "warranty?"}, {"text": "warranty?", "mode": "agentic"}):
        reply = await reader.post(
            "/api/guest/turns", json=body, headers=token_of(share)
        )
        assert reply.status_code == 404
    assert world.model.asked == [] and world.owner_model.asked == []


@pytest.mark.parametrize("hide_sources", [False, True])
async def test_a_link_that_answers_never_hands_out_a_whole_file(
    world: World, hide_sources: bool
) -> None:
    note = await world.upload(world.folder_id, "note.md", NOTE)
    share = await world.share(hide_sources=hide_sources, allow_download=True)

    reply = await world.visitor().get(view(note), headers=token_of(share))

    assert reply.status_code == 404


async def test_the_links_gates_hold_for_reading(world: World) -> None:
    note = await world.upload(world.folder_id, "note.md", NOTE)
    share = await read_link(world, password="open sesame")
    reader = world.visitor()
    headers = token_of(share)

    assert (await reader.get(view(note), headers=headers)).status_code == 401
    locked = (await reader.get("/api/guest/share", headers=headers)).json()
    assert (locked["kind"], locked["name"]) == ("", "")
    unlock = await reader.post(
        "/api/guest/unlock", json={"password": "open sesame"}, headers=headers
    )
    assert unlock.status_code == 204
    assert (await reader.get(view(note), headers=headers)).status_code == 200

    url = f"/shares/{share['id']}"
    past = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    for change in ({"enabled": False}, {"enabled": True, "expires_at": past}):
        assert (await world.owner.patch(url, json=change)).status_code == 200
        assert (await reader.get(view(note), headers=headers)).status_code == 404


async def test_a_links_kind_decides_what_it_may_carry(world: World) -> None:
    scope = {"folder_ids": [world.folder_id]}
    model = {"connection_id": world.connection_id, "model_name": "guest-model"}
    for body in (
        {"name": "a", "scope": scope},
        {"name": "a", "scope": scope, "kind": "read", **model},
        {"name": "a", "scope": scope, "kind": "read", "hide_sources": True},
    ):
        assert (await world.owner.post("/shares", json=body)).status_code == 422
    share = await read_link(world)
    url = f"/shares/{share['id']}"
    for change in (model, {"hide_sources": True}, {"kind": "ask"}):
        assert (await world.owner.patch(url, json=change)).status_code == 422
