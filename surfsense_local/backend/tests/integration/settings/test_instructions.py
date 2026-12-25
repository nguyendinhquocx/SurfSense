"""Settings Instructions: the public route saves values and refreshes Agentic config."""

import asyncio
import json
import logging
from pathlib import Path
from threading import Event
from typing import Any

import pytest
from httpx import AsyncClient

from modules.agent import opencode_runtime
from modules.agent.opencode_config import CONFIG_FILE, AgentSetup, write_opencode_config
from modules.settings import router as settings_router
from shared.config import AgentSettings, get_storage_settings
from shared.db import create_session_factory

pytestmark = pytest.mark.integration


async def test_instructions_are_saved_and_read_back_through_the_settings_route(
    client: AsyncClient,
) -> None:
    """The saved Basic and Agentic values can be read back through the API."""
    before = await client.get("/settings/instructions")

    assert before.status_code == 200
    assert before.json() == {"basic": "", "agentic": ""}

    saved = await client.put(
        "/settings/instructions",
        json={"basic": "Answer from my notes.", "agentic": "Use concise steps."},
    )

    assert saved.status_code == 200, saved.text
    assert saved.json() == {
        "basic": "Answer from my notes.",
        "agentic": "Use concise steps.",
    }
    assert (await client.get("/settings/instructions")).json() == saved.json()


