from dataclasses import dataclass

from sqlalchemy.orm import Session

from modules.settings.models import InstructionsSettings


@dataclass(frozen=True)
class Instructions:
    basic: str
    agentic: str


def read_instructions(session: Session) -> Instructions:
    row = session.get(InstructionsSettings, 1)
    return Instructions(
        basic="" if row is None else row.basic,
        agentic="" if row is None else row.agentic,
    )


def save_instructions(session: Session, basic: str, agentic: str) -> Instructions:
    row = session.get(InstructionsSettings, 1)
    if row is None:
        row = InstructionsSettings(id=1, basic=basic, agentic=agentic)
        session.add(row)
    else:
        row.basic = basic
        row.agentic = agentic
    session.flush()
    return Instructions(basic=row.basic, agentic=row.agentic)
