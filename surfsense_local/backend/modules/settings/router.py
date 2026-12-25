import json
import logging
import re
from pathlib import Path

import httpx
from fastapi import APIRouter, HTTPException, Request, status
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from api.dependencies import SessionDep, transact
from modules.agent.opencode_config import CONFIG_FILE
from modules.agent.opencode_runtime import ready_opencode
from modules.settings.service import Instructions, read_instructions, save_instructions
from shared.config import get_agent_settings, get_storage_settings

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/settings", tags=["settings"])
MAX_INSTRUCTION_LENGTH = 10_000


class InstructionsRead(BaseModel):
    basic: str
    agentic: str


class InstructionsWrite(BaseModel):
    basic: str = Field(max_length=MAX_INSTRUCTION_LENGTH)
    agentic: str = Field(max_length=MAX_INSTRUCTION_LENGTH)


def _read(value: Instructions) -> InstructionsRead:
    return InstructionsRead(basic=value.basic, agentic=value.agentic)


@router.get("/instructions", response_model=InstructionsRead)
def get_instructions(session: SessionDep) -> InstructionsRead:
    return _read(read_instructions(session))


@router.put("/instructions", response_model=InstructionsRead)
async def put_instructions(
    payload: InstructionsWrite, session: SessionDep, request: Request
) -> InstructionsRead:
    previous = await transact(session, read_instructions)
    saved = await transact(session, save_instructions, payload.basic, payload.agentic)
    reload_pending = getattr(
        request.app.state, "instructions_agentic_reload_pending", False
    )
    if saved.agentic != previous.agentic or reload_pending:
        try:
            await _reload_agentic_config(session, request)
        except HTTPException:
            request.app.state.instructions_agentic_reload_pending = True
            raise
        request.app.state.instructions_agentic_reload_pending = False
    return _read(saved)


async def _reload_agentic_config(session: SessionDep, request: Request) -> None:
    settings = get_agent_settings()
    config: Path = get_storage_settings().agent_dir / CONFIG_FILE
    # No agent has been started until its first Agentic turn writes this file.
    # That turn reads the saved settings and writes its own initial config.
    if not settings.has_opencode() or not config.is_file():
        return
    try:
        ready = await ready_opencode(
            session, launch_key=request.app.state.agent_launch_key
        )
        await ready.client.close()
    except Exception as error:
        logger.exception("Could not reload OpenCode after saving instructions")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Instructions were saved, but OpenCode could not reload them. "
                "Retry saving; the next Agentic turn will also retry."
            ),
        ) from error


# --- Agent API tokens (Phase 2) -------------------------------------------------
# The access service owns token state in its own file on the volume; this backend
# only proxies create/list/revoke over loopback, carrying the per-boot internal
# secret the access service publishes next to the store. No token hash or copy
# of the state ever lands in this database.

_TOKEN_ID = re.compile(r"^[0-9a-f]{16}$")


class AgentTokenCreate(BaseModel):
    label: str = Field(default="", max_length=80)
    expires_in_days: int | None = Field(default=None, ge=1, le=3650)


async def _call_access_management(
    method: str, path: str, *, json_body: dict | None = None
) -> httpx.Response:
    internal = Path(get_storage_settings().data_dir) / "agent-tokens-internal.json"
    try:
        config = json.loads(internal.read_text(encoding="utf-8"))
        port = int(config["port"])
        secret = str(config["secret"])
    except (OSError, ValueError, KeyError, TypeError):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Agent token service is unavailable",
        ) from None
    try:
        async with httpx.AsyncClient(
            base_url=f"http://127.0.0.1:{port}", timeout=10
        ) as client:
            return await client.request(
                method,
                path,
                json=json_body,
                headers={"X-SurfSense-Internal-Secret": secret},
            )
    except httpx.HTTPError:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Agent token service is unavailable",
        ) from None


def _forward(response: httpx.Response) -> Response:
    if response.status_code == status.HTTP_204_NO_CONTENT:
        return Response(status_code=status.HTTP_204_NO_CONTENT)
    content = response.json() if response.content else {}
    return JSONResponse(content=content, status_code=response.status_code)


@router.post("/agent-tokens", status_code=status.HTTP_201_CREATED)
async def create_agent_token(payload: AgentTokenCreate) -> JSONResponse:
    response = await _call_access_management(
        "POST",
        "/access/agent-tokens",
        json_body={
            "label": payload.label,
            "expiresInDays": payload.expires_in_days,
        },
    )
    return _forward(response)


@router.get("/agent-tokens")
async def list_agent_tokens() -> JSONResponse:
    return _forward(await _call_access_management("GET", "/access/agent-tokens"))


@router.delete("/agent-tokens/{token_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_agent_token(token_id: str) -> JSONResponse:
    if not _TOKEN_ID.match(token_id):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    response = await _call_access_management(
        "DELETE", f"/access/agent-tokens/{token_id}"
    )
    if response.status_code == status.HTTP_404_NOT_FOUND:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND)
    return _forward(response)
