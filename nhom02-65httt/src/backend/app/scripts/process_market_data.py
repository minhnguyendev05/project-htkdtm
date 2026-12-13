"""Chuẩn hóa, tái khớp SKU đa sàn và tính lại outlier cho dữ liệu thị trường thật.

Quy trình xử lý sau khi thu thập thô (`real_market_crawl.json.gz` & PostgreSQL):
1. Tái áp dụng `_match_observation_to_sku` (gồm Tapo C210, chuẩn hóa phụ kiện) và bảo toàn
   toàn bộ bản ghi `MANUALLY_MATCHED` cũng như các bản ghi Chrome Extension đã khớp sẵn.
2. Phân tách rõ `NEEDS_REVIEW` (nghi ngờ gần khớp với danh mục 65 SKU) khỏi `REJECTED`
   (ngoài danh mục), tránh lẫn nhiễu ~21.000 dòng ngoài danh mục vào hàng đợi duyệt thủ công.
3. Tính lại `fake_sale_warning` và `is_outlier` theo trung vị giá toàn thị trường của từng SKU
   (gộp cả 4 kênh SHOPEE, WEBSITE, TIKI, LAZADA), chạy `ANALYZE;` trên PostgreSQL và hỗ trợ
   chạy Smart Pricing đa kênh (`--run-pricing`).

Usage:
    python -m app.scripts.process_market_data [--snapshot-only | --db-only] [--run-pricing]
"""

from __future__ import annotations

import argparse
import gzip
import json
from collections import Counter
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import (
    Boolean,
    Column,
    MetaData,
    Numeric,
    String,
    Table,
    Uuid,
    select,
    text,
)
from sqlalchemy.orm import Session

from app.db.session import SessionLocal
from app.models.erp import Product
from app.models.market import CompetitorPrice, SalesChannel
from app.models.pricing import PriceRecommendation
from app.models.user import User
from app.schemas.pricing import PricingRunRequest
from app.scripts.crawl_real_market_data import OUT_PATH, _match_observation_to_sku
from app.scripts.merge_extension_capture import _recompute_summary
from app.services.pricing import execute_pricing_run

_EXTENSION_SOURCES = frozenset({"user_chrome_extension", "Chrome CDP capture", "cdp"})


def _compute_verdict(
    *,
    fake_warn: bool,
    is_outlier: bool,
    sku_code: str | None,
    match_status: str,
) -> str:
    if fake_warn and match_status != "REJECTED":
        return "Cảnh báo giảm giá >= 50%"
    if sku_code and is_outlier:
        return "Ngoại lệ giá so với trung vị SKU"
    if sku_code:
        return "Khớp tự động dữ liệu thật"
    if match_status == "NEEDS_REVIEW":
        return "Cần duyệt ghép SKU thủ công"
    return "Ngoài danh mục 65 SKU"


