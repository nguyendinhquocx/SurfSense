"""Agent token proxy: the backend forwards create/list/revoke to the access
service over loopback and owns no token state of its own."""

import json

import httpx
import pytest
from httpx import AsyncClient

from modules.settings import router as settings_router
from shared.config import get_storage_settings

pytestmark = pytest.mark.integration

CREATED = {
    "token": "ssat_0123456789abcdef.super-secret-value",
    "id": "0123456789abcdef",
    "label": "ci",
    "createdAt": "2026-12-25T00:00:00.000Z",
    "expiresAt": None,
    "revoked": False,
}


async def test_create_list_and_revoke_are_proxied_to_the_access_service(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple] = []

    async def fake(method: str, path: str, *, json_body: dict | None = None) -> httpx.Response:
        calls.append((method, path, json_body))
        if method == "POST":
            return httpx.Response(201, json=CREATED)
        if method == "GET":
            return httpx.Response(200, json={"tokens": [{k: v for k, v in CREATED.items() if k != "token"}]})
        return httpx.Response(204)

    monkeypatch.setattr(settings_router, "_call_access_management", fake)

    created = await client.post(
        "/settings/agent-tokens", json={"label": "ci", "expires_in_days": 30}
    )
    assert created.status_code == 201
    assert created.json()["token"] == CREATED["token"]
    assert calls[-1] == (
        "POST",
        "/access/agent-tokens",
        {"label": "ci", "expiresInDays": 30},
    )

    listed = await client.get("/settings/agent-tokens")
    assert listed.status_code == 200
    assert listed.json()["tokens"][0]["id"] == CREATED["id"]
    assert "token" not in listed.json()["tokens"][0]

    revoked = await client.delete(f"/settings/agent-tokens/{CREATED['id']}")
    assert revoked.status_code == 204
    assert calls[-1] == ("DELETE", f"/access/agent-tokens/{CREATED['id']}", None)


async def test_token_create_validation(client: AsyncClient) -> None:
    too_long_label = await client.post(
        "/settings/agent-tokens", json={"label": "x" * 81}
    )
    assert too_long_label.status_code == 422

    bad_expiry = await client.post(
        "/settings/agent-tokens", json={"expires_in_days": 0}
    )
    assert bad_expiry.status_code == 422


async def test_revoke_rejects_malformed_ids_without_calling_the_service(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def fail(*args: object, **kwargs: object) -> httpx.Response:  # pragma: no cover
        raise AssertionError("management must not be called for a malformed id")

    monkeypatch.setattr(settings_router, "_call_access_management", fail)
    response = await client.delete("/settings/agent-tokens/not-an-id")
    assert response.status_code == 404


async def test_missing_internal_file_is_503(client: AsyncClient) -> None:
    response = await client.post("/settings/agent-tokens", json={"label": "ci"})
    assert response.status_code == 503


async def test_unreachable_access_service_is_503(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    internal = get_storage_settings().data_dir / "agent-tokens-internal.json"
    internal.write_text(
        json.dumps({"secret": "test-secret", "port": 1}), encoding="utf-8"
    )
    try:
        response = await client.get("/settings/agent-tokens")
    finally:
        internal.unlink(missing_ok=True)
    assert response.status_code == 503
