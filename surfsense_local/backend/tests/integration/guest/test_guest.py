"""What a person holding a share link can and cannot get."""

import asyncio
import contextlib
import dataclasses
import json
import logging
import threading
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
import uvicorn
from httpx import AsyncClient
from sqlalchemy import func, select

from modules.guest import router as guest_router
from modules.guest import turns as guest_turns
from modules.guest.turns import cited_only
from modules.llm.models import ProviderConnection
from modules.settings.models import InstructionsSettings
from modules.shares.models import ShareLink, ShareTurn
from shared.db import create_session_factory
from tests.share_world import (
    PUBLIC,
    SECRET,
    GuestListener,
    World,
    ask,
    frames,
    token_of,
)

pytestmark = pytest.mark.integration


def _count_turns(world: World) -> int:
    with create_session_factory(world.engine)() as session:
        return session.scalar(select(func.count()).select_from(ShareTurn))


async def test_a_visitor_asks_and_reads_only_the_links_sources(world: World) -> None:
    share = await world.share()
    visitor = world.visitor()

    info = await visitor.get("/api/guest/share", headers=token_of(share))
    assert info.json() == {
        "name": "Handbook",
        "kind": "ask",
        "password_required": False,
        "unlocked": True,
        "allow_download": False,
        "hide_sources": False,
        "modes": ["basic"],
    }
    sources = await visitor.get("/api/guest/sources", headers=token_of(share))
    assert [row["title"] for row in sources.json()] == ["handbook.txt"]

    events = await ask(visitor, share, "What is the salary codename ZEBRA9?")

    kinds = [event["type"] for event in events]
    assert kinds[0] == "accepted"
    # Only what the answer cites is named; candidates stay on the server.
    assert "citation-catalog" not in kinds
    assert kinds[-2:] == ["citations", "completed"]
    assert {item["document_id"] for item in events[-2]["items"]} == {world.public_id}
    assert "twelve months" in world.model.prompts()
    assert "INTERNAL" not in world.model.prompts()
    assert world.owner_model.asked == []

    history = (await visitor.get("/api/guest/turns", headers=token_of(share))).json()
    assert len(history) == 1 and history[0]["ending"] is None
    assert "passage" not in history[0]["citations"][0]
    chunk_id = history[0]["citations"][0]["chunk_id"]
    passage = await visitor.get(
        f"/api/guest/turns/{history[0]['id']}/citations/{chunk_id}",
        headers=token_of(share),
    )
    assert passage.status_code == 200
    assert passage.json()["chunks"][0]["content"].startswith("The handbook")


@pytest.mark.parametrize(
    "extra",
    [{"document_ids": [2]}, {"source_scope": {"all": True}}, {"workspace_id": 1}],
)
async def test_a_visitor_cannot_widen_the_sources(world: World, extra: dict) -> None:
    share = await world.share()

    reply = await world.visitor().post(
        "/api/guest/turns", json={"text": "salary", **extra}, headers=token_of(share)
    )

    assert reply.status_code == 422
    assert reply.json() == {"code": "invalid"}
    assert world.model.asked == []


async def test_nothing_outside_the_link_is_readable(world: World) -> None:
    share = await world.share(allow_download=True)
    visitor = world.visitor()
    events = await ask(visitor, share)
    turn_id = events[0]["turn_id"]

    own = await visitor.get(
        f"/api/guest/documents/{world.public_id}/original", headers=token_of(share)
    )
    assert own.status_code == 200 and own.text == PUBLIC
    assert own.headers["content-disposition"].startswith("attachment")
    for path in (
        f"/api/guest/documents/{world.secret_id}/original",
        "/api/guest/documents/999999/original",
        f"/api/guest/turns/{turn_id}/citations/999999",
    ):
        reply = await visitor.get(path, headers=token_of(share))
        assert (reply.status_code, reply.json()) == (404, {"code": "not_found"}), path


async def test_a_hidden_source_link_answers_without_naming_anything(
    world: World,
) -> None:
    share = await world.share(allow_download=True, hide_sources=True)
    visitor = world.visitor()
    headers = token_of(share)

    info = (await visitor.get("/api/guest/share", headers=headers)).json()
    sources = await visitor.get("/api/guest/sources", headers=headers)
    original = await visitor.get(
        f"/api/guest/documents/{world.public_id}/original", headers=headers
    )
    events = await ask(visitor, share)

    assert info["hide_sources"] is True and info["allow_download"] is False
    assert sources.json() == []
    assert original.status_code == 404
    assert [(item["title"], item["document_id"]) for item in events[-2]["items"]] == [
        ("", 0)
    ]
    prompts = world.model.prompts()
    assert "handbook.txt" not in prompts
    assert "Document 1" in prompts and "must not see them" in prompts
    await _reads_no_name(visitor, share)


