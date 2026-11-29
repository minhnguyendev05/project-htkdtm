"""Tests for Alembic 0004 Star Schema OLAP views and queries."""

from __future__ import annotations

from pathlib import Path

from alembic import command
from alembic.config import Config
from app.core.config import get_settings
from sqlalchemy import create_engine, inspect, text


def test_star_schema_views_upgrade_and_downgrade(tmp_path: Path, monkeypatch) -> None:
    db_file = tmp_path / "star_schema.db"
    backend_root = Path(__file__).resolve().parents[1]
    expected_views = {
        "dim_product",
        "dim_channel",
        "dim_date",
        "dim_pricing_strategy",
        "fact_sales",
        "fact_price_history",
        "fact_competitor_price",
    }

    try:
        with monkeypatch.context() as mp:
            mp.setenv("DATABASE_URL", f"sqlite+pysqlite:///{db_file.as_posix()}")
            get_settings.cache_clear()
            cfg = Config(str(backend_root / "alembic.ini"))
            cfg.set_main_option("script_location", str(backend_root / "alembic"))
            command.upgrade(cfg, "head")

            engine = create_engine(f"sqlite+pysqlite:///{db_file.as_posix()}")
            inspector = inspect(engine)
            assert expected_views.issubset(set(inspector.get_view_names()))
            with engine.connect() as conn:
                for view_name in expected_views:
                    conn.execute(text(f"SELECT COUNT(*) FROM {view_name}")).scalar_one()
            engine.dispose()

            command.downgrade(cfg, "0003_market_data_bi_views")
            engine = create_engine(f"sqlite+pysqlite:///{db_file.as_posix()}")
            remaining = set(inspect(engine).get_view_names())
            engine.dispose()
            assert not expected_views.intersection(remaining)
    finally:
        get_settings.cache_clear()
