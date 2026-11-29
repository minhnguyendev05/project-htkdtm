"""Add shop_rating column to competitor_prices.

Revision ID: 0005_add_shop_rating
Revises: 0004_star_schema_olap_views
Create Date: 2026-11-29
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0005_add_shop_rating"
down_revision: str | Sequence[str] | None = "0004_star_schema_olap_views"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "competitor_prices",
        sa.Column("shop_rating", sa.Numeric(3, 2), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("competitor_prices", "shop_rating")
