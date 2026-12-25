"""Revision 0037 creates the empty singleton for user instructions."""

from pathlib import Path

import pytest
from alembic.config import Config
from sqlalchemy import text

from alembic import command
from shared.db import create_db_engine

pytestmark = pytest.mark.integration


def _config(engine):
    config = Config()
    config.set_main_option(
        "script_location", str(Path(__file__).parents[2] / "alembic")
    )
    config.attributes["engine"] = engine
    return config


def test_migration_creates_empty_basic_and_agentic_instructions(tmp_path: Path) -> None:
    """An existing database upgrades with both instruction fields empty."""
    engine = create_db_engine(tmp_path / "surfsense.db")
    command.upgrade(_config(engine), "0036")

    command.upgrade(_config(engine), "0037")

    with engine.connect() as connection:
        saved = connection.execute(
            text("SELECT basic, agentic FROM instructions_settings WHERE id = 1")
        ).one()
    assert saved == ("", "")
