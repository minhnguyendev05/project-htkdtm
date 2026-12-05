"""Merge Chrome Extension captured market data into the shared real snapshot and/or DB.

Accepts JSON exported by the Chrome Extension (`{ "items": [...] }`) or a
`CdpIngestCreate` payload (`{ "structuredRecords": [...] }`), normalizes items into
the canonical `real_market_crawl.json.gz` schema, runs entity resolution against
the 65 internal SKUs, deduplicates while unioning daily price history, and
optionally loads the new observations directly into PostgreSQL.

Usage:
    python -m app.scripts.merge_extension_capture path/to/capture.json [--load-db]
"""

from __future__ import annotations

import argparse
import gzip
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pandas as pd
from market_data.persistence import persist_competitor_prices
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.session import SessionLocal
from app.models.market import CompetitorPrice, CompetitorPriceHistory
from app.scripts.crawl_real_market_data import (
    OUT_PATH,
    _match_observation_to_sku,
    _parse_vnd,
)

_ALLOWED_PLATFORMS = {"shopee": "SHOPEE", "lazada": "LAZADA", "tiktok_shop": "TIKTOK_SHOP"}


def _collect_list_entries(raw_list: list[Any]) -> list[tuple[str, dict[str, Any]]]:
    entries: list[tuple[str, dict[str, Any]]] = []
    for item in raw_list:
        if not isinstance(item, dict):
            continue
        plat_raw = str(
            item.get("platform") or item.get("marketplace_code") or ""
        ).strip().lower()
        mp = _ALLOWED_PLATFORMS.get(plat_raw, plat_raw.upper())
        if mp in {"SHOPEE", "LAZADA", "TIKTOK_SHOP"}:
            entries.append((mp, item))
    return entries


def _extract_raw_entries(payload: Any) -> list[tuple[str, dict[str, Any]]]:
    """Extract `(marketplace_code, raw_item)` tuples from supported JSON shapes."""
    if isinstance(payload, dict) and isinstance(payload.get("items"), list):
        return _collect_list_entries(payload["items"])

    if isinstance(payload, dict) and isinstance(payload.get("structuredRecords"), list):
        entries: list[tuple[str, dict[str, Any]]] = []
        for rec in payload["structuredRecords"]:
            if not isinstance(rec, dict):
                continue
            plat_raw = str(rec.get("platform") or "").strip().lower()
            mp = _ALLOWED_PLATFORMS.get(plat_raw)
            if not mp:
                continue
            sub_items = rec.get("items") or [rec]
            for item in sub_items:
                if isinstance(item, dict):
                    merged = {**rec, **item}
                    merged.pop("items", None)
                    entries.append((mp, merged))
        return entries

    if isinstance(payload, list):
        return _collect_list_entries(payload)
    return []


