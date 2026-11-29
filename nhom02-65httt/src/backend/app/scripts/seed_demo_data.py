"""Idempotent full-stack demo seed: 65 tech SKUs, ERP costs/inventory, market data, ML & syncs.

Usage:
    python -m app.scripts.seed_demo_data
"""

from __future__ import annotations

import json
import math
import sys
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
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
from app.scripts.seed_users import seed_demo_users
from app.services.channels import seed_default_channels
from app.services.execution import enqueue_approved_recommendation_sync
from app.services.pricing import (
    decide_recommendation,
    execute_pricing_run,
    submit_recommendation_for_approval,
)

CATEGORIES_SEED: tuple[tuple[str, str, str], ...] = (
    ("MOUSE", "Chuột máy tính", "Chuột văn phòng, silent và gaming không dây"),
    ("KEYBOARD", "Bàn phím", "Bàn phím cơ, văn phòng và combo bàn phím chuột"),
    ("AUDIO", "Tai nghe & Loa", "Tai nghe chống ồn, true wireless và loa Bluetooth"),
    ("POWER", "Sạc & Pin dự phòng", "Củ sạc GaN, pin sạc dự phòng và hub chuyển đổi"),
    ("STORAGE_NET", "Lưu trữ & Mạng", "SSD, thẻ nhớ, USB và thiết bị mạng Wi-Fi"),
    ("SMART_SW", "Phụ kiện & Phần mềm", "Phần mềm bản quyền, camera và thiết bị thông minh"),
)

SUPPLIERS_SEED: tuple[tuple[str, str, str, str, str, int], ...] = (
    ("DGW", "Digiworld ICT", "Nguyễn Minh Quân", "sales@dgw.demo", "02838221001", 2),
    ("SYNNEX", "Synnex FPT Distribution", "Trần Bảo Ngọc", "b2b@synnex.demo", "02437681002", 3),
    ("VIETTEL", "Viettel Distribution", "Lê Hoàng Nam", "dist@viettel.demo", "02462661003", 3),
    ("ANKER_VN", "Anker Vietnam Official", "Phạm Gia Huy", "partner@anker.demo", "02839101004", 2),
    ("SPC", "SPC Tech & Accessories", "Vũ Thảo Vy", "order@spctech.demo", "02838441005", 4),
)

