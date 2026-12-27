"""The owner's side: what can be shared, and how a link reads back."""

import pytest
from alembic.config import Config
from sqlalchemy import func, inspect, select

from alembic import command

from modules.llm.models import ProviderConnection
from modules.shares.models import ShareLink, ShareLinkItem
from shared.db import create_session_factory
from shared.migrations import _REVISIONS
from tests.share_world import World, ask

pytestmark = pytest.mark.integration


async def test_a_link_reads_back_and_can_be_copied_again(world: World) -> None:
    created = await world.share(password="open sesame", daily_limit=7)

    listed = (await world.owner.get("/shares")).json()

    assert [row["id"] for row in listed] == [created["id"]]
    assert listed[0]["link"] == created["link"]
    assert len(created["link"].split("#", 1)[1]) >= 43
    assert listed[0]["has_password"] and listed[0]["model_available"]
    assert (listed[0]["daily_limit"], listed[0]["source_count"]) == (7, 1)
    assert "password" not in str(listed[0]).replace("has_password", "")
    assert created["scope"]["folder_ids"] == [world.folder_id]
    with create_session_factory(world.engine)() as session:
        stored = session.get(ShareLink, created["id"])
        assert created["link"].split("#", 1)[1] not in stored.token_hash
        assert b"open sesame" not in stored.password_hash.encode()


async def test_only_sent_fields_change_and_null_clears(world: World) -> None:
    created = await world.share(
        password="open sesame", expires_at="2030-01-01T00:00:00Z"
    )
    url = f"/shares/{created['id']}"

    renamed = (await world.owner.patch(url, json={"name": "Other"})).json()
    assert (renamed["name"], renamed["has_password"]) == ("Other", True)
    assert renamed["expires_at"] == "2030-01-01T00:00:00Z"
    cleared = (
        await world.owner.patch(url, json={"password": None, "expires_at": None})
    ).json()
    assert (cleared["has_password"], cleared["expires_at"]) == (False, None)


@pytest.mark.parametrize(
    "scope",
    [
        {},
        {"folder_ids": []},
        {"excluded_folder_ids": [1]},
        {"folder_ids": [999999]},
        {"document_ids": [999999]},
        {"all": True},
    ],
)
async def test_a_link_needs_real_chosen_sources(world: World, scope: dict) -> None:
    reply = await world.owner.post(
        "/shares",
        json={
            "name": "x",
            "scope": scope,
            "connection_id": world.connection_id,
            "model_name": "guest-model",
        },
    )

    assert reply.status_code == 422, reply.text


async def test_the_whole_library_cannot_be_shared(world: World) -> None:
    folders = (
        await world.owner.get(f"/workspaces/{world.workspace_id}/folders")
    ).json()
    root = next(folder for folder in folders if folder["parent_id"] is None)

    reply = await world.owner.post(
        "/shares",
        json={
            "name": "x",
            "scope": {"folder_ids": [root["id"]]},
            "connection_id": world.connection_id,
            "model_name": "guest-model",
        },
    )

    assert reply.status_code == 422


async def test_sources_of_two_workspaces_cannot_share_a_link(world: World) -> None:
    other = (await world.owner.post("/workspaces", json={"name": "Other"})).json()
    folder = (
        await world.owner.post(
            f"/workspaces/{other['id']}/folders",
            json={"name": "Theirs", "parent_id": None},
        )
    ).json()

    reply = await world.owner.post(
        "/shares",
        json={
            "name": "x",
            "scope": {"folder_ids": [world.folder_id, folder["id"]]},
            "connection_id": world.connection_id,
            "model_name": "guest-model",
        },
    )

    assert reply.status_code == 422


@pytest.mark.parametrize(
    ("auth_kind", "signed_in", "accepted"),
    [
        ("chatgpt", True, True),
        ("chatgpt", False, False),
        ("claude_plan", False, True),
        ("elevenlabs", False, False),
    ],
)
async def test_a_link_answers_with_any_connection_that_writes_text(
    world: World, auth_kind: str, signed_in: bool, accepted: bool
) -> None:
    with create_session_factory(world.engine)() as session:
        connection = ProviderConnection(
            label=auth_kind,
            provider="openai_compatible",
            base_url="http://127.0.0.1:1",
            auth_kind=auth_kind,
            oauth_ciphertext=b"tokens" if signed_in else None,
        )
        session.add(connection)
        session.commit()
        connection_id = connection.id

    reply = await world.owner.post(
        "/shares",
        json={
            "name": "x",
            "scope": {"folder_ids": [world.folder_id]},
            "connection_id": connection_id,
            "model_name": "m",
        },
    )
    offered = (await world.owner.get("/shares/models")).json()

    assert reply.status_code == (201 if accepted else 422)
    assert (auth_kind in [row["connection_label"] for row in offered]) is accepted
    assert "Guest key" in [row["connection_label"] for row in offered]


async def test_revoking_takes_the_items_and_turns_with_it(world: World) -> None:
    created = await world.share()
    await ask(world.visitor(), created)
    turns = (await world.owner.get(f"/shares/{created['id']}/turns")).json()
    assert [turn["hidden"] for turn in turns["turns"]] == [False]
    assert len(turns["turns"][0]["visitor"]) == 8

    assert (await world.owner.delete(f"/shares/{created['id']}")).status_code == 204

    assert (await world.owner.get(f"/shares/{created['id']}")).status_code == 404
    with create_session_factory(world.engine)() as session:
        count = select(func.count()).select_from(ShareLinkItem)
        assert session.scalar(count) == 0


def test_the_migration_reverses(world: World) -> None:
    config = Config()
    config.set_main_option("script_location", str(_REVISIONS))
    config.attributes["engine"] = world.engine

    command.downgrade(config, "0037")
    assert not inspect(world.engine).has_table("share_links")
    command.upgrade(config, "head")
    assert inspect(world.engine).has_table("share_turn_sources")