def _normalize_extension_entry(
    marketplace_code: str,
    raw: dict[str, Any],
) -> dict[str, Any] | None:
    """Convert one extension capture object into `real_market_crawl.json.gz` row format."""
    ext_id = str(raw.get("itemId") or raw.get("external_item_id") or raw.get("skuId") or "").strip()
    title = str(raw.get("name") or raw.get("title") or raw.get("raw_title") or "").strip()
    eff_price = _parse_vnd(raw.get("priceVnd") or raw.get("effective_price"))
    if not ext_id or not title or not eff_price:
        return None

    orig_price = _parse_vnd(
        raw.get("originalPriceVnd")
        or raw.get("priceBeforeDiscountVnd")
        or raw.get("listed_price")
    )
    listed_price = max(orig_price or eff_price, eff_price)

    obs_raw = raw.get("capturedAtUtc") or raw.get("observed_at")
    observed_at = str(obs_raw).strip() if obs_raw else datetime.now(UTC).isoformat()
    obs_date = (
        observed_at[:10]
        if len(observed_at) >= 10
        else datetime.now(UTC).strftime("%Y-%m-%d")
    )

    sold_val = raw.get("sold") if raw.get("sold") is not None else raw.get("sold_count")
    sold_int: int | None = None
    if sold_val is not None:
        try:
            sold_int = max(0, int(sold_val))
        except (TypeError, ValueError):
            sold_int = None

    rating_val = raw.get("ratingStar") if raw.get("ratingStar") is not None else raw.get("rating")
    rating_float: float | None = None
    if rating_val is not None:
        try:
            val = round(float(rating_val), 2)
            if 0.0 < val <= 5.0:
                rating_float = val
        except (TypeError, ValueError):
            rating_float = None

    shop_rating_val = (
        raw.get("shopRating") if raw.get("shopRating") is not None else raw.get("shop_rating")
    )
    shop_rating_float: float | None = None
    if shop_rating_val is not None:
        try:
            val = round(float(shop_rating_val), 2)
            if 0.0 < val <= 5.0:
                shop_rating_float = val
        except (TypeError, ValueError):
            shop_rating_float = None

    shop_id = str(raw.get("shopId") or "").strip()
    source_url = raw.get("url") or raw.get("source_url")
    if not source_url and marketplace_code == "SHOPEE" and shop_id:
        source_url = f"https://shopee.vn/product/{shop_id}/{ext_id}"

    # Prefix with platform if purely numeric so IDs never collide across sources
    canonical_ext_id = ext_id[:120]
    seller = str(
        raw.get("shopName") or raw.get("competitor_name") or f"{marketplace_code} Seller"
    ).strip()[:140]
    brand = str(raw.get("brand") or "").strip()[:100] or None

    return {
        "marketplace_code": marketplace_code,
        "external_item_id": canonical_ext_id,
        "raw_title": title[:450],
        "brand": brand,
        "competitor_name": seller,
        "source_type": "PUBLIC_PAGE",
        "source_name": "user_chrome_extension",
        "source_url": str(source_url)[:490] if source_url else None,
        "listed_price": listed_price,
        "effective_price": eff_price,
        "sold_count": sold_int,
        "rating": rating_float,
        "shop_rating": shop_rating_float,
        "observed_at": observed_at,
        "history": [{"date": obs_date, "price": eff_price}],
    }


def _recompute_summary(items: list[dict[str, Any]]) -> dict[str, Any]:
    by_mp: dict[str, int] = {}
    total_history = 0
    matched_skus: set[str] = set()
    sku_prices: dict[str, list[int]] = {}

    for row in items:
        mp = str(row["marketplace_code"])
        by_mp[mp] = by_mp.get(mp, 0) + 1
        total_history += len(row.get("history", []))
        if row.get("sku_code"):
            matched_skus.add(str(row["sku_code"]))
            sku_prices.setdefault(str(row["sku_code"]), []).append(int(row["effective_price"]))

    for row in items:
        sku = row.get("sku_code")
        fake_warn = int(row["listed_price"]) >= int(row["effective_price"]) * 2
        row["fake_sale_warning"] = fake_warn
        row["is_outlier"] = fake_warn
        if sku and len(sku_prices.get(sku, [])) >= 3:
            vals = sorted(sku_prices[sku])
            med = vals[len(vals) // 2]
            if row["effective_price"] < med * 0.55 or row["effective_price"] > med * 1.65:
                row["is_outlier"] = True

    return {
        "crawled_at_utc": datetime.now(UTC).isoformat(),
        "total_listings": len(items),
        "total_history_points": total_history,
        "matched_sku_count": len(matched_skus),
        "by_marketplace": by_mp,
        "items": items,
    }


def _merge_normalized_into_snapshot(
    normalized_new: list[dict[str, Any]],
    snapshot_path: Path,
) -> tuple[dict[str, Any], dict[str, int]]:
    existing_items: list[dict[str, Any]] = []
    if snapshot_path.exists():
        with gzip.open(snapshot_path, "rt", encoding="utf-8") as fh:
            existing_bundle = json.load(fh)
        existing_items = list(existing_bundle.get("items", []))

    dedup: dict[tuple[str, str], dict[str, Any]] = {}
    for item in existing_items:
        key = (str(item["marketplace_code"]), str(item["external_item_id"]))
        dedup[key] = item

    added = 0
    updated = 0
    for obs in normalized_new:
        sku_code, match_status, confidence, model_code = _match_observation_to_sku(obs)
        listed = int(obs["listed_price"])
        eff = int(obs["effective_price"])
        fake_warn = listed >= eff * 2
        verdict = (
            "Cảnh báo giảm giá >= 50%"
            if fake_warn
            else (
                "Khớp tự động dữ liệu thật"
                if (obs.get("sku_code") or sku_code)
                else "Chờ duyệt ghép SKU"
            )
        )
        enriched = {
            **obs,
            "sku_code": obs.get("sku_code") or sku_code,
            "extracted_model_code": obs.get("extracted_model_code") or model_code,
            "confidence": confidence if obs.get("confidence") is None else obs["confidence"],
            "match_status": obs.get("match_status") or match_status,
            "fake_sale_warning": fake_warn,
            "is_outlier": fake_warn,
            "verdict": verdict,
        }

        key = (enriched["marketplace_code"], enriched["external_item_id"])
        prev = dedup.get(key)
        if prev is None:
            dedup[key] = enriched
            added += 1
        else:
            hist_by_date: dict[str, int] = {
                str(pt["date"]): int(pt["price"])
                for pt in prev.get("history", [])
                if pt.get("date") and pt.get("price")
            }
            for pt in enriched.get("history", []):
                hist_by_date[str(pt["date"])] = int(pt["price"])
            enriched["history"] = [
                {"date": dt, "price": pr} for dt, pr in sorted(hist_by_date.items())
            ]
            # Preserve richer rating/sold/shop_rating if missing from the quick DOM card
            if enriched.get("sold_count") is None and prev.get("sold_count") is not None:
                enriched["sold_count"] = prev["sold_count"]
            if enriched.get("rating") is None and prev.get("rating") is not None:
                enriched["rating"] = prev["rating"]
            if enriched.get("shop_rating") is None and prev.get("shop_rating") is not None:
                enriched["shop_rating"] = prev["shop_rating"]
            dedup[key] = enriched
            updated += 1

    bundle = _recompute_summary(list(dedup.values()))
    snapshot_path.parent.mkdir(parents=True, exist_ok=True)
    raw_bytes = json.dumps(bundle, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with gzip.open(snapshot_path, "wb", compresslevel=9) as fh:
        fh.write(raw_bytes)

    stats = {
        "parsed": len(normalized_new),
        "added": added,
        "updated": updated,
        "total_listings": bundle["total_listings"],
    }
    return bundle, stats


def merge_capture_file(
    input_path: Path,
    *,
    snapshot_path: Path = OUT_PATH,
) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, int]]:
    """Merge an extension export JSON file into a `.json.gz` market snapshot."""
    payload = json.loads(input_path.read_text(encoding="utf-8"))
    raw_entries = _extract_raw_entries(payload)

    normalized_new: list[dict[str, Any]] = []
    for mp_code, raw in raw_entries:
        row = _normalize_extension_entry(mp_code, raw)
        if row is not None:
            normalized_new.append(row)

    bundle, stats = _merge_normalized_into_snapshot(normalized_new, snapshot_path)
    return bundle, normalized_new, stats