# (sku, name, brand, model_code, category_code, supplier_code, price, cost_ratio, on_hand, reorder)
SKUS_SEED: tuple[tuple[str, str, str, str, str, str, int, float, int, int], ...] = (
    # --- Chuột máy tính (14) ---
    (
        "LOGI-M185",
        "Chuột không dây Logitech M185 Wireless",
        "Logitech",
        "M185",
        "MOUSE",
        "DGW",
        285000,
        0.67,
        85,
        20,
    ),
    (
        "LOGI-M196",
        "Chuột Bluetooth Logitech M196 Đen",
        "Logitech",
        "M196",
        "MOUSE",
        "DGW",
        279000,
        0.68,
        42,
        15,
    ),
    (
        "LOGI-M220",
        "Chuột không dây silent Logitech M220",
        "Logitech",
        "M220",
        "MOUSE",
        "DGW",
        329000,
        0.66,
        95,
        20,
    ),
    (
        "LOGI-M240",
        "Chuột Bluetooth Logitech M240 Silent",
        "Logitech",
        "M240",
        "MOUSE",
        "DGW",
        409000,
        0.68,
        64,
        15,
    ),
    (
        "LOGI-M331",
        "Chuột không dây Logitech M331 Silent Plus",
        "Logitech",
        "M331",
        "MOUSE",
        "DGW",
        350000,
        0.67,
        12,
        18,
    ),
    (
        "LOGI-M650",
        "Chuột Bluetooth Logitech Signature M650",
        "Logitech",
        "M650",
        "MOUSE",
        "DGW",
        645000,
        0.70,
        38,
        12,
    ),
    (
        "LOGI-G102",
        "Chuột Gaming Logitech G102 Lightsync RGB",
        "Logitech",
        "G102",
        "MOUSE",
        "DGW",
        429000,
        0.69,
        110,
        25,
    ),
    (
        "LOGI-G304",
        "Chuột Gaming không dây Logitech G304",
        "Logitech",
        "G304",
        "MOUSE",
        "DGW",
        790000,
        0.72,
        54,
        15,
    ),
    (
        "LOGI-G502H",
        "Chuột Gaming Logitech G502 Hero High DPI",
        "Logitech",
        "G502",
        "MOUSE",
        "SYNNEX",
        1090000,
        0.73,
        28,
        10,
    ),
    (
        "LOGI-MXA3S",
        "Chuột Logitech MX Anywhere 3S Wireless",
        "Logitech",
        "MXA3S",
        "MOUSE",
        "SYNNEX",
        1790000,
        0.74,
        19,
        8,
    ),
    (
        "LOGI-MXM3S",
        "Chuột Logitech MX Master 3S Silent Đen",
        "Logitech",
        "MXM3S",
        "MOUSE",
        "SYNNEX",
        2490000,
        0.75,
        16,
        6,
    ),
    (
        "ASUS-IMPACT3",
        "Chuột gaming Asus ROG Strix Impact III WL",
        "Asus",
        "IMPACT3",
        "MOUSE",
        "SYNNEX",
        1090000,
        0.72,
        22,
        8,
    ),
    (
        "RAZER-DA-ESS",
        "Chuột Gaming Razer DeathAdder Essential",
        "Razer",
        "RZ-DA",
        "MOUSE",
        "SPC",
        520000,
        0.69,
        9,
        15,
    ),
    (
        "RAZER-ORV2",
        "Chuột Gaming không dây Razer Orochi V2",
        "Razer",
        "OROCHIV2",
        "MOUSE",
        "SPC",
        1150000,
        0.72,
        140,
        15,
    ),
    # --- Bàn phím & Combo (11) ---
    (
        "LOGI-G213",
        "Bàn phím Gaming Logitech G213 Prodigy RGB",
        "Logitech",
        "G213",
        "KEYBOARD",
        "DGW",
        1189000,
        0.71,
        44,
        12,
    ),
    (
        "LOGI-MK295",
        "Combo bàn phím + chuột Logitech MK295 Silent",
        "Logitech",
        "MK295",
        "KEYBOARD",
        "DGW",
        599000,
        0.68,
        70,
        15,
    ),
    (
        "LOGI-K380S",
        "Bàn phím Bluetooth Logitech Pebble Keys 2 K380s",
        "Logitech",
        "K380S",
        "KEYBOARD",
        "DGW",
        749000,
        0.70,
        52,
        15,
    ),
    (
        "LOGI-K580",
        "Bàn phím không dây Logitech K580 Multi-Device",
        "Logitech",
        "K580",
        "KEYBOARD",
        "SYNNEX",
        980000,
        0.71,
        24,
        10,
    ),
    (
        "LOGI-MXKEYS-S",
        "Bàn phím Logitech MX Keys S Wireless",
        "Logitech",
        "MXKEYSS",
        "KEYBOARD",
        "SYNNEX",
        2690000,
        0.75,
        8,
        10,
    ),
    (
        "KEYC-K2P",
        "Bàn phím cơ không dây Keychron K2 Pro QMK",
        "Keychron",
        "K2PRO",
        "KEYBOARD",
        "SPC",
        2290000,
        0.74,
        30,
        8,
    ),
    (
        "KEYC-K3V2",
        "Bàn phím cơ mỏng nhẹ Keychron K3 V2 RGB",
        "Keychron",
        "K3V2",
        "KEYBOARD",
        "SPC",
        1890000,
        0.73,
        25,
        8,
    ),
    (
        "KEYC-K8P",
        "Bàn phím cơ TKL Keychron K8 Pro Hot-swap",
        "Keychron",
        "K8PRO",
        "KEYBOARD",
        "SPC",
        2450000,
        0.74,
        18,
        6,
    ),
    (
        "AKKO-3087",
        "Bàn phím cơ Akko 3087 RF Ocean Star",
        "Akko",
        "3087RF",
        "KEYBOARD",
        "SPC",
        1290000,
        0.70,
        155,
        15,
    ),
    (
        "AKKO-5075B",
        "Bàn phím cơ Akko 5075B Plus Black Cyan",
        "Akko",
        "5075B",
        "KEYBOARD",
        "SPC",
        1790000,
        0.72,
        34,
        10,
    ),
    (
        "DAREU-EK87",
        "Bàn phím cơ gaming DareU EK87S RGB",
        "DareU",
        "EK87S",
        "KEYBOARD",
        "SPC",
        590000,
        0.66,
        90,
        20,
    ),
    # --- Tai nghe & Loa (10) ---
    (
        "SONY-CH520",
        "Tai nghe Bluetooth chụp tai Sony WH-CH520",
        "Sony",
        "WH-CH520",
        "AUDIO",
        "VIETTEL",
        1190000,
        0.73,
        46,
        12,
    ),
    (
        "SONY-CH720N",
        "Tai nghe chống ồn Sony WH-CH720N Wireless",
        "Sony",
        "WH-CH720N",
        "AUDIO",
        "VIETTEL",
        2690000,
        0.75,
        22,
        8,
    ),
    (
        "SONY-XM5",
        "Tai nghe chống ồn cao cấp Sony WH-1000XM5",
        "Sony",
        "WH-1000XM5",
        "AUDIO",
        "VIETTEL",
        6890000,
        0.77,
        14,
        5,
    ),
    (
        "SONY-WFC500",
        "Tai nghe True Wireless Sony WF-C500",
        "Sony",
        "WF-C500",
        "AUDIO",
        "VIETTEL",
        1490000,
        0.72,
        31,
        10,
    ),
    (
        "JBL-T520BT",
        "Tai nghe không dây JBL Tune 520BT",
        "JBL",
        "T520BT",
        "AUDIO",
        "VIETTEL",
        1090000,
        0.71,
        6,
        12,
    ),
    (
        "JBL-GO4",
        "Loa Bluetooth di động JBL Go 4 Chống nước",
        "JBL",
        "GO4",
        "AUDIO",
        "VIETTEL",
        990000,
        0.70,
        74,
        18,
    ),
    (
        "JBL-FLIP6",
        "Loa Bluetooth JBL Flip 6 Chính hãng",
        "JBL",
        "FLIP6",
        "AUDIO",
        "VIETTEL",
        2690000,
        0.74,
        29,
        10,
    ),
    (
        "MAR-EMB2",
        "Loa Bluetooth Marshall Emberton II",
        "Marshall",
        "EMBERTON2",
        "AUDIO",
        "SYNNEX",
        3990000,
        0.76,
        17,
        6,
    ),
    (
        "ANK-R50I",
        "Tai nghe Soundcore by Anker R50i TWS",
        "Anker",
        "R50I",
        "AUDIO",
        "ANKER_VN",
        390000,
        0.65,
        165,
        25,
    ),
    (
        "ANK-LIB4NC",
        "Tai nghe chống ồn Soundcore Liberty 4 NC",
        "Anker",
        "LIB4NC",
        "AUDIO",
        "ANKER_VN",
        1790000,
        0.71,
        27,
        10,
    ),
    # --- Sạc & Nguồn (11) ---
    (
        "ANKER-ZOLO-25K",
        "Pin sạc dự phòng Anker Zolo 25000mAh 165W",
        "Anker",
        "ZOLO25K",
        "POWER",
        "ANKER_VN",
        2138000,
        0.72,
        33,
        10,
    ),
    (
        "ANKER-ZOLO-10K",
        "Pin sạc dự phòng Anker Zolo 10000mAh 30W",
        "Anker",
        "ZOLO10K",
        "POWER",
        "ANKER_VN",
        650000,
        0.67,
        88,
        20,
    ),
    (
        "ANKER-312-20W",
        "Củ sạc nhanh Anker 312 Charger 20W USB-C",
        "Anker",
        "A2671",
        "POWER",
        "ANKER_VN",
        239000,
        0.64,
        180,
        30,
    ),
    (
        "ANKER-NANO-65W",
        "Củ sạc nhanh Anker Nano II 65W 3 cổng GaN",
        "Anker",
        "A2667",
        "POWER",
        "ANKER_VN",
        890000,
        0.69,
        48,
        12,
    ),
    (
        "ANKER-PRIME-67W",
        "Củ sạc Anker Prime 67W GaN 3 cổng",
        "Anker",
        "A2669",
        "POWER",
        "ANKER_VN",
        1190000,
        0.71,
        7,
        12,
    ),
    (
        "ANKER-C2C-100W",
        "Cáp sạc nhanh Anker PowerLine III USB-C 100W",
        "Anker",
        "A8856",
        "POWER",
        "ANKER_VN",
        290000,
        0.62,
        130,
        25,
    ),
    (
        "UGR-GAN-65W",
        "Củ sạc nhanh Ugreen Nexode 65W 3 cổng GaN",
        "Ugreen",
        "CD244",
        "POWER",
        "SPC",
        649000,
        0.67,
        62,
        15,
    ),
    (
        "UGR-GAN-100W",
        "Củ sạc nhanh Ugreen Nexode 100W 4 cổng GaN",
        "Ugreen",
        "CD226",
        "POWER",
        "SPC",
        990000,
        0.69,
        36,
        10,
    ),
    (
        "UGR-HUB-6IN1",
        "Hub chuyển đổi Ugreen USB-C 6-in-1 HDMI 4K",
        "Ugreen",
        "CM511",
        "POWER",
        "SPC",
        590000,
        0.66,
        51,
        12,
    ),
    (
        "BASEUS-BIPOW-20K",
        "Pin dự phòng Baseus Bipow 20000mAh 20W",
        "Baseus",
        "BIPOW20K",
        "POWER",
        "SPC",
        469000,
        0.65,
        190,
        25,
    ),
    (
        "BASEUS-GAN5-65W",
        "Củ sạc nhanh Baseus GaN5 Pro 65W 3 cổng",
        "Baseus",
        "GAN5P65",
        "POWER",
        "SPC",
        549000,
        0.66,
        58,
        15,
    ),
    # --- Lưu trữ & Mạng (11) ---
    (
        "SAMS-T7-1TB",
        "Ổ cứng di động SSD Samsung T7 Shield 1TB",
        "Samsung",
        "MU-PE1T0S",
        "STORAGE_NET",
        "SYNNEX",
        2690000,
        0.76,
        26,
        8,
    ),
    (
        "SAMS-990P-1TB",
        "Ổ cứng SSD NVMe Samsung 990 Pro 1TB PCIe 4.0",
        "Samsung",
        "MZ-V9P1T0",
        "STORAGE_NET",
        "SYNNEX",
        2890000,
        0.77,
        19,
        6,
    ),
    (
        "SAMS-EVO-128",
        "Thẻ nhớ MicroSD Samsung EVO Plus 128GB",
        "Samsung",
        "MB-MC128",
        "STORAGE_NET",
        "DGW",
        299000,
        0.65,
        92,
        20,
    ),
    (
        "SAND-DUAL-64",
        "USB SanDisk Ultra Dual Drive Luxe 64GB USB-C",
        "SanDisk",
        "SDDDC4-64G",
        "STORAGE_NET",
        "DGW",
        215000,
        0.64,
        115,
        25,
    ),
    (
        "SAND-DUAL-128",
        "USB SanDisk Ultra Dual Drive Luxe 128GB USB-C",
        "SanDisk",
        "SDDDC4-128G",
        "STORAGE_NET",
        "DGW",
        345000,
        0.66,
        84,
        20,
    ),
    (
        "SAND-EXT-1TB",
        "Ổ cứng SSD di động SanDisk Extreme 1TB V2",
        "SanDisk",
        "SDSSDE61-1T",
        "STORAGE_NET",
        "SYNNEX",
        2490000,
        0.75,
        11,
        12,
    ),
    (
        "KING-NV2-500",
        "Ổ cứng SSD Kingston NV2 500GB PCIe 4.0 NVMe",
        "Kingston",
        "SNV2S/500G",
        "STORAGE_NET",
        "DGW",
        940000,
        0.73,
        45,
        12,
    ),
    (
        "TPLINK-AX23",
        "Router Wi-Fi 6 TP-Link Archer AX23 Băng tần kép",
        "TP-Link",
        "AX23",
        "STORAGE_NET",
        "VIETTEL",
        1090000,
        0.71,
        37,
        10,
    ),
    (
        "TPLINK-AX53",
        "Router Wi-Fi 6 TP-Link Archer AX53 AX3000",
        "TP-Link",
        "AX53",
        "STORAGE_NET",
        "VIETTEL",
        1490000,
        0.73,
        21,
        8,
    ),
    (
        "TPLINK-RE305",
        "Bộ mở rộng sóng Wi-Fi TP-Link RE305 AC1200",
        "TP-Link",
        "RE305",
        "STORAGE_NET",
        "VIETTEL",
        560000,
        0.68,
        8,
        12,
    ),
    (
        "XIAOMI-AX3000T",
        "Router Wi-Fi 6 Xiaomi AX3000T Mesh Gigabit",
        "Xiaomi",
        "AX3000T",
        "STORAGE_NET",
        "DGW",
        950000,
        0.70,
        49,
        12,
    ),
    # --- Phụ kiện & Phần mềm (8) ---
    (
        "KASP-PLUS-1D",
        "Phần mềm diệt virus Kaspersky Plus 1 Thiết bị 1 Năm",
        "Kaspersky",
        "KASP-PLUS",
        "SMART_SW",
        "SYNNEX",
        290000,
        0.58,
        150,
        25,
    ),
    (
        "KASP-STD-1D",
        "Phần mềm diệt virus Kaspersky Standard 1 Thiết bị 1 Năm",
        "Kaspersky",
        "KASP-STD",
        "SMART_SW",
        "SYNNEX",
        195000,
        0.56,
        210,
        30,
    ),
    (
        "MS-365-PERS",
        "Bản quyền Microsoft 365 Personal 1 Năm chính hãng",
        "Microsoft",
        "M365-PER",
        "SMART_SW",
        "SYNNEX",
        1290000,
        0.74,
        41,
        10,
    ),
    (
        "TPLINK-C210",
        "Camera Wi-Fi an ninh TP-Link Tapo C210 3MP 360",
        "TP-Link",
        "TAPO-C210",
        "SMART_SW",
        "VIETTEL",
        549000,
        0.67,
        73,
        15,
    ),
    (
        "XIAOMI-CAM-C300",
        "Camera thông minh Xiaomi Smart Camera C300 2K",
        "Xiaomi",
        "C300",
        "SMART_SW",
        "DGW",
        690000,
        0.68,
        5,
        12,
    ),
    (
        "XIAOMI-BAND9",
        "Vòng đeo tay thông minh Xiaomi Smart Band 9",
        "Xiaomi",
        "BAND9",
        "SMART_SW",
        "DGW",
        890000,
        0.72,
        66,
        15,
    ),
    (
        "LOGI-C270",
        "Webcam HD Logitech C270 Micro lọc ồn",
        "Logitech",
        "C270",
        "SMART_SW",
        "DGW",
        499000,
        0.68,
        43,
        12,
    ),
    (
        "BASEUS-STAND",
        "Giá đỡ laptop nhôm gấp gọn Baseus Ultra Stable",
        "Baseus",
        "BS-STAND",
        "SMART_SW",
        "SPC",
        349000,
        0.61,
        175,
        20,
    ),
)


