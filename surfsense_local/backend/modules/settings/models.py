from sqlalchemy import CheckConstraint, Text
from sqlalchemy.orm import Mapped, mapped_column

from shared.db import Base


class InstructionsSettings(Base):
    __tablename__ = "instructions_settings"
    __table_args__ = (CheckConstraint("id = 1", name="singleton"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    basic: Mapped[str] = mapped_column(Text, nullable=False, default="")
    agentic: Mapped[str] = mapped_column(Text, nullable=False, default="")