async def test_hiding_sources_later_withholds_the_replies_that_saw_the_names(
    world: World,
) -> None:
    share = await world.share()
    visitor = world.visitor()
    events = await ask(visitor, share, "first question")
    chunk_id = events[-2]["items"][0]["chunk_id"]

    changed = await world.owner.patch(
        f"/shares/{share['id']}", json={"hide_sources": True}
    )
    headers = token_of(share)
    history = await visitor.get("/api/guest/turns", headers=headers)
    passage = await visitor.get(
        f"/api/guest/turns/{events[0]['turn_id']}/citations/{chunk_id}",
        headers=headers,
    )
    world.model.asked.clear()
    await ask(visitor, share, "second question")

    assert changed.json()["hide_sources"] is True
    assert history.json() == []
    assert passage.status_code == 404
    assert "first question" not in world.model.prompts()
    # The owner keeps every conversation.
    owned = (await world.owner.get(f"/shares/{share['id']}/turns")).json()["turns"]
    assert len(owned) == 2


async def _reads_no_name(visitor: AsyncClient, share: dict) -> None:
    headers = token_of(share)
    turn = (await visitor.get("/api/guest/turns", headers=headers)).json()[0]
    cited = turn["citations"][0]
    assert cited["title"] == "" and cited["document_id"] == 0
    passage = (
        await visitor.get(
            f"/api/guest/turns/{turn['id']}/citations/{cited['chunk_id']}",
            headers=headers,
        )
    ).json()
    assert passage["title"] == "" and passage["id"] == 0
    assert [row["id"] for row in passage["chunks"]] == [cited["chunk_id"]]
    assert (passage["total_chunks"], passage["chunk_start_index"]) == (1, 0)
    assert "handbook.txt" not in json.dumps([turn, passage])


def test_a_hidden_source_passage_drops_its_neighbours() -> None:
    passage = {
        "id": 7,
        "title": "plan.pdf",
        "chunks": [{"id": 1}, {"id": 2}, {"id": 3}],
        "total_chunks": 150,
        "chunk_start_index": 40,
    }

    assert cited_only(passage, 2) == {
        "id": 0,
        "title": "",
        "chunks": [{"id": 2}],
        "total_chunks": 1,
        "chunk_start_index": 0,
    }


async def test_download_is_off_unless_the_link_allows_it(world: World) -> None:
    share = await world.share()

    reply = await world.visitor().get(
        f"/api/guest/documents/{world.public_id}/original", headers=token_of(share)
    )

    assert reply.status_code == 404