def _round_1k(value: float) -> Decimal:
    return Decimal(str(round(value / 1000.0) * 1000)).quantize(Decimal("0.01"))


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
) -> tuple[dict[str, Product], dict[str, SalesChannel], int]:
    channels = {ch.code: ch for ch in db.scalars(select(SalesChannel)).all()}
    target_channel_codes = ("SHOPEE", "LAZADA", "TIKTOK_SHOP")
    channel_price_factor = {"SHOPEE": 1.00, "LAZADA": 1.02, "TIKTOK_SHOP": 0.99}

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
        price_int,
        cost_ratio,
        on_hand,
        reorder,
    ) in SKUS_SEED:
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


def _parse_ddmmyyyy(label: str) -> date | None:
    try:
        day_s, mon_s, yr_s = label.strip().split("/")
        return date(int(yr_s), int(mon_s), int(day_s))
    except Exception:
        return None


def _upsert_competitor_listing(
    db: Session,
    *,
    product: Product | None,
    sku_code: str | None,
    product_name: str,
    competitor_name: str,
    marketplace_code: str,
    source_type: str,
    source_name: str,
    source_url: str | None,
    external_item_id: str,
    raw_title: str,
    extracted_model_code: str | None,
    listed_price: Decimal,
    effective_price: Decimal | None,
    sold_count: int | None,
    rating: Decimal | None,
    confidence: Decimal,
    match_status: str,
    verdict: str | None,
    fake_sale_warning: bool,
    is_outlier: bool,
    observed_at: datetime,
    history_points: list[tuple[date, Decimal]],
) -> None:
    listing = db.scalar(
        select(CompetitorPrice).where(
            CompetitorPrice.marketplace_code == marketplace_code,
            CompetitorPrice.external_item_id == external_item_id,
        )
    )
    if listing is None:
        listing = CompetitorPrice(
            product_id=product.id if product is not None else None,
            sku_code=sku_code,
            product_name=product_name,
            competitor_name=competitor_name,
            marketplace_code=marketplace_code,
            source_type=source_type,
            source_name=source_name,
            source_url=source_url,
            external_item_id=external_item_id,
            raw_title=raw_title[:500],
            extracted_model_code=extracted_model_code,
            listed_price=listed_price,
            effective_price=effective_price,
            sold_count=sold_count,
            rating=rating,
            confidence=confidence,
            match_status=match_status,
            verdict=verdict,
            fake_sale_warning=fake_sale_warning,
            is_outlier=is_outlier,
            observed_at=observed_at,
        )
        db.add(listing)
        db.flush()

    dedup_history = {rec_date: rec_price for rec_date, rec_price in history_points}
    for rec_date, rec_price in dedup_history.items():
        exists_hist = db.scalar(
            select(CompetitorPriceHistory).where(
                CompetitorPriceHistory.competitor_price_id == listing.id,
                CompetitorPriceHistory.recorded_date == rec_date,
            )
        )
        if exists_hist is None:
            db.add(
                CompetitorPriceHistory(
                    competitor_price_id=listing.id,
                    recorded_date=rec_date,
                    price=rec_price,
                )
            )


