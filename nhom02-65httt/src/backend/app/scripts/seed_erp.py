"""Idempotently seed demo ERP master data for the Smart Pricing project.

Run after database migrations and default-channel seeding:
    python -m app.scripts.seed_users
    python -m app.scripts.seed_erp

This script intentionally does not fabricate sales_records. Import sales history
from a verified source dataset with a separate, source-aware ingestion script.
"""

from __future__ import annotations

import argparse
import json
import sys
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.session import SessionLocal
from app.models.erp import Category, CostComponent, Inventory, Product, Supplier, SupplierProduct
from app.models.market import ChannelProduct, SalesChannel

CENT = Decimal("0.01")
WHOLE_VND = Decimal("1")

CATEGORY_SPECS: tuple[dict[str, str], ...] = (
    {"code": "AUDIO", "name": "Âm thanh", "description": "Tai nghe, loa và thiết bị âm thanh."},
    {
        "code": "MOBILE",
        "name": "Điện thoại",
        "description": "Điện thoại thông minh và thiết bị di động.",
    },
    {
        "code": "LAPTOP",
        "name": "Máy tính xách tay",
        "description": "Laptop văn phòng, học tập và gaming.",
    },
    {
        "code": "TABLET",
        "name": "Máy tính bảng",
        "description": "Máy tính bảng và thiết bị đọc nội dung.",
    },
    {
        "code": "ACCESSORY",
        "name": "Phụ kiện",
        "description": "Chuột, bàn phím, webcam và phụ kiện sạc.",
    },
    {
        "code": "NETWORK",
        "name": "Thiết bị mạng",
        "description": "Router, mesh Wi-Fi, switch và bộ mở rộng sóng.",
    },
    {"code": "STORAGE", "name": "Lưu trữ", "description": "SSD, HDD, USB và thẻ nhớ."},
    {"code": "MONITOR", "name": "Màn hình", "description": "Màn hình máy tính và gaming monitor."},
)

# Deliberately fictional supplier identities and contact details for demo use.
SUPPLIER_SPECS: tuple[dict[str, Any], ...] = tuple(
    {
        "supplier_code": f"DEMO-SUP-{i:02d}",
        "name": f"Nhà cung cấp thiết bị Demo {i:02d}",
        "contact_name": "Bộ phận kinh doanh",
        "email": f"sales{i:02d}@supplier-demo.example",
        "phone": None,
        "lead_time_days": 2 + (i % 7),
        "status": "ACTIVE",
    }
    for i in range(1, 13)
)

