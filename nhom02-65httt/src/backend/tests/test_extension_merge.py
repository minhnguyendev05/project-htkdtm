"""Tests for Chrome Extension capture merging and `/crawler/ingest-cdp` API compatibility."""

from __future__ import annotations

import gzip
import json
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path

from app.core.rbac import Role
from app.models.erp import Category, Product
from app.models.market import CompetitorPrice, CompetitorPriceHistory
from app.scripts.merge_extension_capture import (
    export_db_extension_to_snapshot,
    merge_capture_file,
    sync_snapshot_into_db,
)
from fastapi.testclient import TestClient


def test_merge_extension_capture_deduplicates_and_unions_history(tmp_path: Path) -> None:
    snapshot_path = tmp_path / "snapshot.json.gz"
    initial_bundle = {
        "crawled_at_utc": "2026-11-28T00:00:00+00:00",
        "total_listings": 1,
        "total_history_points": 1,
        "matched_sku_count": 1,
        "by_marketplace": {"SHOPEE": 1},
        "items": [
            {
                "marketplace_code": "SHOPEE",
                "external_item_id": "22999111",
                "raw_title": "Chuột không dây Logitech M331 Silent Plus chính hãng",
                "brand": "Logitech",
                "competitor_name": "Logitech Flagship",
                "source_type": "PUBLIC_PAGE",
                "source_name": "user_chrome_extension",
                "source_url": "https://shopee.vn/product/111222/22999111",
                "listed_price": 450000,
                "effective_price": 349000,
                "sold_count": 1200,
                "rating": 4.9,
                "shop_rating": 4.9,
                "observed_at": "2026-11-28T10:00:00+00:00",
                "sku_code": "LOGI-M331",
                "match_status": "AUTO_MATCHED",
                "confidence": 0.92,
                "history": [{"date": "2026-11-28", "price": 349000}],
            }
        ],
    }
    with gzip.open(snapshot_path, "wb", compresslevel=9) as fh:
        fh.write(json.dumps(initial_bundle).encode("utf-8"))

    capture_path = tmp_path / "extension_export.json"
    capture_path.write_text(
        json.dumps(
            {
                "exportedAtUtc": "2026-11-29T12:00:00+00:00",
                "source": "erp_chrome_extension",
                "items": [
                    {
                        "platform": "shopee",
                        "itemId": "22999111",
                        "shopId": "111222",
                        "name": "Chuột không dây Logitech M331 Silent Plus chính hãng",
                        "priceVnd": 339000,
                        "originalPriceVnd": 450000,
                        "brand": "Logitech",
                        "url": "https://shopee.vn/product/111222/22999111",
                        "capturedAtUtc": "2026-11-29T11:30:00+00:00",
                    },
                    {
                        "platform": "shopee",
                        "itemId": "22999111_v901",
                        "shopId": "111222",
                        "name": "Chuột không dây Logitech M331 Silent Plus chính hãng [Đen]",
                        "priceVnd": 339000,
                        "sold": 1200,
                        "ratingStar": 4.9,
                        "shopRating": 4.95,
                        "shopName": "Logitech Flagship",
                        "url": "https://shopee.vn/product/111222/22999111",
                        "capturedAtUtc": "2026-11-29T11:32:00+00:00",
                    },
                    {
                        "platform": "tiktok_shop",
                        "itemId": "17309988776655",
                        "name": "Củ sạc nhanh Anker 312 20W PD USB-C chính hãng",
                        "priceVnd": 225000,
                        "originalPriceVnd": 299000,
                        "sold": 840,
                        "ratingStar": 0,
                        "shopName": "Anker Official TikTok",
                        "url": "https://shop.tiktok.com/view/product/17309988776655",
                        "capturedAtUtc": "2026-11-29T11:35:00+00:00",
                    },
                    {
                        "platform": "lazada",
                        "itemId": "2174655511",
                        "name": "Chuột không dây Logitech M185 Wireless USB xám đen",
                        "priceVnd": 235000,
                        "sold": 450,
                        "url": "https://www.lazada.vn/products/logitech-m185-i2174655511.html",
                        "capturedAtUtc": "2026-11-29T11:40:00+00:00",
                    },
                ],
            }
        ),
        encoding="utf-8",
    )

    bundle, normalized, stats = merge_capture_file(capture_path, snapshot_path=snapshot_path)

    assert len(normalized) == 4
    assert stats["added"] == 3
    assert stats["updated"] == 1
    assert bundle["total_listings"] == 4
    assert bundle["by_marketplace"] == {"SHOPEE": 2, "TIKTOK_SHOP": 1, "LAZADA": 1}

    by_id = {row["external_item_id"]: row for row in bundle["items"]}
    # Shopee item preserved old history point + added new date + preserved sold_count
    assert len(by_id["22999111"]["history"]) == 2
    assert by_id["22999111"]["sold_count"] == 1200
    assert by_id["22999111"]["shop_rating"] == 4.9
    assert by_id["22999111_v901"]["shop_rating"] == 4.95
    assert by_id["22999111"]["sku_code"] == "LOGI-M331"
    assert by_id["22999111"]["source_type"] == "PUBLIC_PAGE"
    assert by_id["17309988776655"]["sku_code"] == "ANKER-312-20W"
    assert by_id["17309988776655"]["rating"] is None