def _seed_verified_crawler_snapshot(db: Session, prod_map: dict[str, Product]) -> None:
    sample_path = (
        Path(__file__).resolve().parents[1] / "crawler" / "samples" / "verified_crawl_output.json"
    )
    if not sample_path.exists():
        return

    payload: dict[str, Any] = json.loads(sample_path.read_text(encoding="utf-8"))
    observed_now = utc_now() - timedelta(hours=2)

    lazada_sku_map = {
        "2174655511": "LOGI-M185",
        "683118869": "LOGI-M331",
        "1249690979": "LOGI-G213",
    }
    for item in payload.get("lazada_direct_pdp", []):
        ext_id = str(item["item_id"])
        sku = lazada_sku_map.get(ext_id)
        prod = prod_map.get(sku or "")
        if prod is None:
            continue
        price = Decimal(str(item["price_vnd"])).quantize(Decimal("0.01"))
        _upsert_competitor_listing(
            db,
            product=prod,
            sku_code=prod.sku_code,
            product_name=prod.name,
            competitor_name=f"Lazada Seller {item.get('seller_id', '')}".strip(),
            marketplace_code="LAZADA",
            source_type="PUBLIC_PAGE",
            source_name="lazada_direct_pdp",
            source_url=item.get("url"),
            external_item_id=ext_id,
            raw_title=str(item["name"]),
            extracted_model_code=prod.model_code,
            listed_price=price,
            effective_price=price,
            sold_count=None,
            rating=None,
            confidence=Decimal("0.98"),
            match_status="AUTO_MATCHED",
            verdict="Verified Lazada Direct PDP",
            fake_sale_warning=False,
            is_outlier=False,
            observed_at=observed_now,
            history_points=[(observed_now.date(), price)],
        )

    shopee_sku_map = {
        "22369788114": ("LOGI-M240", "Logitech Official Shop"),
        "51751460392": ("LOGI-M220", "Phụ Kiện Số Mall VN"),
    }
    for item in payload.get("shopee_via_history_apis", []):
        ext_id = str(item["item_id"])
        sku, comp_name = shopee_sku_map.get(ext_id, (None, "Shopee Seller"))
        prod = prod_map.get(sku or "")
        if prod is None:
            continue
        price = Decimal(str(item["price_vnd"])).quantize(Decimal("0.01"))
        orig = item.get("original_price_vnd")
        orig_dec = Decimal(str(orig)).quantize(Decimal("0.01")) if orig else price
        statis = item.get("statis_90d") or {}
        fake_warn = orig_dec > price * Decimal("1.9") or bool(statis.get("fake"))
        hist_pts: list[tuple[date, Decimal]] = []
        for row in item.get("history_sample_first_3", []) + item.get("history_sample_last_3", []):
            dt_str = str(row.get("date", ""))[:10]
            if len(dt_str) == 10:
                hist_pts.append(
                    (
                        date.fromisoformat(dt_str),
                        Decimal(str(row["price"])).quantize(Decimal("0.01")),
                    )
                )
        _upsert_competitor_listing(
            db,
            product=prod,
            sku_code=prod.sku_code,
            product_name=prod.name,
            competitor_name=comp_name,
            marketplace_code="SHOPEE",
            source_type="API",
            source_name="lichsugia",
            source_url=item.get("product_url"),
            external_item_id=ext_id,
            raw_title=str(item["name"]),
            extracted_model_code=prod.model_code,
            listed_price=orig_dec,
            effective_price=price,
            sold_count=item.get("sold"),
            rating=Decimal(str(item["rating_avg"])).quantize(Decimal("0.01"))
            if item.get("rating_avg") is not None
            else None,
            confidence=Decimal("0.96"),
            match_status="AUTO_MATCHED",
            verdict=statis.get("verdict") or "LichSuGia verified",
            fake_sale_warning=fake_warn,
            is_outlier=bool(prod.sku_code == "LOGI-M220"),
            observed_at=observed_now,
            history_points=hist_pts or [(observed_now.date(), price)],
        )

    for item in payload.get("tiki_open_api", []):
        ext_id = f"tiki-{item['id']}"
        prod = prod_map.get("LOGI-M185")
        if prod is None:
            continue
        price = Decimal(str(item["price_vnd"])).quantize(Decimal("0.01"))
        orig = Decimal(str(item.get("original_price_vnd") or item["price_vnd"])).quantize(
            Decimal("0.01")
        )
        rating_val = item.get("rating_avg")
        _upsert_competitor_listing(
            db,
            product=prod,
            sku_code=prod.sku_code,
            product_name=prod.name,
            competitor_name="Tiki Trading & Official",
            marketplace_code="TIKI",
            source_type="API",
            source_name="tiki_open_api",
            source_url=f"https://tiki.vn/p{item['id']}.html",
            external_item_id=ext_id,
            raw_title=str(item["name"]),
            extracted_model_code=prod.model_code,
            listed_price=orig,
            effective_price=price,
            sold_count=item.get("sold"),
            rating=Decimal(str(rating_val)).quantize(Decimal("0.01")) if rating_val else None,
            confidence=Decimal("0.93"),
            match_status="AUTO_MATCHED",
            verdict="Tiki API v2 verified",
            fake_sale_warning=False,
            is_outlier=False,
            observed_at=observed_now,
            history_points=[(observed_now.date(), price)],
        )

    giarevn = payload.get("giarevn_chart_sample")
    if giarevn and prod_map.get("LOGI-M220") is not None:
        m220 = prod_map["LOGI-M220"]
        pts: list[tuple[date, Decimal]] = []
        for lbl, val in zip(giarevn.get("labels", []), giarevn.get("prices", []), strict=False):
            parsed = _parse_ddmmyyyy(lbl)
            if parsed is not None:
                pts.append((parsed, Decimal(str(val)).quantize(Decimal("0.01"))))
        if pts:
            latest_price = pts[-1][1]
            _upsert_competitor_listing(
                db,
                product=m220,
                sku_code=m220.sku_code,
                product_name=m220.name,
                competitor_name="Logitech Official Shop",
                marketplace_code="SHOPEE",
                source_type="API",
                source_name="giarevn",
                source_url=giarevn.get("target_url"),
                external_item_id="giarevn-1592328943",
                raw_title="Chuột không dây Logitech M220 Silent",
                extracted_model_code="M220",
                listed_price=Decimal("450000.00"),
                effective_price=latest_price,
                sold_count=70000,
                rating=Decimal("4.95"),
                confidence=Decimal("0.99"),
                match_status="AUTO_MATCHED",
                verdict="GiaReVN 3-point verified",
                fake_sale_warning=False,
                is_outlier=False,
                observed_at=observed_now,
                history_points=pts,
            )


