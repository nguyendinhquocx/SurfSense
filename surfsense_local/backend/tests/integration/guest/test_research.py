"""A visitor's deeper answer stays inside the link."""

import json

import pytest
from sqlalchemy import select

from modules.guest import research
from modules.guest import turns as guest_turns
from modules.shares.models import ShareTurn, ShareTurnSource
from shared.db import create_session_factory
from shared.search import Hit
from tests.share_world import World, ask, token_of

pytestmark = pytest.mark.integration


def plan(**wanted: object) -> list[str]:
    return [json.dumps(wanted)]


async def put(world: World, share: dict, **body: object):
    client = world.visitor()
    reply = await client.post(
        "/api/guest/turns",
        json={"text": "What is the salary codename ZEBRA9?", **body},
        headers=token_of(share),
    )
    return client, reply


async def test_a_basic_link_refuses_a_deeper_answer(world: World) -> None:
    share = await world.share()

    _, reply = await put(world, share, mode="agentic")

    assert reply.status_code == 422
    assert reply.json()["code"] == "mode_unavailable"
    assert world.model.asked == []
    assert (await world.owner.get("/shares")).json()[0]["used_today"] == 0


@pytest.mark.parametrize(
    ("answer_mode", "offered", "calls_unasked"),
    [
        ("basic", ["basic"], 1),
        ("agentic", ["agentic"], 2),
        ("both", ["basic", "agentic"], 1),
    ],
)
async def test_a_link_offers_its_own_modes(
    world: World, answer_mode: str, offered: list[str], calls_unasked: int
) -> None:
    share = await world.share(answer_mode=answer_mode)
    if calls_unasked == 2:
        world.model.queued = [plan(search=[], read=[], done=True)]

    info = await world.visitor().get("/api/guest/share", headers=token_of(share))
    await ask(world.visitor(), share)

    assert info.json()["modes"] == offered
    assert len(world.model.asked) == calls_unasked


async def test_looking_further_never_leaves_the_link(world: World) -> None:
    share = await world.share(answer_mode="agentic")
    # Every number it could name, and a search for what was not shared.
    world.model.queued = [
        plan(search=["salary codename ZEBRA9 INTERNAL"], read=[1, 2], done=False),
        plan(search=["salaries"], read=[99, -1], done=True),
    ]

    client, reply = await put(world, share)

    assert reply.status_code == 200
    assert '"type": "progress"' in reply.text and '"type": "completed"' in reply.text
    prompts = world.model.prompts()
    assert "twelve months" in prompts
    assert "INTERNAL" not in prompts.replace("ZEBRA9 INTERNAL", "")
    assert "salaries.txt" not in prompts
    with create_session_factory(world.engine)() as session:
        turn = session.scalars(select(ShareTurn)).one()
        recorded = set(session.scalars(select(ShareTurnSource.document_id)))
        assert recorded == {world.public_id} and turn.source_count == 1
    history = await client.get("/api/guest/turns", headers=token_of(share))
    assert history.json()[0]["ending"] is None


@pytest.mark.parametrize(
    ("nonsense", "calls"),
    [
        # No plan in it: asked once more, then answered.
        ("", 3),
        ("I cannot do that.", 3),
        ("{not json", 3),
        # A plan that asks for nothing usable ends the looking at once.
        ('{"search": "x", "read": "1"}', 2),
    ],
)
async def test_an_unreadable_plan_still_answers(
    world: World, nonsense: str, calls: int
) -> None:
    share = await world.share(answer_mode="agentic")
    world.model.queued = [[nonsense], [nonsense]][: calls - 1]

    events = await ask(world.visitor(), share)

    assert events[-1]["type"] == "completed"
    assert len(world.model.asked) == calls


async def test_the_planner_does_not_learn_hidden_file_names(world: World) -> None:
    share = await world.share(answer_mode="agentic", hide_sources=True)
    world.model.queued = [plan(search=["warranty"], read=[1], done=True)]

    await ask(world.visitor(), share)

    prompts = world.model.prompts()
    assert "handbook.txt" not in prompts and "1. Document 1" in prompts


def test_a_plan_is_bounded() -> None:
    wanted = research.parse_plan(
        'Sure: {"search": ["a", "", "b", "c", "d"], "read": [3, true, "4", 5, 6]}'
    )

    assert wanted == research.Plan(["a", "b", "c"], [3, 5], False)


def test_every_message_of_a_reply_is_heard() -> None:
    """As a model that sends commentary and then a final answer: run together."""
    wanted = research.parse_plan(
        '{"search": ["a"], "read": [1], "done": false}}'
        '{"search": ["a", "b"], "read": [2], "done": false}'
        '{"search": [], "read": [], "done": true}'
    )

    assert wanted == research.Plan(["a", "b"], [1, 2], True)


def test_what_one_answer_carries_is_bounded() -> None:
    hits = [Hit(n, 1, "x" * 5_000, None, None, 0.0) for n in range(100)]

    merged = research.merge(hits[:1], hits)

    assert len({hit.chunk_id for hit in merged}) == len(merged)
    assert sum(len(hit.content) for hit in merged) <= research.MAX_CHARS


async def test_a_source_lost_meanwhile_stays_counted(world: World) -> None:
    share = await world.share()
    await ask(world.visitor(), share)
    with create_session_factory(world.engine)() as session:
        turn = session.scalars(select(ShareTurn)).one()
        # As a cascade leaves it: one document it rests on no longer has a row.
        turn.source_count += 1
        counted = turn.source_count
        found = [Hit(999, world.secret_id, "later", None, None, 0.0)]

        assert research.record_sources(session, turn, found) is False
        assert turn.source_count == counted
        assert set(session.scalars(select(ShareTurnSource.document_id))) == {
            world.public_id
        }


async def test_research_that_cannot_be_applied_still_answers(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*args: object) -> None:
        raise RuntimeError("database")

    def more(
        session: object,
        prepared: object,
        plan_: object,
        spec: object,
        vectors: object,
        held: list,
    ) -> list:
        return [*held, held[0]]

    monkeypatch.setattr(guest_turns, "_round", more)
    monkeypatch.setattr(guest_turns, "_regrounded", broken)
    share = await world.share(answer_mode="agentic")
    world.model.queued = [plan(search=["warranty"], read=[], done=True)]

    events = await ask(world.visitor(), share)

    assert events[-1]["type"] == "completed"
    assert events[-2]["type"] == "citations"