# (category code, SKU suffix, product name, brand, model code, retail price in VND)
PRODUCT_SPECS: tuple[tuple[str, str, str, str, str, int], ...] = (
    # AUDIO (10)
    ("AUDIO", "001", "Tai nghe Apple AirPods 4", "Apple", "AIRPODS4", 3_490_000),
    ("AUDIO", "002", "Tai nghe Apple AirPods Pro 2", "Apple", "AIRPODSPRO2", 5_490_000),
    ("AUDIO", "003", "Tai nghe Samsung Galaxy Buds FE", "Samsung", "BUDSFE", 1_490_000),
    ("AUDIO", "004", "Tai nghe Sony WF-C700N", "Sony", "WFC700N", 2_190_000),
    ("AUDIO", "005", "Tai nghe JBL Tune 770NC", "JBL", "TUNE770NC", 1_990_000),
    ("AUDIO", "006", "Tai nghe Anker Soundcore Q20i", "Anker", "Q20I", 1_090_000),
    ("AUDIO", "007", "Tai nghe Sony WH-1000XM5", "Sony", "WH1000XM5", 6_490_000),
    ("AUDIO", "008", "Loa JBL Flip 6", "JBL", "FLIP6", 2_690_000),
    ("AUDIO", "009", "Loa Marshall Emberton II", "Marshall", "EMBERTON2", 4_290_000),
    ("AUDIO", "010", "Tai nghe Logitech G Pro X", "Logitech", "GPROX", 2_690_000),
    # MOBILE (10)
    ("MOBILE", "001", "Điện thoại Apple iPhone 15 128GB", "Apple", "IPHONE15", 17_990_000),
    ("MOBILE", "002", "Điện thoại Apple iPhone 16 128GB", "Apple", "IPHONE16", 20_990_000),
    ("MOBILE", "003", "Điện thoại Samsung Galaxy A55 5G", "Samsung", "A55", 8_490_000),
    ("MOBILE", "004", "Điện thoại Samsung Galaxy S24 FE", "Samsung", "S24FE", 14_990_000),
    ("MOBILE", "005", "Điện thoại Xiaomi Redmi Note 13 Pro", "Xiaomi", "NOTE13PRO", 7_290_000),
    ("MOBILE", "006", "Điện thoại Xiaomi 14T", "Xiaomi", "14T", 11_990_000),
    ("MOBILE", "007", "Điện thoại OPPO Reno12 F", "OPPO", "RENO12F", 8_990_000),
    ("MOBILE", "008", "Điện thoại vivo V30", "vivo", "V30", 10_490_000),
    ("MOBILE", "009", "Điện thoại Google Pixel 8a", "Google", "PIXEL8A", 12_490_000),
    ("MOBILE", "010", "Điện thoại Nothing Phone 2a", "Nothing", "PHONE2A", 8_490_000),
    # LAPTOP (10)
    ("LAPTOP", "001", "Laptop Apple MacBook Air M2", "Apple", "MACBOOKAIRM2", 24_990_000),
    ("LAPTOP", "002", "Laptop Apple MacBook Air M3", "Apple", "MACBOOKAIRM3", 27_990_000),
    ("LAPTOP", "003", "Laptop ASUS Vivobook 15 X1504", "ASUS", "X1504", 14_490_000),
    ("LAPTOP", "004", "Laptop ASUS TUF Gaming F15 FX507", "ASUS", "FX507", 23_990_000),
    ("LAPTOP", "005", "Laptop Lenovo IdeaPad Slim 5 14", "Lenovo", "SLIM514", 18_490_000),
    ("LAPTOP", "006", "Laptop Lenovo LOQ 15", "Lenovo", "LOQ15", 22_990_000),
    ("LAPTOP", "007", "Laptop Dell Inspiron 15 3530", "Dell", "3530", 16_490_000),
    ("LAPTOP", "008", "Laptop HP Pavilion 14", "HP", "PAVILION14", 17_490_000),
    ("LAPTOP", "009", "Laptop Acer Aspire 5 A515", "Acer", "A515", 15_490_000),
    ("LAPTOP", "010", "Laptop MSI Thin 15 B12", "MSI", "B12", 18_990_000),
    # TABLET (10)
    ("TABLET", "001", "Máy tính bảng Apple iPad Gen 10", "Apple", "IPAD10", 9_990_000),
    ("TABLET", "002", "Máy tính bảng Apple iPad Air M2", "Apple", "IPADAIRM2", 16_990_000),
    ("TABLET", "003", "Máy tính bảng Samsung Galaxy Tab S9 FE", "Samsung", "TABS9FE", 9_490_000),
    (
        "TABLET",
        "004",
        "Máy tính bảng Samsung Galaxy Tab A9 Plus",
        "Samsung",
        "TAB A9PLUS",
        5_490_000,
    ),
    ("TABLET", "005", "Máy tính bảng Xiaomi Pad 6", "Xiaomi", "PAD6", 7_990_000),
    ("TABLET", "006", "Máy tính bảng Redmi Pad SE", "Xiaomi", "PADSE", 4_490_000),
    ("TABLET", "007", "Máy tính bảng Lenovo Tab P12", "Lenovo", "TABP12", 8_990_000),
    ("TABLET", "008", "Máy tính bảng Huawei MatePad 11.5", "Huawei", "MATEPAD115", 8_490_000),
    ("TABLET", "009", "Máy tính bảng OPPO Pad Air", "OPPO", "PADAIR", 6_490_000),
    ("TABLET", "010", "Máy tính bảng Amazon Fire HD 10", "Amazon", "FIREHD10", 3_990_000),
    # ACCESSORY (10)
    ("ACCESSORY", "001", "Chuột Logitech MX Master 3S", "Logitech", "MXMASTER3S", 2_490_000),
    ("ACCESSORY", "002", "Bàn phím Logitech K380", "Logitech", "K380", 690_000),
    ("ACCESSORY", "003", "Bàn phím Keychron K2", "Keychron", "K2", 1_790_000),
    ("ACCESSORY", "004", "Chuột Razer DeathAdder V3", "Razer", "DEATHADDERV3", 1_490_000),
    ("ACCESSORY", "005", "Webcam Logitech C920", "Logitech", "C920", 1_590_000),
    ("ACCESSORY", "006", "Sạc Anker 737 Charger", "Anker", "737", 2_190_000),
    ("ACCESSORY", "007", "Sạc UGREEN 100W GaN", "UGREEN", "GAN100W", 1_290_000),
    ("ACCESSORY", "008", "Pin dự phòng Baseus Blade 100W", "Baseus", "BLADE100W", 1_990_000),
    (
        "ACCESSORY",
        "009",
        "Thẻ nhớ SanDisk Ultra microSD 256GB",
        "SanDisk",
        "ULTRAMICRO256",
        490_000,
    ),
    ("ACCESSORY", "010", "Ổ cứng di động Samsung T7 1TB", "Samsung", "T7-1TB", 2_490_000),
    # NETWORK (10)
    ("NETWORK", "001", "Router TP-Link Archer AX55", "TP-Link", "AX55", 1_990_000),
    ("NETWORK", "002", "Mesh Wi-Fi TP-Link Deco X20", "TP-Link", "DECOX20", 2_990_000),
    ("NETWORK", "003", "Router ASUS RT-AX57", "ASUS", "RTAX57", 2_490_000),
    ("NETWORK", "004", "Router Xiaomi AX3000", "Xiaomi", "AX3000", 1_190_000),
    ("NETWORK", "005", "Router Tenda RX2 Pro", "Tenda", "RX2PRO", 790_000),
    ("NETWORK", "006", "Switch TP-Link TL-SG108", "TP-Link", "TLSG108", 590_000),
    ("NETWORK", "007", "Bộ mở rộng sóng TP-Link RE605X", "TP-Link", "RE605X", 1_490_000),
    ("NETWORK", "008", "Access Point Ubiquiti UniFi U6+", "Ubiquiti", "U6PLUS", 2_990_000),
    ("NETWORK", "009", "Router MikroTik hAP ax2", "MikroTik", "HAPAX2", 2_490_000),
    ("NETWORK", "010", "Router Huawei AX3", "Huawei", "AX3", 890_000),
    # STORAGE (10)
    ("STORAGE", "001", "SSD Samsung 990 EVO 1TB", "Samsung", "990EVO1TB", 2_190_000),
    ("STORAGE", "002", "SSD WD Black SN770 1TB", "Western Digital", "SN7701TB", 1_990_000),
    ("STORAGE", "003", "SSD Kingston NV2 1TB", "Kingston", "NV2-1TB", 1_590_000),
    ("STORAGE", "004", "SSD Crucial BX500 1TB", "Crucial", "BX5001TB", 1_490_000),
    ("STORAGE", "005", "SSD di động SanDisk Extreme 1TB", "SanDisk", "EXTREME1TB", 2_490_000),
    ("STORAGE", "006", "Ổ cứng Seagate Expansion 2TB", "Seagate", "EXPANSION2TB", 1_790_000),
    ("STORAGE", "007", "Ổ cứng WD My Passport 2TB", "Western Digital", "MYPASSPORT2TB", 1_890_000),
    ("STORAGE", "008", "USB Kingston DataTraveler Exodia 128GB", "Kingston", "EXODIA128", 190_000),
    ("STORAGE", "009", "USB Samsung Fit Plus 256GB", "Samsung", "FITPLUS256", 490_000),
    ("STORAGE", "010", "Ổ cứng Toshiba Canvio Basics 2TB", "Toshiba", "CANVIO2TB", 1_790_000),
    # MONITOR (10)
    ("MONITOR", "001", "Màn hình Dell P2422H", "Dell", "P2422H", 4_490_000),
    ("MONITOR", "002", "Màn hình LG 27UP600", "LG", "27UP600", 6_490_000),
    ("MONITOR", "003", "Màn hình Samsung Odyssey G5 27", "Samsung", "G5-27", 5_490_000),
    ("MONITOR", "004", "Màn hình ASUS TUF VG249Q1A", "ASUS", "VG249Q1A", 3_990_000),
    ("MONITOR", "005", "Màn hình AOC 24G2SP", "AOC", "24G2SP", 3_490_000),
    ("MONITOR", "006", "Màn hình MSI G244F E2", "MSI", "G244FE2", 3_790_000),
    ("MONITOR", "007", "Màn hình Lenovo L27e-40", "Lenovo", "L27E40", 3_690_000),
    ("MONITOR", "008", "Màn hình ViewSonic VX2728J", "ViewSonic", "VX2728J", 4_490_000),
    ("MONITOR", "009", "Màn hình LG 24MP400", "LG", "24MP400", 2_490_000),
    ("MONITOR", "010", "Màn hình Xiaomi A27i", "Xiaomi", "A27I", 2_790_000),
)