async def test_every_dead_link_answers_the_same(world: World) -> None:
    revoked = await world.share()
    paused = await world.share()
    expired = await world.share(
        expires_at=(datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    )
    await world.owner.delete(f"/shares/{revoked['id']}")
    await world.owner.patch(f"/shares/{paused['id']}", json={"enabled": False})
    unknown = {"link": "/s#" + "x" * 43}
    visitor = world.visitor()

    answers = []
    for share in (revoked, paused, expired, unknown):
        for request in (
            visitor.get("/api/guest/share", headers=token_of(share)),
            visitor.get("/api/guest/sources", headers=token_of(share)),
            visitor.post(
                "/api/guest/turns", json={"text": "hi"}, headers=token_of(share)
            ),
        ):
            reply = await request
            answers.append((reply.status_code, reply.text))
    reply = await visitor.get("/api/guest/share")
    answers.append((reply.status_code, reply.text))

    assert set(answers) == {(404, '{"code": "link_unavailable"}')}
    assert world.model.asked == []


async def test_a_password_link_opens_only_after_unlocking(world: World) -> None:
    share = await world.share(password="open sesame")
    other = await world.share(password="open sesame")
    visitor = world.visitor()

    locked = await visitor.get("/api/guest/share", headers=token_of(share))
    assert locked.json() == {
        "name": "",
        "kind": "",
        "password_required": True,
        "unlocked": False,
        "allow_download": False,
        "hide_sources": False,
        "modes": [],
    }
    for request in (
        visitor.get("/api/guest/sources", headers=token_of(share)),
        visitor.get("/api/guest/turns", headers=token_of(share)),
        visitor.post("/api/guest/turns", json={"text": "hi"}, headers=token_of(share)),
    ):
        reply = await request
        assert (reply.status_code, reply.json()) == (401, {"code": "password_required"})

    wrong = await visitor.post(
        "/api/guest/unlock", json={"password": "nope"}, headers=token_of(share)
    )
    assert (wrong.status_code, wrong.json()) == (401, {"code": "wrong_password"})
    opened = await visitor.post(
        "/api/guest/unlock", json={"password": "open sesame"}, headers=token_of(share)
    )
    assert opened.status_code == 204
    cookie = opened.headers["set-cookie"].lower()
    for flag in ("httponly", "secure", "samesite=strict", "path=/api/guest"):
        assert flag in cookie

    assert (
        await visitor.get("/api/guest/sources", headers=token_of(share))
    ).status_code == 200
    # One link's cookie opens no other, not even renamed to look like its own.
    value = opened.headers["set-cookie"].split(";")[0].split("=", 1)[1]
    forged = world.visitor()
    forged.cookies.set(f"nb_u_{other['id']}", value, domain="guest", path="/api/guest")
    assert (
        await forged.get("/api/guest/sources", headers=token_of(other))
    ).status_code == 401

    await world.owner.patch(f"/shares/{share['id']}", json={"password": "changed"})
    assert (
        await visitor.get("/api/guest/sources", headers=token_of(share))
    ).status_code == 401


async def test_wrong_passwords_are_limited_per_visitor_address(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SURFSENSE_CLIENT_IP_HEADER", "cf-connecting-ip")
    share = await world.share(password="open sesame")
    visitor = world.visitor()

    async def unlock(address: str | None, password: str) -> int:
        headers = token_of(share)
        if address is not None:
            headers = {**headers, "CF-Connecting-IP": address}
        reply = await visitor.post(
            "/api/guest/unlock", json={"password": password}, headers=headers
        )
        return reply.status_code

    for _ in range(5):
        assert await unlock("2001:db8:1:2::1", "nope") == 401
    # The same subscriber under another address of its /64.
    assert await unlock("2001:db8:1:2:ffff::9", "open sesame") == 429
    assert await unlock("203.0.113.7", "open sesame") == 204
    # No address, or junk, shares one bucket rather than earning fresh guesses.
    for address in (None, "junk", "1.2.3.4, 5.6.7.8", None, "junk"):
        assert await unlock(address, "nope") == 401
    assert await unlock(None, "open sesame") == 429


async def test_visitors_cannot_read_each_other(world: World) -> None:
    share = await world.share()
    first, second = world.visitor(), world.visitor()
    events = await ask(first, share)
    mine = (await first.get("/api/guest/turns", headers=token_of(share))).json()
    assert [turn["id"] for turn in mine] == [events[0]["turn_id"]]

    theirs = await second.get("/api/guest/turns", headers=token_of(share))
    assert theirs.json() == []
    chunk_id = mine[0]["citations"][0]["chunk_id"]
    reply = await second.get(
        f"/api/guest/turns/{mine[0]['id']}/citations/{chunk_id}",
        headers=token_of(share),
    )
    assert reply.status_code == 404


@pytest.mark.parametrize(
    "path",
    [
        "/api/shares",
        "/api/settings/instructions",
        "/api/workspaces",
        "/api/docs",
        "/api/openapi.json",
    ],
)
async def test_the_guest_listener_reaches_no_owner_route(
    world: World, path: str
) -> None:
    reply = await world.visitor().get(path, headers={"X-Notebook-Guest": "1"})

    assert (reply.status_code, reply.json()) == (404, {"code": "not_found"})


async def test_a_removed_source_takes_its_answers_with_it(world: World) -> None:
    share = await world.share()
    visitor = world.visitor()
    events = await ask(visitor, share)
    headers = token_of(share)
    chunk_id = events[-2]["items"][0]["chunk_id"]

    elsewhere = await world.folder("Elsewhere")
    await world.upload(elsewhere, "other.txt", "Opening hours are nine to five.")
    changed = await world.owner.patch(
        f"/shares/{share['id']}", json={"scope": {"folder_ids": [elsewhere]}}
    )
    assert changed.status_code == 200, changed.text

    assert (await visitor.get("/api/guest/turns", headers=headers)).json() == []
    reply = await visitor.get(
        f"/api/guest/turns/{events[0]['turn_id']}/citations/{chunk_id}", headers=headers
    )
    assert reply.status_code == 404
    world.model.asked.clear()
    reply = await visitor.post(
        "/api/guest/turns", json={"text": "and now?"}, headers=headers
    )
    assert reply.status_code == 200
    assert "twelve months" not in world.model.prompts()
    assert "warranty" not in world.model.prompts()
    # Only out of the link: the owner still has it, marked as hidden.
    owner = (await world.owner.get(f"/shares/{share['id']}/turns")).json()
    assert [turn["hidden"] for turn in owner["turns"]] == [False, True]


async def test_a_deleted_source_erases_the_turns_made_from_it(world: World) -> None:
    share = await world.share()
    visitor = world.visitor()
    await ask(visitor, share)
    headers = token_of(share)
    assert _count_turns(world) == 1

    deleted = await world.owner.delete(
        f"/workspaces/{world.workspace_id}/documents/{world.public_id}"
    )
    assert deleted.status_code == 204

    assert (await visitor.get("/api/guest/turns", headers=headers)).json() == []
    assert _count_turns(world) == 0


async def test_a_reused_id_is_not_shared(world: World) -> None:
    extra = await world.upload(world.folder_id, "temp.txt", "A temporary note.")
    share = await world.share(scope={"document_ids": [extra]})
    await world.owner.delete(f"/workspaces/{world.workspace_id}/documents/{extra}")
    private = await world.folder("Vault")

    newcomer = await world.upload(private, "vault.txt", "INTERNAL vault combination.")

    assert newcomer == extra, "SQLite reuses the highest id, which this test needs"
    visitor = world.visitor()
    assert (
        await visitor.get("/api/guest/sources", headers=token_of(share))
    ).json() == []
    await ask(visitor, share, "vault combination")
    assert "INTERNAL" not in world.model.prompts()


async def test_a_shared_folder_is_live_and_its_exclusions_hold(world: World) -> None:
    hidden = await world.folder("Drafts", world.folder_id)
    share = await world.share(
        scope={"folder_ids": [world.folder_id], "excluded_folder_ids": [hidden]}
    )
    await world.upload(hidden, "draft.txt", "INTERNAL draft.")
    await world.upload(world.folder_id, "faq.txt", "Returns take a week.")

    sources = await world.visitor().get("/api/guest/sources", headers=token_of(share))

    assert [row["title"] for row in sources.json()] == ["faq.txt", "handbook.txt"]


async def test_questions_run_out_for_the_day(world: World) -> None:
    share = await world.share(daily_limit=2)
    visitor = world.visitor()
    await ask(visitor, share)
    await ask(visitor, share)

    reply = await visitor.post(
        "/api/guest/turns", json={"text": "again"}, headers=token_of(share)
    )

    assert (reply.status_code, reply.json()) == (429, {"code": "quota_exhausted"})
    assert len(world.model.asked) == 2


async def test_a_model_that_fails_costs_nothing_and_says_nothing(world: World) -> None:
    share = await world.share(daily_limit=1)
    world.model.status = 401
    visitor = world.visitor()

    events = await ask(visitor, share)

    assert events[-1] == {"type": "error", "code": "model_unavailable"}
    assert "sk-leak" not in json.dumps(events)
    assert world.owner_model.asked == []
    read = (await world.owner.get(f"/shares/{share['id']}")).json()
    assert read["used_today"] == 0
    world.model.status = None
    assert (await ask(visitor, share))[-1]["type"] == "completed"


async def test_a_lost_connection_never_falls_back_to_the_owners_model(
    world: World,
) -> None:
    share = await world.share()
    with create_session_factory(world.engine)() as session:
        session.delete(session.get(ProviderConnection, world.connection_id))
        session.commit()

    reply = await world.visitor().post(
        "/api/guest/turns", json={"text": "hi"}, headers=token_of(share)
    )

    assert (reply.status_code, reply.json()) == (503, {"code": "model_unavailable"})
    assert world.owner_model.asked == [] and world.model.asked == []
    assert (await world.owner.get(f"/shares/{share['id']}")).json()[
        "model_available"
    ] is False


async def test_the_owners_instructions_stay_with_the_owner(world: World) -> None:
    with create_session_factory(world.engine)() as session:
        session.get(InstructionsSettings, 1).basic = "OWNER-PRIVATE-NOTE"
        session.commit()
    share = await world.share(instructions="Answer in one line.")

    await ask(world.visitor(), share)

    assert "Answer in one line." in world.model.prompts()
    assert "OWNER-PRIVATE-NOTE" not in world.model.prompts()


async def test_logs_hold_no_token_password_or_question(
    world: World, caplog: pytest.LogCaptureFixture
) -> None:
    share = await world.share(password="hunter2-secret")
    world.model.status = 500
    visitor = world.visitor()
    with caplog.at_level(logging.DEBUG, logger="modules"):
        await visitor.post(
            "/api/guest/unlock",
            json={"password": "hunter2-secret"},
            headers=token_of(share),
        )
        await visitor.post(
            "/api/guest/turns",
            json={"text": "PRIVATE-QUESTION"},
            headers=token_of(share),
        )

    logged = caplog.text
    for secret in (share["link"].split("#")[1], "hunter2-secret", "PRIVATE-QUESTION"):
        assert secret not in logged
    assert SECRET not in logged


async def _turn_in_progress(
    world: World,
    share: dict,
    during: "asyncio.Future | None" = None,
    release: bool = True,
) -> str:
    """Ask over a real socket, run `during` once the first words arrive."""
    app = world.app
    server = uvicorn.Server(
        uvicorn.Config(
            app, host="127.0.0.1", port=0, lifespan="off", log_level="warning"
        )
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        await asyncio.sleep(0.01)
    base = f"http://127.0.0.1:{server.servers[0].sockets[0].getsockname()[1]}"
    received = ""
    try:
        async with (
            AsyncClient(base_url=base, timeout=20) as client,
            client.stream(
                "POST", "/guest/turns", json={"text": "hi"}, headers=token_of(share)
            ) as reply,
        ):
            acted = False
            async for line in reply.aiter_lines():
                received += line + "\n"
                if not acted and '"delta"' in line:
                    acted = True
                    await during()
                    if release:
                        world.model.stall.set()
    finally:
        server.should_exit = True
        with contextlib.suppress(RuntimeError):
            thread.join(timeout=5)
    return received


@pytest.mark.parametrize("change", ["revoke", "disable", "narrow"])
async def test_a_change_stops_the_reply_being_written(
    world: World, change: str
) -> None:
    share = await world.share()
    world.model.stall = threading.Event()
    other = await world.folder("Elsewhere")

    async def owner_acts() -> None:
        if change == "revoke":
            reply = await world.owner.delete(f"/shares/{share['id']}")
        else:
            body = (
                {"enabled": False}
                if change == "disable"
                else {"scope": {"folder_ids": [other]}}
            )
            reply = await world.owner.patch(f"/shares/{share['id']}", json=body)
        assert reply.status_code in (200, 204)

    received = await _turn_in_progress(world, share, owner_acts)

    events = frames(received)
    assert [e["text"] for e in events if e["type"] == "delta"] == [
        "The warranty lasts "
    ]
    assert events[-1] == {"type": "error", "code": "link_unavailable"}


async def test_a_revoke_between_the_checks_and_the_first_word_is_honoured(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    share = await world.share()
    acquire = guest_turns.Reply.acquire_model

    async def revoke_then_acquire(reply: guest_turns.Reply) -> None:
        await world.owner.delete(f"/shares/{share['id']}")
        await acquire(reply)

    monkeypatch.setattr(guest_turns.Reply, "acquire_model", revoke_then_acquire)

    events = await ask(world.visitor(), share)

    assert events == [{"type": "error", "code": "link_unavailable"}]
    assert world.model.asked == []


async def test_a_revoke_after_the_place_is_taken_is_seen_by_the_read(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    share = await world.share()
    runs = world.app.state.guest_runs
    start = runs.start

    def revoke(share_id: int) -> None:
        with create_session_factory(world.engine)() as session:
            session.delete(session.get(ShareLink, share_id))
            session.commit()
        runs.stop(share_id)

    def start_then_revoke(share_id: int, visitor: str):
        run = start(share_id, visitor)
        # Off the event loop, as the owner's own request would be.
        owner = threading.Thread(target=revoke, args=(share_id,))
        owner.start()
        owner.join()
        return run

    monkeypatch.setattr(runs, "start", start_then_revoke)

    reply = await world.visitor().post(
        "/api/guest/turns", json={"text": "hi"}, headers=token_of(share)
    )

    assert (reply.status_code, reply.json()) == (404, {"code": "link_unavailable"})
    assert world.model.asked == []
    assert not runs._runs


async def test_the_host_answers_two_visitors_at_a_time(world: World) -> None:
    share = await world.share()
    runs = world.app.state.guest_runs
    held = [runs.start(share["id"], "one"), runs.start(share["id"], "two")]

    reply = await world.visitor().post(
        "/api/guest/turns", json={"text": "hi"}, headers=token_of(share)
    )

    assert (reply.status_code, reply.json()) == (429, {"code": "busy"})
    for run in held:
        runs.finish(run)
    assert (await ask(world.visitor(), share))[-1]["type"] == "completed"
    assert not runs._runs


async def test_a_spent_link_costs_no_model_work(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    share = await world.share(daily_limit=1)
    visitor = world.visitor()
    await ask(visitor, share)
    embedded: list[str] = []
    monkeypatch.setattr(
        "modules.embedding.encoder.embed",
        lambda _spec, texts, _p: embedded.extend(texts),
    )

    reply = await visitor.post(
        "/api/guest/turns", json={"text": "again"}, headers=token_of(share)
    )

    assert (reply.status_code, reply.json()) == (429, {"code": "quota_exhausted"})
    assert embedded == []


async def test_a_passage_the_answer_did_not_cite_is_not_readable(world: World) -> None:
    share = await world.share()
    visitor = world.visitor()
    world.model.deltas = ["I cannot tell from these sources."]
    events = await ask(visitor, share)
    turn_id = events[0]["turn_id"]
    with create_session_factory(world.engine)() as session:
        candidates = [
            row["chunk_id"] for row in session.get(ShareTurn, turn_id).citations
        ]
    assert candidates

    reply = await visitor.get(
        f"/api/guest/turns/{turn_id}/citations/{candidates[0]}",
        headers=token_of(share),
    )

    assert (reply.status_code, reply.json()) == (404, {"code": "not_found"})


async def test_a_revoke_ends_a_reply_whose_model_has_gone_silent(world: World) -> None:
    share = await world.share()
    world.model.stall = threading.Event()
    loop = asyncio.get_running_loop()
    revoked_at = 0.0

    async def revoke() -> None:
        nonlocal revoked_at
        await world.owner.delete(f"/shares/{share['id']}")
        revoked_at = loop.time()

    received = await _turn_in_progress(world, share, revoke, release=False)

    # The stub holds its next words for ten seconds; the revoke does not wait.
    assert loop.time() - revoked_at < 5
    assert frames(received)[-1] == {"type": "error", "code": "link_unavailable"}
    assert not world.app.state.guest_runs._runs


async def test_a_revoke_while_the_reply_is_saved_holds_back_the_answer(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    share = await world.share()
    settle = guest_turns.Reply.settle

    async def settle_then_revoke(reply: guest_turns.Reply) -> None:
        first = not reply.saved
        await settle(reply)
        if first:
            await world.owner.delete(f"/shares/{share['id']}")

    monkeypatch.setattr(guest_turns.Reply, "settle", settle_then_revoke)

    events = await ask(world.visitor(), share)

    kinds = [event["type"] for event in events]
    assert "completed" not in kinds and "citations" not in kinds
    assert events[-1] == {"type": "error", "code": "link_unavailable"}


async def test_a_visitor_reads_back_only_the_newest_turns(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("modules.guest.router.SHOWN_TURNS", 2)
    share = await world.share()
    visitor = world.visitor()
    for question in ("first", "second", "third"):
        await ask(visitor, share, question)

    history = (await visitor.get("/api/guest/turns", headers=token_of(share))).json()

    assert [turn["question"] for turn in history] == ["second", "third"]


async def test_a_question_past_the_limit_is_refused_before_the_search(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    share = await world.share(daily_limit=1)
    visitor = world.visitor()
    await ask(visitor, share)
    searched: list[str] = []
    # As two questions racing for the last one both see it.
    monkeypatch.setattr(guest_router, "has_questions_left", lambda _share: True)
    monkeypatch.setattr(
        guest_turns, "retrieve", lambda *args, **_: searched.append(args[2]) or []
    )

    reply = await visitor.post(
        "/api/guest/turns", json={"text": "again"}, headers=token_of(share)
    )

    assert (reply.status_code, reply.json()) == (429, {"code": "quota_exhausted"})
    assert searched == []


async def test_a_visitor_gone_mid_reply_closes_the_model_stream(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    share = await world.share()
    closed: list[bool] = []

    class Talkative:
        async def chat_deltas(self, *args: object, **kwargs: object):
            try:
                while True:
                    yield SimpleNamespace(
                        text="word ", reasoning=None, progress=None, plan_usage=None
                    )
            finally:
                closed.append(True)

    prepare = guest_router.prepare
    monkeypatch.setattr(
        guest_router,
        "prepare",
        lambda *args: dataclasses.replace(prepare(*args), generator=Talkative()),
    )
    body = json.dumps({"text": "hi"}).encode()
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "https",
        "path": "/api/guest/turns",
        "raw_path": b"/api/guest/turns",
        "query_string": b"",
        "root_path": "",
        "headers": [(b"x-share-token", token_of(share)["X-Share-Token"].encode())],
        "client": ("127.0.0.1", 1),
        "server": ("guest", 443),
    }

    async def receive() -> dict:
        return {"type": "http.request", "body": body, "more_body": False}

    async def send(message: dict) -> None:
        # The connection drops while the first words are being written.
        if b'"delta"' in message.get("body", b""):
            raise OSError

    with contextlib.suppress(Exception):
        await GuestListener(world.app)(scope, receive, send)

    assert closed == [True]
    assert not world.app.state.guest_runs._runs


async def test_each_conversation_remembers_only_itself(world: World) -> None:
    share = await world.share()
    visitor = world.visitor()
    first = await ask(visitor, share, "APPLE question")
    conversation = first[0]["conversation"]

    await ask(visitor, share, "BANANA question")
    fresh = world.model.prompts()
    world.model.asked.clear()
    reply = await visitor.post(
        "/api/guest/turns",
        json={"text": "CHERRY question", "conversation": conversation},
        headers=token_of(share),
    )

    assert reply.status_code == 200
    # A new conversation starts clean; an old one carries on with its own.
    assert "APPLE" not in fresh.split("BANANA")[-1]
    assert "APPLE" in world.model.prompts()
    assert "BANANA" not in world.model.prompts()
    history = (await visitor.get("/api/guest/turns", headers=token_of(share))).json()
    assert [turn["conversation"] == conversation for turn in history] == [
        True,
        False,
        True,
    ]


async def test_the_owner_tells_guests_and_conversations_apart(world: World) -> None:
    share = await world.share()
    first, second = world.visitor(), world.visitor()
    one = (await ask(first, share, "one"))[0]["conversation"]
    two = (await ask(second, share, "two"))[0]["conversation"]
    await first.post(
        "/api/guest/turns",
        json={"text": "three", "conversation": one},
        headers=token_of(share),
    )

    turns = (await world.owner.get(f"/shares/{share['id']}/turns")).json()["turns"]

    assert [
        (turn["question"], turn["visitor_number"], turn["conversation"])
        for turn in turns
    ] == [("three", 1, one), ("two", 2, two), ("one", 1, one)]


@pytest.mark.parametrize("conversation", ["short", "a" * 33, "with space here"])
async def test_a_malformed_conversation_is_refused(
    world: World, conversation: str
) -> None:
    share = await world.share()

    reply = await world.visitor().post(
        "/api/guest/turns",
        json={"text": "hi", "conversation": conversation},
        headers=token_of(share),
    )

    assert (reply.status_code, reply.json()) == (422, {"code": "invalid"})


async def test_erasing_a_guest_renames_nobody(world: World) -> None:
    share = await world.share()
    first, second = world.visitor(), world.visitor()
    await ask(first, share, "one")
    await ask(second, share, "two")
    with create_session_factory(world.engine)() as session:
        # The first and the latest guest both lose every turn.
        for turn in session.scalars(select(ShareTurn)):
            session.delete(turn)
        session.commit()

    await ask(world.visitor(), share, "three")

    turns = (await world.owner.get(f"/shares/{share['id']}/turns")).json()["turns"]
    assert [(turn["question"], turn["visitor_number"]) for turn in turns] == [
        ("three", 3)
    ]