def test_crawler_ingest_cdp_accepts_extension_batch_payload(
    client: TestClient,
    make_user,
    auth_headers,
    db_session,
) -> None:
    admin = make_user("admin@erp.demo", role=Role.ADMIN)
    headers = auth_headers(admin)
    category = Category(code="MOUSE", name="Chuột máy tính")
    db_session.add(category)
    db_session.flush()
    db_session.add(
        Product(
            sku_code="LOGI-M331",
            name="Chuột không dây Logitech M331 Silent Plus",
            brand="Logitech",
            model_code="M331",
            category_id=category.id,
            current_price=Decimal("349000.00"),
            status="ACTIVE",
        )
    )
    db_session.commit()

    extension_payload = {
        "structuredRecords": [
            {
                "platform": "shopee",
                "recordType": "extension_capture",
                "items": [
                    {
                        "itemId": "2299911101",
                        "shopId": "111222",
                        "name": "Chuột không dây Logitech M331 Silent Plus",
                        "priceVnd": 335000,
                        "originalPriceVnd": 450000,
                        "sold": 1250,
                        "ratingStar": 4.9,
                        "shopRating": 4.85,
                        "shopName": "Phụ Kiện Chính Hãng",
                        "brand": "Logitech",
                        "url": "https://shopee.vn/product/111222/2299911101",
                        "capturedAtUtc": f"{date.today().isoformat()}T09:00:00Z",
                    }
                ],
            },
            {
                "platform": "tiktok_shop",
                "recordType": "extension_capture",
                "items": [
                    {
                        "itemId": "17309988776655",
                        "name": "Chuột không dây Logitech M331 Silent chính hãng",
                        "priceVnd": 329000,
                        "sold": 410,
                        "url": "https://shop.tiktok.com/view/product/17309988776655",
                        "capturedAtUtc": f"{date.today().isoformat()}T09:05:00Z",
                    }
                ],
            },
        ]
    }

    resp = client.post(
        "/api/v1/crawler/ingest-cdp",
        headers=headers,
        json=extension_payload,
    )
    assert resp.status_code == 201, resp.text
    data = resp.json()["data"]
    assert data["recordsReceived"] == 2
    assert data["rowsSkipped"] == 0
    assert data["rowsCreated"] == 2
    assert data["historyRowsCreated"] == 2

    listing_resp = client.get("/api/v1/competitor-prices", headers=headers)
    assert listing_resp.status_code == 200
    assert listing_resp.json()["meta"]["total"] == 2
    rows_by_id = {r["externalItemId"]: r for r in listing_resp.json()["data"]}
    assert float(rows_by_id["2299911101"]["listedPrice"]) == 450000.0
    assert float(rows_by_id["2299911101"]["effectivePrice"]) == 335000.0
    assert float(rows_by_id["2299911101"]["shopRating"]) == 4.85
    assert float(rows_by_id["17309988776655"]["listedPrice"]) == 329000.0

    comp_resp = client.get("/api/v1/competitors", headers=headers)
    assert comp_resp.status_code == 200
    by_comp = {c["name"]: c for c in comp_resp.json()["data"]}
    assert float(by_comp["Phụ Kiện Chính Hãng"]["shopRating"]) == 4.85

    search_resp = client.get("/api/v1/competitor-prices?q=17309988776655", headers=headers)
    assert search_resp.status_code == 200
    assert search_resp.json()["meta"]["total"] == 1
    assert search_resp.json()["data"][0]["externalItemId"] == "17309988776655"