def _seed_market_coverage_for_all_skus(db: Session, prod_map: dict[str, Product]) -> None:
    """Ensure every SKU has fresh multi-marketplace signals and 30-day competitor history."""
    today = utc_now().date()
    observed_fresh = utc_now() - timedelta(hours=3)
    sources = (
        ("SHOPEE", "LichSuGia Tech Mall", "lichsugia", "API", 0.98),
        ("LAZADA", "Lazada Official Flagship", "lazada_direct_pdp", "PUBLIC_PAGE", 1.02),
    )

    for idx, (sku, prod) in enumerate(prod_map.items()):
        base_price = float(prod.current_price)
        for mp_idx, (mp_code, comp_name, src_name, src_type, mp_factor) in enumerate(sources):
            ext_id = f"seed-{mp_code.lower()}-{sku.lower()}"
            existing = db.scalar(
                select(CompetitorPrice).where(
                    CompetitorPrice.marketplace_code == mp_code,
                    CompetitorPrice.external_item_id == ext_id,
                )
            )
            if existing is not None:
                continue

            # Deterministic +/- 5% spread so Dashboard price-position chart has 3 buckets
            spread = ((idx % 5) - 2) * 0.025
            eff_price = _round_1k(base_price * mp_factor * (1.0 + spread))
            is_fake = (idx % 17 == 0) and mp_idx == 0
            listed = _round_1k(float(eff_price) * (2.15 if is_fake else 1.15))
            needs_review = (idx % 21 == 0) and mp_idx == 1
            hist_pts = [
                (
                    today - timedelta(days=offset),
                    _round_1k(float(eff_price) * (1.0 + 0.02 * math.sin((idx + offset) / 4.0))),
                )
                for offset in range(29, -1, -3)
            ]
            hist_pts.append((today, eff_price))

            _upsert_competitor_listing(
                db,
                product=None if needs_review else prod,
                sku_code=None if needs_review else prod.sku_code,
                product_name=prod.name
                if not needs_review
                else f"{prod.brand} {prod.model_code} Box",
                competitor_name=comp_name,
                marketplace_code=mp_code,
                source_type=src_type,
                source_name=src_name,
                source_url=f"https://{mp_code.lower()}.vn/item/{ext_id}",
                external_item_id=ext_id,
                raw_title=f"[Chính hãng] {prod.name}",
                extracted_model_code=prod.model_code,
                listed_price=listed,
                effective_price=eff_price,
                sold_count=120 + (idx * 37) % 1500,
                rating=Decimal("4.85"),
                confidence=Decimal("0.74" if needs_review else "0.95"),
                match_status="NEEDS_REVIEW" if needs_review else "AUTO_MATCHED",
                verdict="Cảnh báo giảm giá ảo >50%" if is_fake else "Khớp mã model chuẩn",
                fake_sale_warning=is_fake,
                is_outlier=is_fake,
                observed_at=observed_fresh,
                history_points=hist_pts,
            )