def process_snapshot(snapshot_path: Path = OUT_PATH) -> dict[str, Any]:
    """Re-match, classify NEEDS_REVIEW vs REJECTED, and recompute outliers in `.json.gz`."""
    if not snapshot_path.exists():
        raise FileNotFoundError(f"Snapshot not found: {snapshot_path}")

    with gzip.open(snapshot_path, "rt", encoding="utf-8") as fh:
        bundle = json.load(fh)

    items: list[dict[str, Any]] = list(bundle.get("items", []))
    sku_prices: dict[str, list[int]] = {}
    status_counts: Counter[str] = Counter()

    for row in items:
        is_manual = row.get("match_status") == "MANUALLY_MATCHED" and row.get("sku_code")
        if is_manual:
            sku_code = row.get("sku_code")
            match_status = "MANUALLY_MATCHED"
            confidence = row.get("confidence") or 1.0
            model_code = row.get("extracted_model_code")
        else:
            sku_code, match_status, confidence, model_code = _match_observation_to_sku(row)
            if (
                sku_code is None
                and row.get("source_name") in _EXTENSION_SOURCES
                and row.get("sku_code")
            ):
                sku_code = row["sku_code"]
                match_status = row.get("match_status") or "AUTO_MATCHED"
                if match_status == "REJECTED":
                    match_status = "AUTO_MATCHED"
                confidence = row.get("confidence") if row.get("confidence") is not None else 0.85
                model_code = row.get("extracted_model_code")

        eff = int(round(float(row["effective_price"])))
        listed = max(int(round(float(row["listed_price"]))), eff)
        fake_warn = listed >= eff * 2

        row["sku_code"] = sku_code
        row["extracted_model_code"] = model_code
        row["confidence"] = confidence
        row["match_status"] = match_status
        row["fake_sale_warning"] = fake_warn
        row["is_outlier"] = False if match_status == "REJECTED" else fake_warn
        status_counts[match_status] += 1

        if sku_code and match_status != "REJECTED":
            sku_prices.setdefault(str(sku_code), []).append(eff)

    for row in items:
        sku = row.get("sku_code")
        match_status = str(row.get("match_status") or "NEEDS_REVIEW")
        eff = int(round(float(row["effective_price"])))
        if sku and match_status != "REJECTED" and len(sku_prices.get(str(sku), [])) >= 3:
            vals = sorted(sku_prices[str(sku)])
            med = vals[len(vals) // 2]
            if eff < med * 0.55 or eff > med * 1.65:
                row["is_outlier"] = True
        row["verdict"] = _compute_verdict(
            fake_warn=bool(row.get("fake_sale_warning")),
            is_outlier=bool(row.get("is_outlier")),
            sku_code=sku,
            match_status=match_status,
        )

    updated_bundle = _recompute_summary(items)
    for row in updated_bundle["items"]:
        if row.get("match_status") == "REJECTED":
            row["is_outlier"] = False

    raw_bytes = json.dumps(updated_bundle, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )
    with gzip.open(snapshot_path, "wb", compresslevel=9) as fh:
        fh.write(raw_bytes)

    return {
        "total_listings": updated_bundle["total_listings"],
        "matched_sku_count": updated_bundle["matched_sku_count"],
        "by_marketplace": updated_bundle["by_marketplace"],
        "by_status": dict(status_counts),
        "outlier_count": sum(1 for r in updated_bundle["items"] if r.get("is_outlier")),
    }


def _flush_updates(db: Session, updates: list[dict[str, Any]]) -> None:
    """Persist updates in fast batches (TEMP table JOIN on Postgres, bulk mapping otherwise)."""
    if not updates:
        return
    dialect = db.bind.dialect.name if db.bind is not None else "sqlite"
    if dialect != "postgresql":
        for idx in range(0, len(updates), 2000):
            db.bulk_update_mappings(CompetitorPrice, updates[idx : idx + 2000])  # type: ignore[arg-type]
        return

    tmp_meta = MetaData()
    tmp_tbl = Table(
        "_tmp_cp_proc",
        tmp_meta,
        Column("id", Uuid(as_uuid=True), primary_key=True),
        Column("product_id", Uuid(as_uuid=True), nullable=True),
        Column("sku_code", String(64), nullable=True),
        Column("product_name", String(255), nullable=False),
        Column("extracted_model_code", String(100), nullable=True),
        Column("confidence", Numeric(5, 2), nullable=False),
        Column("match_status", String(32), nullable=False),
        Column("fake_sale_warning", Boolean, nullable=False),
        Column("is_outlier", Boolean, nullable=False),
        Column("verdict", String(100), nullable=True),
        prefixes=["TEMPORARY"],
    )
    db.execute(
        text(
            """
            CREATE TEMP TABLE IF NOT EXISTS _tmp_cp_proc (
                id UUID PRIMARY KEY,
                product_id UUID NULL,
                sku_code VARCHAR(64) NULL,
                product_name VARCHAR(255) NOT NULL,
                extracted_model_code VARCHAR(100) NULL,
                confidence NUMERIC(5, 2) NOT NULL,
                match_status VARCHAR(32) NOT NULL,
                fake_sale_warning BOOLEAN NOT NULL,
                is_outlier BOOLEAN NOT NULL,
                verdict VARCHAR(100) NULL
            ) ON COMMIT DROP
            """
        )
    )
    db.execute(text("TRUNCATE TABLE _tmp_cp_proc"))
    for idx in range(0, len(updates), 2000):
        db.execute(tmp_tbl.insert(), updates[idx : idx + 2000])

    db.execute(
        text(
            """
            UPDATE competitor_prices AS cp
            SET
                product_id = t.product_id,
                sku_code = t.sku_code,
                product_name = t.product_name,
                extracted_model_code = t.extracted_model_code,
                confidence = t.confidence,
                match_status = t.match_status,
                fake_sale_warning = t.fake_sale_warning,
                is_outlier = t.is_outlier,
                verdict = t.verdict
            FROM _tmp_cp_proc AS t
            WHERE cp.id = t.id
            """
        )
    )


def process_database(db: Session) -> dict[str, Any]:
    """Re-classify, clean outliers, and run ANALYZE across PostgreSQL competitor_prices."""
    prod_map = {p.sku_code: p for p in db.scalars(select(Product)).all()}
    prod_id_to_sku = {p.id: p.sku_code for p in prod_map.values()}

    rows = db.execute(
        select(
            CompetitorPrice.id,
            CompetitorPrice.product_id,
            CompetitorPrice.sku_code,
            CompetitorPrice.product_name,
            CompetitorPrice.source_name,
            CompetitorPrice.raw_title,
            CompetitorPrice.extracted_model_code,
            CompetitorPrice.listed_price,
            CompetitorPrice.effective_price,
            CompetitorPrice.confidence,
            CompetitorPrice.match_status,
            CompetitorPrice.fake_sale_warning,
            CompetitorPrice.is_outlier,
            CompetitorPrice.verdict,
        )
    ).all()

    sku_prices: dict[str, list[int]] = {}
    status_counts: Counter[str] = Counter()
    rematched = 0
    reclassified = 0
    prepared: list[dict[str, Any]] = []

    for row in rows:
        eff = int(round(float(row.effective_price)))
        listed = max(int(round(float(row.listed_price))), eff)
        fake_warn = listed >= eff * 2

        new_product_id = row.product_id
        new_sku_code = row.sku_code
        new_product_name = row.product_name
        new_model_code = row.extracted_model_code
        new_confidence = row.confidence
        new_match_status = row.match_status

        if row.match_status == "MANUALLY_MATCHED" and row.product_id is not None:
            resolved_sku = row.sku_code or prod_id_to_sku.get(row.product_id)
            new_match_status = "MANUALLY_MATCHED"
        else:
            sku_code, match_status, confidence, model_code = _match_observation_to_sku(
                {
                    "raw_title": row.raw_title,
                    "brand": None,
                    "effective_price": eff,
                }
            )
            if (
                sku_code is None
                and row.source_name in _EXTENSION_SOURCES
                and row.product_id is not None
            ):
                resolved_sku = row.sku_code or prod_id_to_sku.get(row.product_id)
                new_match_status = (
                    "AUTO_MATCHED"
                    if row.match_status in (None, "REJECTED", "NEEDS_REVIEW")
                    else str(row.match_status)
                )
            else:
                product = prod_map.get(sku_code) if sku_code else None
                if product is not None:
                    if row.product_id != product.id:
                        rematched += 1
                    new_product_id = product.id
                    new_sku_code = product.sku_code
                    new_product_name = product.name
                    resolved_sku = product.sku_code
                    if model_code:
                        new_model_code = str(model_code)[:100]
                else:
                    new_product_id = None
                    new_sku_code = None
                    new_product_name = row.raw_title[:255]
                    resolved_sku = None
                new_confidence = Decimal(str(round(float(confidence), 2)))
                new_match_status = match_status

            if row.match_status != new_match_status:
                reclassified += 1

        init_outlier = False if new_match_status == "REJECTED" else fake_warn
        status_counts[new_match_status] += 1

        if new_product_id is not None and new_match_status != "REJECTED" and resolved_sku:
            sku_prices.setdefault(resolved_sku, []).append(eff)

        prepared.append(
            {
                "id": row.id,
                "product_id": new_product_id,
                "sku_code": new_sku_code,
                "product_name": new_product_name,
                "extracted_model_code": new_model_code,
                "confidence": new_confidence,
                "match_status": new_match_status,
                "fake_sale_warning": fake_warn,
                "is_outlier": init_outlier,
                "eff": eff,
                "resolved_sku": resolved_sku,
                "changed": (
                    new_product_id != row.product_id
                    or new_sku_code != row.sku_code
                    or new_product_name != row.product_name
                    or new_model_code != row.extracted_model_code
                    or new_confidence != row.confidence
                    or new_match_status != row.match_status
                    or fake_warn != bool(row.fake_sale_warning)
                ),
                "orig_outlier": bool(row.is_outlier),
                "orig_verdict": row.verdict,
            }
        )

    medians = {
        sku: sorted(vals)[len(vals) // 2]
        for sku, vals in sku_prices.items()
        if len(vals) >= 3
    }

    updates: list[dict[str, Any]] = []
    outlier_count = 0
    for rec in prepared:
        resolved_sku = rec["resolved_sku"]
        is_out = rec["is_outlier"]
        if rec["match_status"] == "REJECTED":
            is_out = False
        elif resolved_sku and resolved_sku in medians:
            med = medians[resolved_sku]
            if rec["eff"] < med * 0.55 or rec["eff"] > med * 1.65:
                is_out = True
        if is_out:
            outlier_count += 1
        new_verdict = _compute_verdict(
            fake_warn=rec["fake_sale_warning"],
            is_outlier=is_out,
            sku_code=resolved_sku,
            match_status=rec["match_status"],
        )[:100]

        if (
            rec["changed"]
            or is_out != rec["orig_outlier"]
            or new_verdict != rec["orig_verdict"]
        ):
            updates.append(
                {
                    "id": rec["id"],
                    "product_id": rec["product_id"],
                    "sku_code": rec["sku_code"],
                    "product_name": rec["product_name"],
                    "extracted_model_code": rec["extracted_model_code"],
                    "confidence": rec["confidence"],
                    "match_status": rec["match_status"],
                    "fake_sale_warning": rec["fake_sale_warning"],
                    "is_outlier": is_out,
                    "verdict": new_verdict,
                }
            )

    _flush_updates(db, updates)
    db.commit()

    if db.bind is not None and db.bind.dialect.name == "postgresql":
        db.execute(text("ANALYZE"))
        db.commit()

    return {
        "total_rows": len(rows),
        "updated_rows": len(updates),
        "rematched_new_sku": rematched,
        "reclassified_status": reclassified,
        "by_status": dict(status_counts),
        "outlier_count": outlier_count,
    }


def refresh_multichannel_recommendations(
    db: Session,
    *,
    per_channel_limit: int = 6,
) -> dict[str, Any]:
    """Generate fresh ML-assisted Smart Pricing recommendations across active channels."""
    analyst = db.scalar(select(User).where(User.email == "analyst@erp.demo"))
    if analyst is None:
        analyst = db.scalar(select(User).order_by(User.created_at.asc()))
    if analyst is None:
        return {"created": 0, "skipped_reason": "no_user"}

    channels = {
        ch.code: ch
        for ch in db.scalars(select(SalesChannel).where(SalesChannel.is_active.is_(True))).all()
    }
    pending_pairs = {
        (r.product_id, r.channel_id)
        for r in db.scalars(
            select(PriceRecommendation).where(PriceRecommendation.status == "PENDING_APPROVAL")
        ).all()
    }
    products = list(db.scalars(select(Product).order_by(Product.sku_code.asc())).all())

    per_channel_created: dict[str, int] = {}
    for ch_code in ("WEBSITE", "LAZADA", "SHOPEE"):
        channel = channels.get(ch_code)
        if channel is None:
            continue
        matched_pid_rows = db.scalars(
            select(CompetitorPrice.product_id)
            .where(
                CompetitorPrice.marketplace_code == ch_code,
                CompetitorPrice.product_id.is_not(None),
                CompetitorPrice.is_outlier.is_(False),
                CompetitorPrice.match_status != "REJECTED",
            )
            .distinct()
        ).all()
        matched_pids = set(matched_pid_rows)

        picked_ids: list[Any] = []
        seen_cats: set[Any] = set()
        for prod in products:
            if prod.id not in matched_pids or (prod.id, channel.id) in pending_pairs:
                continue
            if prod.category_id not in seen_cats:
                seen_cats.add(prod.category_id)
                picked_ids.append(prod.id)
                if len(picked_ids) >= per_channel_limit:
                    break
        if len(picked_ids) < per_channel_limit:
            picked_set = set(picked_ids)
            for prod in products:
                if (
                    prod.id in matched_pids
                    and prod.id not in picked_set
                    and (prod.id, channel.id) not in pending_pairs
                ):
                    picked_ids.append(prod.id)
                    picked_set.add(prod.id)
                    if len(picked_ids) >= per_channel_limit:
                        break

        if not picked_ids:
            per_channel_created[ch_code] = 0
            continue

        run_res = execute_pricing_run(
            db,
            PricingRunRequest(
                sku_ids=picked_ids,
                channel_id=channel.id,
                objective="PROFIT",
                mode="ML_ASSISTED",
                competitor_strategy="STAY_WITHIN_RANGE",
                stock_strategy="NEUTRAL",
                submit_for_approval=True,
            ),
            current_user=analyst,
        )
        per_channel_created[ch_code] = len(run_res.results)

    return {
        "created_by_channel": per_channel_created,
        "total_created": sum(per_channel_created.values()),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Process and standardize real market crawl data across snapshot & PostgreSQL",
    )
    parser.add_argument(
        "--snapshot-only",
        action="store_true",
        help="Only process compressed snapshot file",
    )
    parser.add_argument(
        "--db-only",
        action="store_true",
        help="Only process PostgreSQL competitor_prices rows",
    )
    parser.add_argument(
        "--run-pricing",
        action="store_true",
        help="Also run multi-channel ML-assisted Smart Pricing recommendations",
    )
    args = parser.parse_args(argv)

    if not args.db_only:
        snap_stats = process_snapshot(OUT_PATH)
        print(f"Processed snapshot -> {snap_stats}")

    if not args.snapshot_only:
        db = SessionLocal()
        try:
            db_stats = process_database(db)
            print(f"Processed PostgreSQL -> {db_stats}")
            if args.run_pricing:
                pricing_stats = refresh_multichannel_recommendations(db)
                print(f"Refreshed multi-channel recommendations -> {pricing_stats}")
        finally:
            db.close()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
