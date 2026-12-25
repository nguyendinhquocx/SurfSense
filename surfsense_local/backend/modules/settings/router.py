import logging
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, status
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