def export_db_extension_to_snapshot(
    *,
    snapshot_path: Path = OUT_PATH,
    db_session: Session | None = None,
) -> tuple[dict[str, Any], int, dict[str, int]]:
    """Package Extension-captured rows currently in PostgreSQL into `real_market_crawl.json.gz`."""
    owns_session = db_session is None
    db = db_session if db_session is not None else SessionLocal()
    try:
        rows = db.scalars(
            select(CompetitorPrice).where(
                CompetitorPrice.source_name.in_(("cdp", "user_chrome_extension"))
            )
        ).all()
        comp_ids = [r.id for r in rows]
        hist_map: dict[Any, list[dict[str, Any]]] = {}
        if comp_ids:
            hist_rows = db.scalars(
                select(CompetitorPriceHistory)
                .where(CompetitorPriceHistory.competitor_price_id.in_(comp_ids))
                .order_by(CompetitorPriceHistory.recorded_date.asc())
            ).all()
            for hr in hist_rows:
                hist_map.setdefault(hr.competitor_price_id, []).append(
                    {"date": hr.recorded_date.isoformat(), "price": int(round(float(hr.price)))}
                )

        normalized_new: list[dict[str, Any]] = []
        for cp in rows:
            if not cp.external_item_id:
                continue
            eff = int(round(float(cp.effective_price)))
            listed = max(int(round(float(cp.listed_price))), eff)
            obs_iso = (
                cp.observed_at.isoformat() if cp.observed_at else datetime.now(UTC).isoformat()
            )
            history = hist_map.get(cp.id) or [{"date": obs_iso[:10], "price": eff}]
            rating_val = (
                float(cp.rating) if cp.rating is not None and float(cp.rating) > 0 else None
            )
            shop_rating_val = (
                float(cp.shop_rating)
                if cp.shop_rating is not None and float(cp.shop_rating) > 0
                else None
            )
            normalized_new.append(
                {
                    "marketplace_code": cp.marketplace_code,
                    "external_item_id": cp.external_item_id[:120],
                    "raw_title": cp.raw_title[:450],
                    "brand": None,
                    "competitor_name": cp.competitor_name[:140],
                    "source_type": "PUBLIC_PAGE",
                    "source_name": "user_chrome_extension",
                    "source_url": cp.source_url[:490] if cp.source_url else None,
                    "listed_price": listed,
                    "effective_price": eff,
                    "sold_count": cp.sold_count,
                    "rating": round(rating_val, 2) if rating_val is not None else None,
                    "shop_rating": (
                        round(shop_rating_val, 2) if shop_rating_val is not None else None
                    ),
                    "sku_code": cp.sku_code,
                    "extracted_model_code": cp.extracted_model_code,
                    "confidence": float(cp.confidence) if cp.confidence is not None else None,
                    "match_status": cp.match_status,
                    "observed_at": obs_iso,
                    "history": history,
                }
            )

        bundle, stats = _merge_normalized_into_snapshot(normalized_new, snapshot_path)
        return bundle, len(normalized_new), stats
    finally:
        if owns_session:
            db.close()


