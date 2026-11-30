from __future__ import annotations

from app.models.erp import Category, CostComponent, Inventory, Product, Supplier, SupplierProduct
from app.models.market import ChannelProduct, SalesChannel
from app.scripts.seed_erp import seed_erp_catalog
from app.services.channels import seed_default_channels
from sqlalchemy import func, select
from sqlalchemy.orm import Session


def test_seed_erp_catalog_creates_expected_demo_data(db_session: Session) -> None:
    seed_default_channels(db_session)

    counts = seed_erp_catalog(db_session)
    db_session.commit()

    assert counts["categories"]["created"] == 8
    assert counts["suppliers"]["created"] == 12
    assert counts["products"]["created"] == 80
    assert counts["supplier_products"]["created"] == 96
    assert counts["cost_components"]["created"] == 80
    assert counts["inventory"]["created"] == 80

    active_channel_count = db_session.scalar(
        select(func.count()).select_from(SalesChannel).where(SalesChannel.is_active.is_(True))
    )
    listing_count = db_session.scalar(select(func.count()).select_from(ChannelProduct))
    assert listing_count == 80 * active_channel_count

    assert db_session.scalar(select(func.count()).select_from(Category)) == 8
    assert db_session.scalar(select(func.count()).select_from(Supplier)) == 12
    assert db_session.scalar(select(func.count()).select_from(Product)) == 80
    assert db_session.scalar(select(func.count()).select_from(CostComponent)) == 80
    assert db_session.scalar(select(func.count()).select_from(Inventory)) == 80
    assert db_session.scalar(select(func.count()).select_from(SupplierProduct)) == 96


def test_seed_erp_catalog_is_idempotent(db_session: Session) -> None:
    seed_default_channels(db_session)
    first = seed_erp_catalog(db_session)
    db_session.commit()

    second = seed_erp_catalog(db_session)
    db_session.commit()

    for entity_counts in second.values():
        assert entity_counts["created"] == 0

    assert second["categories"]["skipped"] == 8
    assert second["suppliers"]["skipped"] == 12
    assert second["products"]["skipped"] == 80
    assert second["supplier_products"]["skipped"] == first["supplier_products"]["created"]
    assert second["cost_components"]["skipped"] == 80
    assert second["inventory"]["skipped"] == 80
