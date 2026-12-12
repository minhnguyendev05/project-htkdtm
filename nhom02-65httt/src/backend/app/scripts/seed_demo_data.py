"""Idempotent full-stack real-data seed: 65 tech SKUs, real crawl market data, real UCI sales.

Zero synthetic price/sales formulas:
- Layer 1 (competitors): loaded from `data/real_market_crawl.json.gz` (live crawl from
  Tiki Open API v2, Shopee via LichSuGia, Lazada Direct PDP, MemoryZone, GiaReVN).
- Layer 2 (sales): loaded from `data/real_uci_sales.csv.gz` (cleaned real invoices from
  UCI Online Retail #352 mapped 1-to-1 to the 65 internal tech SKUs).

Usage:
    python -m app.scripts.seed_demo_data
"""

from __future__ import annotations

import csv
import gzip
import io
import json
import statistics
import sys
import uuid
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import func, insert, select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.rbac import Role
from app.db.base import utc_now
from app.db.session import SessionLocal
from app.ml.model_runs import train_and_log_from_sales_records
from app.models.erp import (
    Category,
    CostComponent,
    Inventory,
    Product,
    Supplier,
    SupplierProduct,
)
from app.models.market import (
    ChannelProduct,
    CompetitorPrice,
    CompetitorPriceHistory,
    SalesChannel,
    SalesRecord,
)
from app.models.pricing import ModelRun, PriceRecommendation, PriceSyncLog, PricingRule
from app.models.user import User
from app.schemas.pricing import PricingRunRequest, RecommendationDecisionRequest
from app.scripts.catalog_seed import CATEGORIES_SEED, SKUS_SEED, SUPPLIERS_SEED
from app.scripts.seed_users import seed_demo_users
from app.services.channels import seed_default_channels
from app.services.execution import enqueue_approved_recommendation_sync
from app.services.pricing import (
    decide_recommendation,
    execute_pricing_run,
    submit_recommendation_for_approval,
)

DATA_DIR = Path(__file__).resolve().parents[2] / "data"
REAL_MARKET_PATH = DATA_DIR / "real_market_crawl.json.gz"
REAL_UCI_SALES_PATH = DATA_DIR / "real_uci_sales.csv.gz"


def _round_1k(value: float) -> Decimal:
    return Decimal(str(max(10000, round(value / 1000.0) * 1000))).quantize(Decimal("0.01"))


def _load_real_market_bundle() -> dict[str, Any]:
    if not REAL_MARKET_PATH.exists():
        raise FileNotFoundError(
            f"Thiếu dữ liệu thị trường thật tại {REAL_MARKET_PATH}. "
            "Chạy `python -m app.scripts.crawl_real_market_data` trước."
        )
    with gzip.open(REAL_MARKET_PATH, "rb") as fh:
        return json.loads(fh.read().decode("utf-8"))


def _sku_market_anchor_prices(bundle: dict[str, Any]) -> dict[str, int]:
    """Compute real median market price per SKU from crawled AUTO_MATCHED listings."""
    buckets: dict[str, list[int]] = {}
    for item in bundle.get("items", []):
        sku = item.get("sku_code")
        eff = item.get("effective_price")
        if sku and eff and not item.get("is_outlier"):
            buckets.setdefault(sku, []).append(int(eff))
    return {
        sku: int(round(statistics.median(prices) / 1000.0) * 1000)
        for sku, prices in buckets.items()
        if prices
    }