def test_export_db_extension_to_snapshot_packs_shop_rating_and_history(
    db_session,
    tmp_path: Path,
) -> None:
    cat = Category(code="KEYBOARD", name="Bàn phím")
    db_session.add(cat)
    db_session.flush()
    prod = Product(
        sku_code="AKKO-3087",
        name="Bàn phím cơ Akko 3087 RF",
        brand="Akko",
        model_code="3087",
        category_id=cat.id,
        current_price=Decimal("1290000.00"),
        status="ACTIVE",
    )
    db_session.add(prod)
    db_session.flush()

    cp = CompetitorPrice(
        product_id=prod.id,
        sku_code=prod.sku_code,
        product_name=prod.name,
        competitor_name="AKKO STORE",
        marketplace_code="SHOPEE",
        source_type="PUBLIC_PAGE",
        source_name="cdp",
        source_url="https://shopee.vn/product/1622627191/27341131637",
        external_item_id="27341131637",
        raw_title="Bàn phím cơ AKKO 3087 RF Dragon Ball Z – Goku",
        listed_price=Decimal("1690000.00"),
        effective_price=Decimal("1350000.00"),
        sold_count=5,
        rating=None,
        shop_rating=Decimal("4.92"),
        confidence=Decimal("0.94"),
        match_status="AUTO_MATCHED",
        observed_at=datetime.now(UTC),
    )
    db_session.add(cp)
    db_session.flush()
    db_session.add(
        CompetitorPriceHistory(
            competitor_price_id=cp.id,
            recorded_date=date(2026, 11, 29),
            price=Decimal("1350000.00"),
        )
    )
    db_session.commit()

    snap_path = tmp_path / "packed_snapshot.json.gz"
    bundle, exported_count, stats = export_db_extension_to_snapshot(
        snapshot_path=snap_path,
        db_session=db_session,
    )
    assert exported_count == 1
    assert stats["added"] == 1
    assert snap_path.exists()
    row = bundle["items"][0]
    assert row["sku_code"] == "AKKO-3087"
    assert row["shop_rating"] == 4.92
    assert row["rating"] is None
    assert row["sold_count"] == 5
    assert row["history"] == [{"date": "2026-11-29", "price": 1350000}]


def test_export_chrome_cdp_capture_and_sync_snapshot_into_db(
    db_session,
    tmp_path: Path,
) -> None:
    cat = Category(code="MOUSE", name="Chuột máy tính")
    db_session.add(cat)
    db_session.flush()
    prod = Product(
        sku_code="ASUS-IMPACT3",
        name="Chuột gaming Asus ROG Strix Impact III WL",
        brand="Asus",
        model_code="IMPACT3",
        category_id=cat.id,
        current_price=Decimal("850000.00"),
        status="ACTIVE",
    )
    db_session.add(prod)
    db_session.flush()

    unmatched_cdp = CompetitorPrice(
        product_id=None,
        sku_code=None,
        product_name="Chuột Game không dây Asus Rog Strix Impact III wireless",
        competitor_name="Shopee Gear",
        marketplace_code="SHOPEE",
        source_type="API",
        source_name="Chrome CDP capture",
        source_url="https://shopee.vn/product/123/44068144899",
        external_item_id="44068144899",
        raw_title="Chuột Game không dây Asus Rog Strix Impact III wireless (Trắng)",
        listed_price=Decimal("1500000.00"),
        effective_price=Decimal("1350000.00"),
        confidence=Decimal("0.40"),
        match_status="REJECTED",
        observed_at=datetime.now(UTC),
    )
    db_session.add(unmatched_cdp)
    db_session.commit()

    snap_path = tmp_path / "full_snapshot.json.gz"
    bundle, exported_count, _ = export_db_extension_to_snapshot(
        snapshot_path=snap_path,
        db_session=db_session,
    )
    assert exported_count == 1
    assert bundle["matched_sku_count"] == 1
    assert bundle["items"][0]["sku_code"] == "ASUS-IMPACT3"

    # Inject a new multi-platform WEBSITE listing into snapshot and sync back to DB
    bundle["items"].append(
        {
            "marketplace_code": "WEBSITE",
            "external_item_id": "mz-impact3",
            "raw_title": "Chuột Asus ROG Strix Impact III Wireless MemoryZone",
            "competitor_name": "MemoryZone",
            "source_type": "API",
            "source_name": "memoryzone_vn",
            "source_url": "https://memoryzone.com.vn/products/asus-impact-3",
            "listed_price": 1390000,
            "effective_price": 850000,
            "sku_code": "ASUS-IMPACT3",
            "match_status": "AUTO_MATCHED",
            "confidence": 0.95,
            "observed_at": datetime.now(UTC).isoformat(),
            "history": [{"date": "2026-12-10", "price": 850000}],
        }
    )
    with gzip.open(snap_path, "wb", compresslevel=9) as fh:
        fh.write(json.dumps(bundle).encode("utf-8"))

    sync_stats = sync_snapshot_into_db(snapshot_path=snap_path, db_session=db_session)
    assert sync_stats["inserted"] == 1
    assert sync_stats["updated"] == 1
    db_session.refresh(unmatched_cdp)
    assert unmatched_cdp.sku_code == "ASUS-IMPACT3"
    assert unmatched_cdp.match_status == "AUTO_MATCHED"
