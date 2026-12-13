"""Tests for market data normalization, matching refinement, and DB reprocessing."""

from __future__ import annotations

from datetime import UTC, datetime
from decimal import Decimal
from uuid import uuid4

from app.models.erp import Category, Product
from app.models.market import CompetitorPrice
from app.scripts.crawl_real_market_data import _match_observation_to_sku
from app.scripts.process_market_data import process_database


def test_match_observation_rescues_tapo_c210_without_tplink_prefix() -> None:
    sku, status, conf, model = _match_observation_to_sku(
        {
            "raw_title": "CAMERA WIFI TRONG NHÀ TAPO C210 3MP - XOAY 360 ĐỘ",
            "brand": "",
            "effective_price": 599000,
        }
    )
    assert sku == "TPLINK-C210"
    assert status == "AUTO_MATCHED"
    assert conf >= 0.78
    assert model == "Tapo C210"


def test_match_observation_rejects_unrelated_catalog_noise() -> None:
    sku, status, conf, model = _match_observation_to_sku(
        {
            "raw_title": "Màn Hình Gaming LG UltraGear 27 inch 180Hz IPS",
            "brand": "LG",
            "effective_price": 4990000,
        }
    )
    assert sku is None
    assert status == "REJECTED"
    assert model is None
    assert conf < 0.66


def test_process_database_preserves_manual_match_and_flags_outliers(db_session) -> None:
    cat = Category(id=uuid4(), code="CHUOT_TEST", name="Chuột")
    db_session.add(cat)
    db_session.flush()

    p_m185 = Product(
        id=uuid4(),
        sku_code="LOGI-M185",
        name="Chuột không dây Logitech M185",
        brand="Logitech",
        model_code="M185",
        category_id=cat.id,
        unit="Cái",
        current_price=Decimal("249000.00"),
    )
    db_session.add(p_m185)
    db_session.flush()

    now = datetime.now(UTC)
    db_session.add_all(
        [
            CompetitorPrice(
                id=uuid4(),
                product_id=None,
                sku_code=None,
                product_name="Chuột không dây Logitech M185 Xám Đen",
                competitor_name="CellphoneS Official",
                marketplace_code="WEBSITE",
                source_type="API",
                source_name="cellphones_vn",
                external_item_id="cps-m185-1",
                raw_title="Chuột không dây Logitech M185 Xám Đen",
                listed_price=Decimal("290000.00"),
                effective_price=Decimal("239000.00"),
                confidence=Decimal("0.55"),
                match_status="NEEDS_REVIEW",
                observed_at=now,
            ),
            CompetitorPrice(
                id=uuid4(),
                product_id=p_m185.id,
                sku_code="LOGI-M185",
                product_name=p_m185.name,
                competitor_name="Lazada Mall",
                marketplace_code="LAZADA",
                source_type="PUBLIC_PAGE",
                source_name="lazada_direct_pdp",
                external_item_id="laz-m185-2",
                raw_title="Chuột không dây Logitech M185 Wireless",
                listed_price=Decimal("260000.00"),
                effective_price=Decimal("250000.00"),
                confidence=Decimal("0.98"),
                match_status="AUTO_MATCHED",
                observed_at=now,
            ),
            CompetitorPrice(
                id=uuid4(),
                product_id=p_m185.id,
                sku_code="LOGI-M185",
                product_name=p_m185.name,
                competitor_name="Shopee Outlier",
                marketplace_code="SHOPEE",
                source_type="API",
                source_name="lichsugia",
                external_item_id="shp-m185-out",
                raw_title="Chuột không dây Logitech M185",
                listed_price=Decimal("580000.00"),
                effective_price=Decimal("550000.00"),
                confidence=Decimal("0.95"),
                match_status="AUTO_MATCHED",
                observed_at=now,
            ),
            CompetitorPrice(
                id=uuid4(),
                product_id=p_m185.id,
                sku_code="LOGI-M185",
                product_name=p_m185.name,
                competitor_name="Manual Keep",
                marketplace_code="TIKI",
                source_type="API",
                source_name="tiki_open_api",
                external_item_id="manual-keep-1",
                raw_title="Chuột đặc biệt được duyệt tay",
                listed_price=Decimal("250000.00"),
                effective_price=Decimal("245000.00"),
                confidence=Decimal("1.00"),
                match_status="MANUALLY_MATCHED",
                observed_at=now,
            ),
            CompetitorPrice(
                id=uuid4(),
                product_id=None,
                sku_code=None,
                product_name="Màn hình Asus 27 inch",
                competitor_name="Tin Học Ngôi Sao",
                marketplace_code="WEBSITE",
                source_type="API",
                source_name="tinhocngoisao_vn",
                external_item_id="thns-mon-1",
                raw_title="Màn hình Asus TUF Gaming 27 inch 165Hz",
                listed_price=Decimal("12000000.00"),
                effective_price=Decimal("4990000.00"),
                confidence=Decimal("0.55"),
                match_status="NEEDS_REVIEW",
                fake_sale_warning=True,
                is_outlier=True,
                observed_at=now,
            ),
        ]
    )
    db_session.commit()

    stats = process_database(db_session)
    assert stats["total_rows"] == 5

    rows = {cp.external_item_id: cp for cp in db_session.query(CompetitorPrice).all()}
    assert rows["cps-m185-1"].sku_code == "LOGI-M185"
    assert rows["cps-m185-1"].match_status == "AUTO_MATCHED"
    assert rows["manual-keep-1"].match_status == "MANUALLY_MATCHED"
    assert rows["manual-keep-1"].sku_code == "LOGI-M185"
    assert rows["shp-m185-out"].is_outlier is True
    assert rows["thns-mon-1"].match_status == "REJECTED"
    assert rows["thns-mon-1"].is_outlier is False