def _seed_sales_records(
    db: Session,
    prod_map: dict[str, Product],
    channels: dict[str, SalesChannel],
) -> int:
    """Seed deterministic 30-day SalesRecord history across all 65 SKUs & 3 channels."""
    existing_count = int(db.scalar(select(func.count()).select_from(SalesRecord)) or 0)
    if existing_count > 0:
        return 0

    today = utc_now().date()
    costs_by_prod = {
        c.product_id: Decimal(c.purchase_cost + c.inbound_cost + c.packaging_cost + c.other_cost)
        for c in db.scalars(select(CostComponent)).all()
    }
    target_channels = [
        channels[code] for code in ("SHOPEE", "LAZADA", "TIKTOK_SHOP") if code in channels
    ]
    rows: list[SalesRecord] = []

    for sku_idx, prod in enumerate(prod_map.values()):
        unit_cost = costs_by_prod.get(prod.id, Decimal(prod.current_price) * Decimal("0.70"))
        base_price = float(prod.current_price)
        base_qty = 4 + (sku_idx % 9)
        for ch_idx, ch in enumerate(target_channels):
            fee_rate = Decimal(ch.fee_rate)
            # 12 chronological observations over the past 30 days per SKU-channel pair
            for step in range(12):
                days_ago = 28 - step * 2 - (sku_idx % 2)
                order_dt = today - timedelta(days=max(0, days_ago))
                # Price elasticity + weekend & mid-month promo spike (favors tree ML over linear)
                discount = (
                    0.08 if step in (3, 7, 10) else (0.04 if order_dt.weekday() >= 5 else 0.0)
                )
                unit_price = _round_1k(base_price * (1.0 + (ch_idx - 1) * 0.015 - discount))
                weekend_boost = 1.45 if order_dt.weekday() >= 5 else 1.0
                promo_boost = math.exp(3.2 * discount)
                qty = max(1, round(base_qty * weekend_boost * promo_boost * (1.0 - 0.1 * ch_idx)))
                gross_rev = (unit_price * qty).quantize(Decimal("0.01"))
                fee_amt = (gross_rev * fee_rate).quantize(Decimal("0.01"))
                cogs = (unit_cost * qty).quantize(Decimal("0.01"))
                net_profit = (gross_rev - fee_amt - cogs).quantize(Decimal("0.01"))
                rows.append(
                    SalesRecord(
                        product_id=prod.id,
                        channel_id=ch.id,
                        order_date=order_dt,
                        quantity=qty,
                        unit_price=unit_price,
                        gross_revenue=gross_rev,
                        unit_cost=unit_cost.quantize(Decimal("0.01")),
                        channel_fee_amount=fee_amt,
                        net_profit=net_profit,
                    )
                )

    db.add_all(rows)
    db.commit()
    return len(rows)