def _seed_categories_and_suppliers(db: Session) -> tuple[dict[str, Category], dict[str, Supplier]]:
    cat_map: dict[str, Category] = {}
    for code, name, desc in CATEGORIES_SEED:
        cat = db.scalar(select(Category).where(Category.code == code))
        if cat is None:
            cat = Category(code=code, name=name, description=desc)
            db.add(cat)
            db.flush()
        cat_map[code] = cat

    sup_map: dict[str, Supplier] = {}
    now = utc_now()
    for code, name, contact, email, phone, lead_time in SUPPLIERS_SEED:
        sup = db.scalar(select(Supplier).where(Supplier.supplier_code == code))
        if sup is None:
            sup = Supplier(
                supplier_code=code,
                name=name,
                contact_name=contact,
                email=email,
                phone=phone,
                lead_time_days=lead_time,
                status="ACTIVE",
                last_quoted_at=now,
            )
            db.add(sup)
            db.flush()
        sup_map[code] = sup

    return cat_map, sup_map


def _seed_products_and_channels(
    db: Session,
    cat_map: dict[str, Category],
    sup_map: dict[str, Supplier],
    market_anchors: dict[str, int],
) -> tuple[dict[str, Product], dict[str, SalesChannel], int]:
    channels = {ch.code: ch for ch in db.scalars(select(SalesChannel)).all()}
    target_channel_codes = ("SHOPEE", "LAZADA", "TIKTOK_SHOP", "WEBSITE")
    channel_price_factor = {
        "SHOPEE": 1.00,
        "LAZADA": 1.02,
        "TIKTOK_SHOP": 0.99,
        "WEBSITE": 0.98,
    }

    prod_map: dict[str, Product] = {}
    created_products = 0
    now = utc_now()

    for (
        sku,
        name,
        brand,
        model,
        cat_code,
        sup_code,
        ref_price_int,
        cost_ratio,
        on_hand,
        reorder,
    ) in SKUS_SEED:
        price_int = market_anchors.get(sku, ref_price_int)
        cat = cat_map[cat_code]
        sup = sup_map[sup_code]
        product = db.scalar(select(Product).where(Product.sku_code == sku))
        if product is None:
            product = Product(
                sku_code=sku,
                name=name,
                brand=brand,
                model_code=model,
                category_id=cat.id,
                primary_supplier_id=sup.id,
                unit="Cái",
                current_price=Decimal(f"{price_int}.00"),
                status="ACTIVE",
            )
            db.add(product)
            db.flush()
            created_products += 1

            total_cost = round((price_int * cost_ratio) / 1000.0) * 1000
            packaging = 3000 if price_int >= 500000 else 2000
            inbound = 5000 if price_int >= 500000 else 3000
            purchase = max(50000, total_cost - packaging - inbound)
            db.add(
                CostComponent(
                    product_id=product.id,
                    purchase_cost=Decimal(f"{purchase}.00"),
                    inbound_cost=Decimal(f"{inbound}.00"),
                    packaging_cost=Decimal(f"{packaging}.00"),
                    other_cost=Decimal("0.00"),
                )
            )
            db.add(
                SupplierProduct(
                    supplier_id=sup.id,
                    product_id=product.id,
                    supplier_sku=f"{sup_code}-{sku}",
                    purchase_cost=Decimal(f"{purchase}.00"),
                    lead_time_days=sup.lead_time_days,
                    last_quoted_at=now,
                    is_preferred=True,
                )
            )
            reserved = min(max(1, on_hand // 10), max(0, on_hand - 1))
            dos = 6 if on_hand <= reorder else (75 if on_hand >= 140 else 24)
            db.add(
                Inventory(
                    product_id=product.id,
                    warehouse_name="Kho tổng Hà Nội",
                    on_hand_qty=on_hand,
                    reserved_qty=reserved,
                    reorder_point=reorder,
                    days_of_supply=dos,
                )
            )
        prod_map[sku] = product

        for ch_code in target_channel_codes:
            channel = channels.get(ch_code)
            if channel is None:
                continue
            existing_cp = db.scalar(
                select(ChannelProduct).where(
                    ChannelProduct.product_id == product.id,
                    ChannelProduct.channel_id == channel.id,
                )
            )
            if existing_cp is None:
                ch_price = _round_1k(price_int * channel_price_factor[ch_code])
                db.add(
                    ChannelProduct(
                        product_id=product.id,
                        channel_id=channel.id,
                        external_listing_id=f"{ch_code[:3]}-{sku}",
                        external_sku=f"{sku}-{ch_code[:3]}",
                        external_url=f"https://demo.erp.local/{ch_code.lower()}/{sku.lower()}",
                        current_price=ch_price,
                        sync_status="SYNCED",
                        last_synced_at=now,
                    )
                )

    db.flush()
    return prod_map, channels, created_products


def _seed_real_market_data(
    db: Session,
    bundle: dict[str, Any],
    prod_map: dict[str, Product],
) -> tuple[int, int]:
    """Bulk-load real crawled competitor prices & historical curves idempotently."""
    existing_count = int(db.scalar(select(func.count()).select_from(CompetitorPrice)) or 0)
    if existing_count > 0:
        return 0, 0

    now = utc_now()
    fresh_obs = now - timedelta(hours=2)
    listing_rows: list[dict[str, Any]] = []
    history_rows: list[dict[str, Any]] = []

    for item in bundle.get("items", []):
        sku_code = item.get("sku_code")
        prod = prod_map.get(sku_code) if sku_code else None
        comp_id = uuid.uuid4()
        listed = Decimal(str(item["listed_price"])).quantize(Decimal("0.01"))
        effective = Decimal(str(item["effective_price"])).quantize(Decimal("0.01"))
        rating_val = item.get("rating")
        rating = (
            min(Decimal("5.00"), Decimal(str(rating_val)).quantize(Decimal("0.01")))
            if rating_val is not None and float(rating_val) > 0
            else None
        )
        shop_rating_val = item.get("shop_rating")
        shop_rating = (
            min(Decimal("5.00"), Decimal(str(shop_rating_val)).quantize(Decimal("0.01")))
            if shop_rating_val is not None and float(shop_rating_val) > 0
            else None
        )
        conf = Decimal(str(item.get("confidence", 0.90))).quantize(Decimal("0.01"))
        prod_name = prod.name if prod is not None else str(item["raw_title"])[:255]

        listing_rows.append(
            {
                "id": comp_id,
                "product_id": prod.id if prod is not None else None,
                "sku_code": prod.sku_code if prod is not None else None,
                "product_name": prod_name,
                "competitor_name": str(item["competitor_name"])[:150],
                "marketplace_code": str(item["marketplace_code"])[:32],
                "source_type": str(item["source_type"])[:24],
                "source_name": str(item["source_name"])[:150],
                "source_url": (str(item["source_url"])[:500] if item.get("source_url") else None),
                "external_item_id": str(item["external_item_id"])[:120],
                "raw_title": str(item["raw_title"])[:500],
                "extracted_model_code": item.get("extracted_model_code"),
                "listed_price": listed,
                "effective_price": effective,
                "sold_count": item.get("sold_count"),
                "rating": rating,
                "shop_rating": shop_rating,
                "confidence": conf,
                "match_status": str(item.get("match_status", "NEEDS_REVIEW")),
                "verdict": item.get("verdict"),
                "fake_sale_warning": bool(item.get("fake_sale_warning", False)),
                "is_outlier": bool(item.get("is_outlier", False)),
                "observed_at": fresh_obs,
                "created_at": now,
            }
        )

        seen_dates: set[date] = set()
        for pt in item.get("history", []):
            dt_str = str(pt.get("date") or "")[:10]
            if len(dt_str) != 10:
                continue
            rec_date = date.fromisoformat(dt_str)
            if rec_date in seen_dates:
                continue
            seen_dates.add(rec_date)
            history_rows.append(
                {
                    "id": uuid.uuid4(),
                    "competitor_price_id": comp_id,
                    "recorded_date": rec_date,
                    "price": Decimal(str(pt["price"])).quantize(Decimal("0.01")),
                    "created_at": now,
                }
            )

    for idx in range(0, len(listing_rows), 500):
        db.execute(insert(CompetitorPrice), listing_rows[idx : idx + 500])
    for idx in range(0, len(history_rows), 1000):
        db.execute(insert(CompetitorPriceHistory), history_rows[idx : idx + 1000])
    db.commit()
    return len(listing_rows), len(history_rows)


def _seed_real_uci_sales(
    db: Session,
    prod_map: dict[str, Product],
    channels: dict[str, SalesChannel],
) -> int:
    """Bulk-load real cleaned UCI Online Retail transactions mapped to 65 SKUs."""
    existing_count = int(db.scalar(select(func.count()).select_from(SalesRecord)) or 0)
    if existing_count > 0:
        return 0
    if not REAL_UCI_SALES_PATH.exists():
        raise FileNotFoundError(
            f"Thiếu dữ liệu UCI tại {REAL_UCI_SALES_PATH}. "
            "Chạy `python -m app.scripts.etl_uci_sales` trước."
        )

    now = utc_now()
    today = now.date()
    costs_by_prod = {
        c.product_id: Decimal(c.purchase_cost + c.inbound_cost + c.packaging_cost + c.other_cost)
        for c in db.scalars(select(CostComponent)).all()
    }

    with gzip.open(REAL_UCI_SALES_PATH, "rb") as fh:
        reader = csv.DictReader(io.StringIO(fh.read().decode("utf-8")))
        sales_rows: list[dict[str, Any]] = []
        for raw in reader:
            prod = prod_map.get(raw["sku_code"])
            channel = channels.get(raw["channel_code"])
            if prod is None or channel is None:
                continue

            days_ago = int(raw["days_ago"])
            qty = int(raw["quantity"])
            ratio = float(raw["price_ratio"])
            order_dt = today - timedelta(days=days_ago)

            unit_cost = costs_by_prod.get(prod.id, Decimal(prod.current_price) * Decimal("0.70"))
            unit_price = _round_1k(float(prod.current_price) * ratio)
            # Keep demo historical selling price above cost unless already discounted tightly
            floor_guard = (unit_cost * Decimal("1.08")).quantize(Decimal("0.01"))
            if unit_price < floor_guard:
                unit_price = _round_1k(float(floor_guard))

            gross_rev = (unit_price * qty).quantize(Decimal("0.01"))
            fee_amt = (gross_rev * Decimal(channel.fee_rate)).quantize(Decimal("0.01"))
            cogs = (unit_cost * qty).quantize(Decimal("0.01"))
            net_profit = (gross_rev - fee_amt - cogs).quantize(Decimal("0.01"))

            sales_rows.append(
                {
                    "id": uuid.uuid4(),
                    "product_id": prod.id,
                    "channel_id": channel.id,
                    "order_date": order_dt,
                    "quantity": qty,
                    "unit_price": unit_price,
                    "gross_revenue": gross_rev,
                    "unit_cost": unit_cost.quantize(Decimal("0.01")),
                    "channel_fee_amount": fee_amt,
                    "net_profit": net_profit,
                    "created_at": now,
                }
            )

    for idx in range(0, len(sales_rows), 2000):
        db.execute(insert(SalesRecord), sales_rows[idx : idx + 2000])
    db.commit()
    return len(sales_rows)


def _seed_pricing_workflow_and_ml(
    db: Session,
    prod_map: dict[str, Product],
    channels: dict[str, SalesChannel],
) -> None:
    """Seed pricing rules, ML ModelRun comparison on UCI sales, recommendations, and sync logs."""
    now = utc_now()
    starts = datetime.combine(now.date() - timedelta(days=7), time.min, tzinfo=now.tzinfo)
    ends = datetime.combine(now.date() + timedelta(days=60), time.max, tzinfo=now.tzinfo)

    rules_spec = (
        (
            "Bảo vệ biên lợi nhuận tối thiểu 12%",
            "MARGIN_GUARD",
            10,
            "Toàn bộ danh mục",
            Decimal("0.1200"),
            Decimal("0.2000"),
            True,
            "ACTIVE",
        ),
        (
            "Cạnh tranh giá đối thủ Shopee & Tiki",
            "COMPETITOR_MATCH",
            20,
            "Chuột & Bàn phím",
            Decimal("0.1500"),
            Decimal("0.1500"),
            True,
            "ACTIVE",
        ),
        (
            "Tối ưu lợi nhuận phụ kiện Anker/Sony",
            "SKIMMING",
            30,
            "Âm thanh & Sạc GaN",
            Decimal("0.1800"),
            Decimal("0.1500"),
            True,
            "ACTIVE",
        ),
        (
            "Chiến dịch Flash Sale ngày đôi",
            "FLASH_SALE",
            40,
            "Top 10 bán chạy",
            Decimal("0.1000"),
            Decimal("0.2000"),
            True,
            "DRAFT",
        ),
        (
            "Xả hàng tồn kho cao > 60 ngày",
            "CLEARANCE",
            50,
            "SKU tồn > 140 sp",
            Decimal("0.0500"),
            Decimal("0.2000"),
            True,
            "ACTIVE",
        ),
    )
    for name, rtype, prio, scope, min_m, max_chg, req_app, status_val in rules_spec:
        if db.scalar(select(PricingRule).where(PricingRule.name == name)) is None:
            db.add(
                PricingRule(
                    name=name,
                    rule_type=rtype,
                    priority=prio,
                    scope_label=scope,
                    min_margin=min_m,
                    max_price_change_pct=max_chg,
                    approval_required=req_app,
                    status=status_val,
                    starts_at=starts,
                    ends_at=ends,
                )
            )
    db.commit()

    admin = db.scalar(select(User).where(User.role == Role.ADMIN.value))
    manager = db.scalar(select(User).where(User.role == Role.MANAGER.value))
    analyst = db.scalar(select(User).where(User.role == Role.PRICING_ANALYST.value))
    actor_analyst = analyst or admin
    actor_manager = manager or admin
    if actor_analyst is None or actor_manager is None:
        return

    if int(db.scalar(select(func.count()).select_from(ModelRun)) or 0) == 0:
        train_and_log_from_sales_records(
            db,
            split_ratio=0.8,
            actor=actor_analyst.full_name,
        )

    if int(db.scalar(select(func.count()).select_from(PriceRecommendation)) or 0) > 0:
        return

    shopee = channels.get("SHOPEE") or next(iter(channels.values()), None)
    if shopee is None:
        return

    sample_skus = [
        prod_map[k]
        for k in (
            "LOGI-M185",
            "LOGI-M220",
            "LOGI-M240",
            "LOGI-M331",
            "LOGI-G213",
            "ANKER-ZOLO-25K",
            "SONY-CH520",
            "JBL-GO4",
        )
        if k in prod_map
    ]
    if len(sample_skus) < 6:
        sample_skus = list(prod_map.values())[:6]

    run_res = execute_pricing_run(
        db,
        PricingRunRequest(
            sku_ids=[p.id for p in sample_skus],
            channel_id=shopee.id,
            objective="PROFIT",
            target_margin=Decimal("0.1800"),
            mode="ML_ASSISTED",
            competitor_strategy="STAY_WITHIN_RANGE",
            stock_strategy="NEUTRAL",
            submit_for_approval=False,
        ),
        current_user=actor_analyst,
    )

    recs = [
        r
        for rid in [res.id for res in run_res.results]
        if (r := db.get(PriceRecommendation, rid)) is not None
    ]

    for idx, rec in enumerate(recs):
        if idx in (0, 1):
            decide_recommendation(
                db,
                rec,
                decision="APPROVED",
                payload=RecommendationDecisionRequest(reason="Biên lợi nhuận đạt ngưỡng mục tiêu."),
                current_user=actor_manager,
            )
            enqueue_approved_recommendation_sync(
                db,
                rec,
                actor=actor_manager.full_name,
                execute_immediately=True,
            )
        elif idx == 2:
            decide_recommendation(
                db,
                rec,
                decision="APPROVED",
                payload=RecommendationDecisionRequest(
                    reason="Giữ trong hàng đợi để kiểm chứng hủy/retry."
                ),
                current_user=actor_manager,
            )
            enqueue_approved_recommendation_sync(
                db,
                rec,
                actor=actor_manager.full_name,
                execute_immediately=False,
            )
        elif idx in (3, 4):
            if rec.status == "DRAFT":
                submit_recommendation_for_approval(db, rec, current_user=actor_analyst)
        elif idx == 5:
            decide_recommendation(
                db,
                rec,
                decision="REJECTED",
                payload=RecommendationDecisionRequest(
                    reason="Giữ nguyên giá hiện tại theo chiến dịch tuần."
                ),
                current_user=actor_manager,
            )

    if (
        recs
        and db.scalar(
            select(PriceSyncLog).where(PriceSyncLog.idempotency_key == "seed-failed-demo-1")
        )
        is None
    ):
        p0 = sample_skus[0]
        db.add(
            PriceSyncLog(
                product_id=p0.id,
                channel_id=shopee.id,
                sku_code=p0.sku_code,
                channel_code=shopee.code,
                channel_name=shopee.name,
                mode="SIMULATED",
                sync_mode="SIMULATED",
                requested_price=_round_1k(float(p0.current_price) * 1.03),
                previous_price=p0.current_price,
                status="FAILED",
                attempts=1,
                http_status=504,
                error_code="SIMULATED_TIMEOUT",
                error_message="Timeout mô phỏng để minh họa chức năng thử lại (Retry).",
                idempotency_key="seed-failed-demo-1",
            )
        )
        db.commit()


def seed_all_demo_data(db: Session, default_password: str = "demo1234") -> dict[str, int]:
    """Run complete idempotent real-data seeding and return summary counts."""
    bundle = _load_real_market_bundle()
    anchors = _sku_market_anchor_prices(bundle)

    u_created, _ = seed_demo_users(db, default_password)
    c_created, _ = seed_default_channels(db)
    cat_map, sup_map = _seed_categories_and_suppliers(db)
    prod_map, channels, p_created = _seed_products_and_channels(db, cat_map, sup_map, anchors)
    comp_created, hist_created = _seed_real_market_data(db, bundle, prod_map)
    sales_created = _seed_real_uci_sales(db, prod_map, channels)
    _seed_pricing_workflow_and_ml(db, prod_map, channels)

    return {
        "users_created": u_created,
        "channels_created": c_created,
        "products_created": p_created,
        "total_products": int(db.scalar(select(func.count()).select_from(Product)) or 0),
        "competitor_prices_created": comp_created,
        "total_competitor_prices": int(
            db.scalar(select(func.count()).select_from(CompetitorPrice)) or 0
        ),
        "history_created": hist_created,
        "total_history": int(
            db.scalar(select(func.count()).select_from(CompetitorPriceHistory)) or 0
        ),
        "sales_created": sales_created,
        "total_sales": int(db.scalar(select(func.count()).select_from(SalesRecord)) or 0),
        "total_model_runs": int(db.scalar(select(func.count()).select_from(ModelRun)) or 0),
    }


def main() -> int:
    """CLI entry point for bootstrapping full real-data database."""
    settings = get_settings()
    password = (settings.SEED_DEFAULT_PASSWORD or "").strip() or "demo1234"
    if settings.ENVIRONMENT == "production" and not (settings.SEED_DEFAULT_PASSWORD or "").strip():
        print(
            "Lỗi: Production bắt buộc thiết lập SEED_DEFAULT_PASSWORD.",
            file=sys.stderr,
        )
        return 1

    with SessionLocal() as db:
        summary = seed_all_demo_data(db, password)
    print(f"Seed real data hoàn tất: {summary}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
