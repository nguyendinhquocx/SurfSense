"""An owner with a public folder and a private file, a model that records what it
is sent, and as many anonymous visitors as a test wants."""

import json
import threading
from collections.abc import AsyncIterator, Iterator
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import Engine

from api.main import create_app
from modules.llm.model_type import ModelType
from modules.llm.models import ProviderConnection, SelectedModel
from shared.db import create_session_factory
from shared.secrets import encrypt
from worker.ingestion import run as ingest

PUBLIC = "The handbook says the warranty lasts twelve months."
SECRET = "INTERNAL salary table codename ZEBRA9."
ANSWER = ["The warranty lasts ", "twelve months [1]."]


@dataclass
class Model:
    """What an OpenAI-compatible host was asked, and how it should answer."""

    asked: list[dict] = field(default_factory=list)
    deltas: list[str] = field(default_factory=lambda: list(ANSWER))
    status: int | None = None
    # Used first, one per request, before `deltas`.
    queued: list[list[str]] = field(default_factory=list)
    # Set, the stub sends the first delta, then waits before the rest.
    stall: threading.Event | None = None

    def prompts(self) -> str:
        return json.dumps([request["messages"] for request in self.asked])


def _serve(model: Model) -> ThreadingHTTPServer:
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            self._send(200, b'{"object": "list", "data": [{"id": "guest-model"}]}')

        def do_POST(self) -> None:
            body = self.rfile.read(int(self.headers["Content-Length"]))
            model.asked.append(json.loads(body))
            if model.status is not None:
                self._send(model.status, b'{"error": {"message": "sk-leak"}}')
                return
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            deltas = model.queued.pop(0) if model.queued else model.deltas
            for index, delta in enumerate(deltas):
                if index == 1 and model.stall is not None:
                    model.stall.wait(timeout=10)
                chunk = json.dumps({"choices": [{"delta": {"content": delta}}]})
                try:
                    self.wfile.write(f"data: {chunk}\n\n".encode())
                    self.wfile.flush()
                except OSError:
                    return
            try:
                self.wfile.write(b"data: [DONE]\n\n")
            except OSError:
                return

        def _send(self, status: int, body: bytes) -> None:
            self.send_response(status)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args: object) -> None:
            """Keep the request log out of the test output."""

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


@pytest.fixture
def stub_encoder(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ingest and search without the bundled model."""

    def embed(spec: Any, texts: list[str], _purpose: Any) -> list[list[float]]:
        return [[float(len(text) % 97)] * spec.dimension for text in texts]

    monkeypatch.setattr("modules.embedding.encoder.embed", embed)
    monkeypatch.setattr("modules.embedding.encoder.missing_files", lambda *_: [])
    monkeypatch.setattr(
        "worker.ingestion.chunking._default_tokenizer", lambda: "character"
    )


@pytest.fixture
def models() -> Iterator[tuple[Model, Model, str, str]]:
    """The model guests use and the one the owner has selected, on two hosts."""
    guest, owner = Model(), Model()
    servers = [_serve(guest), _serve(owner)]
    urls = [f"http://127.0.0.1:{server.server_port}" for server in servers]
    yield guest, owner, urls[0], urls[1]
    for model in (guest, owner):
        if model.stall is not None:
            model.stall.set()
    for server in servers:
        server.shutdown()
        server.server_close()


class GuestListener:
    """What Caddy's guest site does to a request: drop `/api`, mark it."""

    def __init__(self, app: FastAPI) -> None:
        self.app = app

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] == "http" and scope["path"].startswith("/api/"):
            scope = {
                **scope,
                "path": scope["path"][4:],
                "raw_path": scope["raw_path"][4:],
                "headers": [*scope["headers"], (b"x-notebook-guest", b"1")],
            }
        await self.app(scope, receive, send)


@dataclass
class World:
    app: FastAPI
    engine: Engine
    owner: AsyncClient
    model: Model
    owner_model: Model
    workspace_id: int
    folder_id: int
    public_id: int
    secret_id: int
    connection_id: int
    clients: list[AsyncClient] = field(default_factory=list)

    def visitor(self) -> AsyncClient:
        """A new browser: its own cookies."""
        client = AsyncClient(
            transport=ASGITransport(app=GuestListener(self.app)),
            base_url="https://guest",
        )
        self.clients.append(client)
        return client

    async def folder(self, name: str, parent_id: int | None = None) -> int:
        reply = await self.owner.post(
            f"/workspaces/{self.workspace_id}/folders",
            json={"name": name, "parent_id": parent_id},
        )
        assert reply.status_code == 201, reply.text
        return reply.json()["id"]

    async def upload(self, folder_id: int, name: str, content: str) -> int:
        reply = await self.owner.post(
            f"/workspaces/{self.workspace_id}/documents/upload",
            data={"folder_id": str(folder_id), "relative_paths": json.dumps([name])},
            files=[("files", (name, content.encode(), "text/plain"))],
        )
        assert reply.status_code == 201, reply.text
        document_id = reply.json()["created"][0]["id"]
        ingest(document_id)
        return document_id

    async def share(self, **changes: Any) -> dict:
        body = {
            "name": "Handbook",
            "scope": {"folder_ids": [self.folder_id]},
            "connection_id": self.connection_id,
            "model_name": "guest-model",
            **changes,
        }
        reply = await self.owner.post("/shares", json=body)
        assert reply.status_code == 201, reply.text
        return reply.json()


def token_of(share: dict) -> dict[str, str]:
    return {"X-Share-Token": share["link"].split("#", 1)[1]}


def frames(body: str) -> list[dict]:
    return [
        json.loads(line[6:])
        for line in body.splitlines()
        if line.startswith("data: ") and line != "data: [DONE]"
    ]


async def ask(
    client: AsyncClient, share: dict, text: str = "How long is the warranty?"
) -> list[dict]:
    reply = await client.post(
        "/api/guest/turns", json={"text": text}, headers=token_of(share)
    )
    assert reply.status_code == 200, reply.text
    return frames(reply.text)


@pytest.fixture
async def world(
    engine: Engine,
    stub_encoder: None,
    models: tuple[Model, Model, str, str],
) -> AsyncIterator[World]:
    guest_model, owner_model, guest_url, owner_url = models
    sessions = create_session_factory(engine)
    with sessions() as session:
        connection = ProviderConnection(
            label="Guest key",
            provider="openai_compatible",
            base_url=guest_url,
            api_key_ciphertext=encrypt("guest-key"),
        )
        mine = ProviderConnection(
            label="Owner", provider="openai_compatible", base_url=owner_url
        )
        session.add_all([connection, mine])
        session.flush()
        session.add(
            SelectedModel(
                model_type=ModelType.TEXT_GEN,
                provider="openai_compatible",
                name="owner-model",
                connection_id=mine.id,
            )
        )
        session.commit()
        connection_id = connection.id

    app = create_app()
    app.state.session_factory = sessions
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="https://owner"
    ) as owner:
        workspace = await owner.post("/workspaces", json={"name": "Notes"})
        assert workspace.status_code == 201, workspace.text
        built = World(
            app=app,
            engine=engine,
            owner=owner,
            model=guest_model,
            owner_model=owner_model,
            workspace_id=workspace.json()["id"],
            folder_id=0,
            public_id=0,
            secret_id=0,
            connection_id=connection_id,
        )
        built.folder_id = await built.folder("Public")
        private = await built.folder("Private")
        built.public_id = await built.upload(built.folder_id, "handbook.txt", PUBLIC)
        built.secret_id = await built.upload(private, "salaries.txt", SECRET)
        yield built
        for client in built.clients:
            await client.aclose()