async def test_saving_instructions_rewrites_the_loaded_opencode_config_without_restart(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Saving reloads the served config without changing its process id."""
    agent_dir = get_storage_settings().agent_dir
    config = agent_dir / CONFIG_FILE
    write_opencode_config(
        config,
        AgentSetup(
            model="glm-5.3-flash",
            window=32768,
            reads_images=False,
            endpoint_url="http://127.0.0.1:8123/agent/model/v1",
            launch_key="test-launch-key",
            route="chat_completions",
        ),
    )
    agent_settings = AgentSettings(
        opencode_url="http://127.0.0.1:8124",
        opencode_password="test-opencode-password",
    )
    monkeypatch.setattr(settings_router, "get_agent_settings", lambda: agent_settings)
    monkeypatch.setattr(opencode_runtime, "get_agent_settings", lambda: agent_settings)

    async def model_window(_session: Any) -> tuple[str, int]:
        return "glm-5.3-flash", 32768

    async def reads_images(_session: Any) -> bool:
        return False

    monkeypatch.setattr(opencode_runtime, "selected_model_window", model_window)
    monkeypatch.setattr(opencode_runtime, "selected_model_reads_images", reads_images)
    monkeypatch.setattr(
        opencode_runtime, "selected_call_route", lambda _session: "chat_completions"
    )
    monkeypatch.setattr(opencode_runtime, "job_skills", lambda: ())
    monkeypatch.setattr(opencode_runtime, "note_serving", lambda _pid: None)

    class LoadedConfigClient:
        pid = 4612
        closed = False
        pid_reads = 0

        async def require_pinned_version(self) -> None:
            return None

        async def config(self, _agent_dir: Path) -> dict[str, Any]:
            return json.loads(config.read_text(encoding="utf-8"))

        async def server_pid(self) -> int:
            self.pid_reads += 1
            return self.pid

        async def close(self) -> None:
            self.closed = True

    loaded_client = LoadedConfigClient()
    monkeypatch.setattr(
        opencode_runtime, "OpencodeClient", lambda *_args: loaded_client
    )

    saved = await client.put(
        "/settings/instructions",
        json={"basic": "Basic text.", "agentic": "Keep the reply brief."},
    )

    assert saved.status_code == 200, saved.text
    loaded = json.loads(config.read_text(encoding="utf-8"))
    assert loaded["agents"]["surfsense"]["system"].endswith(
        "User instructions:\nKeep the reply brief."
    )
    assert loaded_client.pid_reads == 1
    assert loaded_client.pid == 4612
    assert loaded_client.closed is True


@pytest.mark.parametrize("field", ("basic", "agentic"))
async def test_instruction_fields_accept_10000_characters_and_reject_10001(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    field: str,
) -> None:
    """Each instruction fits at its 10,000-character boundary, but not beyond."""
    monkeypatch.setattr(
        settings_router,
        "get_agent_settings",
        lambda: AgentSettings(opencode_url=None, opencode_password=None),
    )
    valid = "x" * 10_000
    payload = {"basic": "", "agentic": ""}
    payload[field] = valid

    accepted = await client.put("/settings/instructions", json=payload)

    assert accepted.status_code == 200
    assert accepted.json()[field] == valid

    payload[field] += "x"
    rejected = await client.put("/settings/instructions", json=payload)

    assert rejected.status_code == 422
    assert (await client.get("/settings/instructions")).json() == accepted.json()


async def test_agentic_save_serializes_behind_a_turn_config_write(
    client: AsyncClient,
    engine: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A turn's old config write finishes before Save writes the new instructions."""
    old_instructions = "Turn snapshot"
    new_instructions = "Latest saved instructions"
    monkeypatch.setattr(
        settings_router,
        "get_agent_settings",
        lambda: AgentSettings(opencode_url=None, opencode_password=None),
    )
    initial = await client.put(
        "/settings/instructions",
        json={"basic": "", "agentic": old_instructions},
    )
    assert initial.status_code == 200

    agent_dir = get_storage_settings().agent_dir
    config = agent_dir / CONFIG_FILE
    write_opencode_config(
        config,
        AgentSetup(
            model="glm-5.3-flash",
            window=32768,
            reads_images=False,
            endpoint_url="http://127.0.0.1:8123/agent/model/v1",
            launch_key="initial-key",
            route="chat_completions",
            instructions="Earlier config",
        ),
    )
    agent_settings = AgentSettings(
        opencode_url="http://127.0.0.1:8124",
        opencode_password="test-opencode-password",
    )
    monkeypatch.setattr(settings_router, "get_agent_settings", lambda: agent_settings)
    monkeypatch.setattr(opencode_runtime, "get_agent_settings", lambda: agent_settings)

    async def model_window(_session: Any) -> tuple[str, int]:
        return "glm-5.3-flash", 32768

    async def reads_images(_session: Any) -> bool:
        return False

    async def no_wait(*_args: Any) -> None:
        return None

    monkeypatch.setattr(
        opencode_runtime, "fence_every_workspace", lambda _session: None
    )
    monkeypatch.setattr(opencode_runtime, "selected_model_window", model_window)
    monkeypatch.setattr(opencode_runtime, "selected_model_reads_images", reads_images)
    monkeypatch.setattr(
        opencode_runtime, "selected_call_route", lambda _session: "chat_completions"
    )
    monkeypatch.setattr(opencode_runtime, "job_skills", lambda: ())
    monkeypatch.setattr(opencode_runtime, "note_serving", lambda _pid: None)
    monkeypatch.setattr(opencode_runtime, "_until_serving", no_wait)

    class ReadyClient:
        async def close(self) -> None:
            return None

    monkeypatch.setattr(
        opencode_runtime, "OpencodeClient", lambda *_args: ReadyClient()
    )
    old_write_started = Event()
    release_old_write = Event()

    def pause_old_write(path: Path, setup: AgentSetup) -> bool:
        if setup.instructions == old_instructions:
            old_write_started.set()
            if not release_old_write.wait(timeout=5):
                raise TimeoutError("test did not release the turn config write")
        return write_opencode_config(path, setup)

    monkeypatch.setattr(opencode_runtime, "write_opencode_config", pause_old_write)
    sessions = create_session_factory(engine)

    async def run_old_turn() -> None:
        with sessions() as session:
            ready = await opencode_runtime.ready_opencode(
                session, launch_key="turn-key"
            )
            await ready.client.close()

    old_turn = asyncio.create_task(run_old_turn())
    save: asyncio.Task[Any] | None = None
    saved_while_turn_write_was_paused = False
    try:
        assert await asyncio.to_thread(old_write_started.wait, 5)
        save = asyncio.create_task(
            client.put(
                "/settings/instructions",
                json={"basic": "", "agentic": new_instructions},
            )
        )
        for _ in range(100):
            current = await client.get("/settings/instructions")
            if current.json()["agentic"] == new_instructions:
                break
            await asyncio.sleep(0.01)
        else:
            pytest.fail("Save did not persist instructions while waiting to reload")
        saved_while_turn_write_was_paused = save.done()
    finally:
        release_old_write.set()
        await asyncio.wait_for(old_turn, timeout=5)
        if save is not None:
            response = await asyncio.wait_for(save, timeout=5)

    assert not saved_while_turn_write_was_paused
    assert response.status_code == 200, response.text
    loaded = json.loads(config.read_text(encoding="utf-8"))
    assert loaded["agents"]["surfsense"]["system"].endswith(
        f"User instructions:\n{new_instructions}"
    )


async def test_failed_agentic_config_reload_keeps_saved_instructions_and_can_retry(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A failed reload leaves the committed instructions available for retry."""
    agent_dir = get_storage_settings().agent_dir
    config = agent_dir / CONFIG_FILE
    write_opencode_config(
        config,
        AgentSetup(
            model="glm-5.3-flash",
            window=32768,
            reads_images=False,
            endpoint_url="http://127.0.0.1:8123/agent/model/v1",
            launch_key="test-launch-key",
            route="chat_completions",
        ),
    )
    agent_settings = AgentSettings(
        opencode_url="http://127.0.0.1:8124",
        opencode_password="test-opencode-password",
    )
    monkeypatch.setattr(settings_router, "get_agent_settings", lambda: agent_settings)
    monkeypatch.setattr(opencode_runtime, "get_agent_settings", lambda: agent_settings)

    async def model_window(_session: Any) -> tuple[str, int]:
        return "glm-5.3-flash", 32768

    async def reads_images(_session: Any) -> bool:
        return False

    monkeypatch.setattr(opencode_runtime, "selected_model_window", model_window)
    monkeypatch.setattr(opencode_runtime, "selected_model_reads_images", reads_images)
    monkeypatch.setattr(
        opencode_runtime, "selected_call_route", lambda _session: "chat_completions"
    )
    monkeypatch.setattr(opencode_runtime, "job_skills", lambda: ())
    monkeypatch.setattr(
        opencode_runtime,
        "write_opencode_config",
        lambda *_args: (_ for _ in ()).throw(OSError("disk full")),
    )

    with caplog.at_level(logging.ERROR, logger="modules.settings.router"):
        failed_reload = await client.put(
            "/settings/instructions",
            json={"basic": "New Basic text.", "agentic": "New Agentic text."},
        )

    assert failed_reload.status_code == 503
    assert "New Agentic text" not in caplog.text
    assert "could not reload opencode" in caplog.text.lower()
    assert (await client.get("/settings/instructions")).json() == {
        "basic": "New Basic text.",
        "agentic": "New Agentic text.",
    }

    monkeypatch.setattr(
        opencode_runtime, "write_opencode_config", write_opencode_config
    )
    monkeypatch.setattr(opencode_runtime, "note_serving", lambda _pid: None)

    class RetryClient:
        async def require_pinned_version(self) -> None:
            return None

        async def config(self, _agent_dir: Path) -> dict[str, Any]:
            return json.loads(config.read_text(encoding="utf-8"))

        async def server_pid(self) -> int:
            return 4613

        async def close(self) -> None:
            return None

    monkeypatch.setattr(
        opencode_runtime, "OpencodeClient", lambda *_args: RetryClient()
    )
    retried = await client.put(
        "/settings/instructions",
        json={"basic": "New Basic text.", "agentic": "New Agentic text."},
    )

    assert retried.status_code == 200, retried.text
    assert json.loads(config.read_text(encoding="utf-8"))["agents"]["surfsense"][
        "system"
    ].endswith("User instructions:\nNew Agentic text.")