def load_normalized_into_db(normalized_rows: list[dict[str, Any]]) -> dict[str, int]:
    """Persist normalized extension rows directly into the running ERP database."""
    if not normalized_rows:
        return {"rows_received": 0, "rows_created": 0, "rows_updated": 0}

    records: list[dict[str, Any]] = []
    for item in normalized_rows:
        listed = float(item["listed_price"])
        eff = float(item["effective_price"])
        disc = ((listed - eff) / listed * 100.0) if listed > eff else None
        records.append(
            {
                "marketplace": item["marketplace_code"],
                "category": item["marketplace_code"].casefold(),
                "product_id": item["external_item_id"],
                "title": item["raw_title"],
                "brand": item.get("brand"),
                "seller": item["competitor_name"],
                "price_vnd": eff,
                "original_price_vnd": listed if listed > eff else None,
                "discount_percent": disc,
                "sold": item.get("sold_count"),
                "rating": item.get("rating"),
                "shop_rating": item.get("shop_rating"),
                "observed_at": item["observed_at"],
                "url": item.get("source_url"),
                "confidence": 0.85,
            }
        )

    db = SessionLocal()
    try:
        summary = persist_competitor_prices(
            db,
            pd.DataFrame.from_records(records),
            adapter_name="cdp",
        )
        db.commit()
        return summary
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Merge Chrome Extension capture JSON or DB rows into real_market_crawl.json.gz",
    )
    parser.add_argument(
        "input_json",
        nargs="?",
        type=Path,
        default=None,
        help="Path to exported extension JSON file (optional if --from-db is set)",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=OUT_PATH,
        help="Target snapshot path (default: data/real_market_crawl.json.gz)",
    )
    parser.add_argument(
        "--load-db",
        action="store_true",
        help="Also upsert imported observations directly into configured database",
    )
    parser.add_argument(
        "--from-db",
        action="store_true",
        help="Export Extension/CDP rows already stored in DB into target snapshot",
    )
    args = parser.parse_args(argv)

    if not args.input_json and not args.from_db:
        raise SystemExit("Cần truyền `input_json` hoặc cờ `--from-db`.")

    if args.input_json is not None:
        if not args.input_json.exists():
            raise SystemExit(f"Input file not found: {args.input_json}")
        bundle, normalized, stats = merge_capture_file(args.input_json, snapshot_path=args.output)
        print(
            f"Merged extension capture -> {args.output.name}: "
            f"parsed={stats['parsed']}, added={stats['added']}, updated={stats['updated']}, "
            f"total_listings={bundle['total_listings']}, "
            f"matched_skus={bundle['matched_sku_count']}/65, "
            f"by_marketplace={bundle['by_marketplace']}"
        )
        if args.load_db:
            db_summary = load_normalized_into_db(normalized)
            print(f"DB upsert summary: {db_summary}")

    if args.from_db:
        bundle, exported_count, stats = export_db_extension_to_snapshot(snapshot_path=args.output)
        print(
            f"Packaged DB Extension rows -> {args.output.name}: "
            f"exported={exported_count}, added={stats['added']}, updated={stats['updated']}, "
            f"total_listings={bundle['total_listings']}, "
            f"matched_skus={bundle['matched_sku_count']}/65, "
            f"by_marketplace={bundle['by_marketplace']}"
        )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