def _seed_pricing_workflow_and_ml(
    db: Session,
    prod_map: dict[str, Product],
    channels: dict[str, SalesChannel],
) -> None:
    """Seed pricing rules, ML ModelRun comparison, sample recommendations, and sync logs."""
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
            "Cạnh tranh giá đối thủ Shopee & Lazada",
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

    rec_ids = [r.id for r in run_res.results]
    recs = [db.get(PriceRecommendation, rid) for rid in rec_ids]
    recs = [r for r in recs if r is not None]

    # Diversify recommendation states + create simulator execution logs for UI & BI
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

    # Add 1 historical FAILED simulated execution so Retry button can be demoed immediately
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
    """Run complete idempotent demo seeding and return summary counts."""
    u_created, _ = seed_demo_users(db, default_password)
    c_created, _ = seed_default_channels(db)
    cat_map, sup_map = _seed_categories_and_suppliers(db)
    prod_map, channels, p_created = _seed_products_and_channels(db, cat_map, sup_map)
    _seed_verified_crawler_snapshot(db, prod_map)
    _seed_market_coverage_for_all_skus(db, prod_map)
    sales_created = _seed_sales_records(db, prod_map, channels)
    _seed_pricing_workflow_and_ml(db, prod_map, channels)

    return {
        "users_created": u_created,
        "channels_created": c_created,
        "products_created": p_created,
        "total_products": int(db.scalar(select(func.count()).select_from(Product)) or 0),
        "sales_created": sales_created,
        "total_sales": int(db.scalar(select(func.count()).select_from(SalesRecord)) or 0),
        "total_competitor_prices": int(
            db.scalar(select(func.count()).select_from(CompetitorPrice)) or 0
        ),
        "total_model_runs": int(db.scalar(select(func.count()).select_from(ModelRun)) or 0),
    }


def main() -> int:
    """CLI entry point for bootstrapping full demo database."""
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
    print(f"Seed demo data hoàn tất: {summary}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