def _money(value: Decimal) -> Decimal:
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def _new_counts() -> dict[str, dict[str, int]]:
    return {
        key: {"created": 0, "skipped": 0}
        for key in (
            "categories",
            "suppliers",
            "products",
            "supplier_products",
            "cost_components",
            "inventory",
            "channel_listings",
        )
    }


def seed_erp_catalog(db: Session) -> dict[str, dict[str, int]]:
    """Insert missing demo ERP catalog rows without overwriting existing data.

    The function only flushes; the caller owns commit/rollback. Sales records are
    intentionally excluded because no verified Kaggle/source file is included.
    """
    if len(PRODUCT_SPECS) != 80:
        raise RuntimeError(f"Expected exactly 80 product specs, found {len(PRODUCT_SPECS)}")

    channels = list(db.scalars(select(SalesChannel).where(SalesChannel.is_active.is_(True))).all())
    if not channels:
        raise RuntimeError(
            "No active sales channel found. Run 'python -m app.scripts.seed_users' first "
            "to create the project's default sales channels."
        )

    counts = _new_counts()

    categories_by_code = {row.code: row for row in db.scalars(select(Category)).all()}
    for spec in CATEGORY_SPECS:
        row = categories_by_code.get(spec["code"])
        if row is None:
            row = Category(**spec)
            db.add(row)
            categories_by_code[spec["code"]] = row
            counts["categories"]["created"] += 1
        else:
            counts["categories"]["skipped"] += 1
    db.flush()

    suppliers_by_code = {row.supplier_code: row for row in db.scalars(select(Supplier)).all()}
    for spec in SUPPLIER_SPECS:
        row = suppliers_by_code.get(spec["supplier_code"])
        if row is None:
            row = Supplier(**spec)
            db.add(row)
            suppliers_by_code[spec["supplier_code"]] = row
            counts["suppliers"]["created"] += 1
        else:
            counts["suppliers"]["skipped"] += 1
    db.flush()

    products_by_sku = {row.sku_code: row for row in db.scalars(select(Product)).all()}
    supplier_products = {
        (row.supplier_id, row.product_id) for row in db.scalars(select(SupplierProduct)).all()
    }
    cost_product_ids = set(db.scalars(select(CostComponent.product_id)).all())
    inventory_product_ids = set(db.scalars(select(Inventory.product_id)).all())
    channel_product_keys = {
        (row.product_id, row.channel_id) for row in db.scalars(select(ChannelProduct)).all()
    }

    supplier_rows = [suppliers_by_code[f"DEMO-SUP-{i:02d}"] for i in range(1, 13)]
    channel_rows = sorted(channels, key=lambda item: item.code)

    for index, (category_code, suffix, name, brand, model_code, retail_price) in enumerate(
        PRODUCT_SPECS
    ):
        sku_code = f"{category_code[:3]}-{suffix}"
        product = products_by_sku.get(sku_code)
        category = categories_by_code[category_code]

        primary_supplier_index = (index * 7 + index // 10) % len(supplier_rows)
        default_supplier = supplier_rows[primary_supplier_index]

        retail = Decimal(retail_price)
        purchase_cost = _money(retail * Decimal("0.7600"))
        inbound_cost = _money(retail * Decimal("0.0120"))
        packaging_cost = _money(retail * Decimal("0.0040"))
        other_cost = _money(retail * Decimal("0.0080"))

        if product is None:
            product = Product(
                sku_code=sku_code,
                name=name,
                variant_name=None,
                brand=brand,
                model_code=model_code,
                category_id=category.id,
                primary_supplier_id=default_supplier.id,
                unit="cái",
                current_price=retail,
                status="ACTIVE",
            )
            db.add(product)
            db.flush()
            products_by_sku[sku_code] = product
            counts["products"]["created"] += 1
            preferred_supplier = default_supplier
            preferred_supplier_is_primary = True
        else:
            counts["products"]["skipped"] += 1
            # Preserve existing catalog values; use persisted retail price for costs.
            retail = Decimal(product.current_price)
            purchase_cost = _money(retail * Decimal("0.7600"))
            inbound_cost = _money(retail * Decimal("0.0120"))
            packaging_cost = _money(retail * Decimal("0.0040"))
            other_cost = _money(retail * Decimal("0.0080"))
            # Respect an existing primary supplier rather than silently changing it.
            preferred_supplier = (
                db.get(Supplier, product.primary_supplier_id)
                if product.primary_supplier_id is not None
                else None
            )
            preferred_supplier_is_primary = preferred_supplier is not None

        mapping_supplier = preferred_supplier or default_supplier
        supplier_pairs: list[tuple[Supplier, Decimal, bool]] = [
            (mapping_supplier, purchase_cost, preferred_supplier_is_primary)
        ]
        if index % 5 == 0:
            secondary_supplier = supplier_rows[(primary_supplier_index + 1) % len(supplier_rows)]
            if secondary_supplier.id == mapping_supplier.id:
                secondary_supplier = supplier_rows[
                    (primary_supplier_index + 2) % len(supplier_rows)
                ]
            supplier_pairs.append(
                (secondary_supplier, _money(purchase_cost * Decimal("1.0350")), False)
            )

        for supplier, supplier_cost, is_preferred in supplier_pairs:
            pair = (supplier.id, product.id)
            if pair not in supplier_products:
                db.add(
                    SupplierProduct(
                        supplier_id=supplier.id,
                        product_id=product.id,
                        supplier_sku=f"{supplier.supplier_code}-{sku_code}",
                        purchase_cost=supplier_cost,
                        min_order_qty=1 if index % 3 else 2,
                        lead_time_days=supplier.lead_time_days,
                        is_preferred=is_preferred,
                    )
                )
                supplier_products.add(pair)
                counts["supplier_products"]["created"] += 1
            else:
                counts["supplier_products"]["skipped"] += 1

        if product.id not in cost_product_ids:
            db.add(
                CostComponent(
                    product_id=product.id,
                    purchase_cost=purchase_cost,
                    inbound_cost=inbound_cost,
                    packaging_cost=packaging_cost,
                    other_cost=other_cost,
                )
            )
            cost_product_ids.add(product.id)
            counts["cost_components"]["created"] += 1
        else:
            counts["cost_components"]["skipped"] += 1

        if product.id not in inventory_product_ids:
            on_hand = 18 + ((index * 17) % 93)
            reserved = index % 7
            db.add(
                Inventory(
                    product_id=product.id,
                    warehouse_name="Kho Demo Hà Nội",
                    on_hand_qty=on_hand,
                    reserved_qty=reserved,
                    reorder_point=max(8, min(25, on_hand // 3)),
                    days_of_supply=max(1, on_hand // (3 + (index % 9))),
                )
            )
            inventory_product_ids.add(product.id)
            counts["inventory"]["created"] += 1
        else:
            counts["inventory"]["skipped"] += 1

        for channel in channel_rows:
            channel_key = (product.id, channel.id)
            if channel_key not in channel_product_keys:
                db.add(
                    ChannelProduct(
                        product_id=product.id,
                        channel_id=channel.id,
                        external_listing_id=f"DEMO-{channel.code}-{sku_code}",
                        external_sku=sku_code,
                        external_url=None,
                        current_price=retail,
                        sync_status="PENDING",
                    )
                )
                channel_product_keys.add(channel_key)
                counts["channel_listings"]["created"] += 1
            else:
                counts["channel_listings"]["skipped"] += 1

    db.flush()
    return counts


def main() -> int:
    parser = argparse.ArgumentParser(description="Seed demo ERP master data (80 SKUs).")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Run all inserts and validations, then roll back without persisting changes.",
    )
    args = parser.parse_args()

    with SessionLocal() as db:
        try:
            counts = seed_erp_catalog(db)
            if args.dry_run:
                db.rollback()
                outcome = "DRY RUN: all changes rolled back"
            else:
                db.commit()
                outcome = "COMMITTED"
        except Exception as exc:  # noqa: BLE001 - CLI must rollback and report DB errors.
            db.rollback()
            print(f"ERP seed failed; transaction rolled back: {exc}", file=sys.stderr)
            return 1

    print(outcome)
    print(json.dumps(counts, ensure_ascii=False, indent=2))
    print("Sales records were not seeded; no verified source dataset was found.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
