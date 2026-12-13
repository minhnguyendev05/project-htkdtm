"""Bulk real-market data crawler across Tiki, Shopee (LichSuGia), Lazada, and MemoryZone.

Collects real e-commerce prices, sold counts, ratings, URLs, and multi-month historical
price series, runs entity resolution against the 65 internal tech SKUs, and persists a
compressed verified snapshot to `data/real_market_crawl.json.gz`.

Usage:
    python -m app.scripts.crawl_real_market_data
"""

from __future__ import annotations

import argparse
import gzip
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import UTC, datetime
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

import httpx
from bs4 import BeautifulSoup
from market_data.matching import fuzz, normalize_name

from app.crawler.multi_platform_crawler import UA, crawl_lazada_direct_pdp
from app.scripts.catalog_seed import SKUS_SEED

OUT_PATH = Path(__file__).resolve().parents[2] / "data" / "real_market_crawl.json.gz"
SAMPLE_PATH = (
    Path(__file__).resolve().parents[1] / "crawler" / "samples" / "verified_crawl_output.json"
)

_TIKI_EXTRA_QUERIES: tuple[tuple[str, int], ...] = (
    ("chuot khong day logitech", 3),
    ("chuot gaming razer logitech", 3),
    ("ban phim co keychron akko", 3),
    ("ban phim logitech", 2),
    ("tai nghe bluetooth sony jbl", 3),
    ("loa bluetooth jbl marshall", 2),
    ("pin sac du phong anker baseus", 3),
    ("cu sac nhanh gan anker ugreen", 3),
    ("hub chuyen doi ugreen", 2),
    ("o cung ssd samsung sandisk kingston", 3),
    ("router wifi 6 tp link xiaomi", 2),
    ("camera wifi tapo xiaomi", 2),
    ("webcam logitech", 2),
    ("vong deo tay xiaomi band", 2),
    ("gia do laptop baseus", 2),
    ("phan mem ban quyen kaspersky microsoft", 2),
)

_SEARCH_KEYWORD_OVERRIDES: dict[str, str] = {
    "LOGI-MXA3S": "Logitech MX Anywhere 3S",
    "LOGI-MXM3S": "Logitech MX Master 3S",
    "ANKER-312-20W": "Anker 312 20W",
    "ANKER-C2C-100W": "Cap sac Anker 100W",
    "RAZER-DA-ESS": "Razer DeathAdder Essential",
    "RAZER-ORV2": "Razer Orochi V2",
    "BASEUS-STAND": "Gia do laptop Baseus",
    "SAMS-EVO-128": "The nho Samsung EVO Plus 128GB",
    "SAND-DUAL-64": "USB SanDisk Ultra Dual 64GB",
    "SAND-DUAL-128": "USB SanDisk Ultra Dual 128GB",
}

_MODEL_MATCH_ALIASES: dict[str, tuple[str, ...]] = {
    "LOGI-MXA3S": ("mx anywhere 3s",),
    "LOGI-MXM3S": ("mx master 3s",),
    "LOGI-MXKEYS-S": ("mx keys s",),
    "ASUS-IMPACT3": ("impact iii", "impact 3"),
    "ANKER-312-20W": ("anker 312", "a2671"),
    "ANKER-NANO-65W": ("nano ii 65w", "nano 2 65w", "a2667"),
    "ANKER-PRIME-67W": ("prime 67w", "a2669"),
    "ANKER-C2C-100W": ("powerline iii 100w", "usb c 100w", "a8856"),
    "UGR-HUB-6IN1": ("6 in 1", "cm511"),
    "JBL-T520BT": ("520bt", "520 bt"),
    "SAMS-EVO-128": ("evo plus 128", "128gb"),
    "SAND-DUAL-64": ("dual drive", "64gb"),
    "SAND-DUAL-128": ("dual drive", "128gb"),
    "KING-NV2-500": ("nv2 500", "nv2", "500gb"),
    "XIAOMI-CAM-C300": ("c300",),
    "TPLINK-C210": ("tapo c210",),
    "MAR-EMB2": ("emberton ii", "emberton 2"),
    "BASEUS-STAND": (
        "do laptop",
        "do macbook",
        "chan de laptop",
        "de ke laptop",
        "do baseus cho laptop",
        "laptop stand",
        "laptop kickstand",
        "gia do laptop",
        "gia do baseus cho laptop",
    ),
}

_ACCESSORY_REJECT_TOKENS = (
    "lot chuot",
    "pad chuot",
    "tam lot",
    "tui dung",
    "hop dung",
    "bao da",
    "mieng dan",
    "day deo",
    "dem tai",
    "vo boc",
    "vo lung",
    "in 3d",
    "case silicon",
    "case ban phim",
    "kit ban phim",
    "bo keycap",
    "chan de",
    "pin thay the",
    "grip",
    "feet chuot",
    "skate chuot",
)

_SPEC_OR_ACCESSORY_TOKENS = ("keycap", "switch")

_KNOWN_BRANDS: frozenset[str] = frozenset(normalize_name(row[2]) for row in SKUS_SEED)
_BRAND_WORD_PATTERNS: dict[str, re.Pattern[str]] = {
    b: re.compile(rf"\b{re.escape(b)}\b") for b in _KNOWN_BRANDS
}
_TAPO_WORD_RE = re.compile(r"\btapo\b")


def _build_sku_match_prep() -> tuple[dict[str, Any], ...]:
    prepared: list[dict[str, Any]] = []
    for sku, name, brand, model, cat, _, ref_price, _, _, _ in SKUS_SEED:
        model_norm = normalize_name(model)
        brand_erp_norm = normalize_name(brand)
        model_tokens = model_norm.split()
        compact_model = "".join(model_tokens)
        prepared.append(
            {
                "sku": sku,
                "name_norm": normalize_name(name),
                "brand_erp_norm": brand_erp_norm,
                "brand_re": _BRAND_WORD_PATTERNS[brand_erp_norm],
                "model": model,
                "model_norm": model_norm,
                "cat": cat,
                "ref_price": float(ref_price),
                "token_res": tuple(re.compile(rf"\b{re.escape(t)}\b") for t in model_tokens),
                "compact_re": (
                    re.compile(rf"\b{re.escape(compact_model)}\b")
                    if len(model_tokens) >= 2 and len(compact_model) >= 4
                    else None
                ),
                "aliases": _MODEL_MATCH_ALIASES.get(sku, ()),
            }
        )
    return tuple(prepared)


_SKU_MATCH_PREP = _build_sku_match_prep()


def _similarity_norm(a_norm: str, b_norm: str) -> float:
    if not a_norm or not b_norm:
        return 0.0
    if fuzz is not None:
        return float(fuzz.token_set_ratio(a_norm, b_norm))
    return SequenceMatcher(None, a_norm, b_norm).ratio() * 100.0

_LAZADA_URLS: tuple[tuple[str, str], ...] = (
    (
        "LOGI-M185",
        "https://www.lazada.vn/products/chuot-khong-day-logitech-m185-wireless-usbxam-den-hang-chinh-hang-i2174655511.html",
    ),
    (
        "LOGI-M331",
        "https://www.lazada.vn/products/chuot-khong-day-logitech-m331-den-i683118869.html",
    ),
    (
        "LOGI-G213",
        "https://www.lazada.vn/products/ban-phim-gaming-logitech-g213-prodigy-rgb-i1249690979.html",
    ),
    (
        "LOGI-MXM3S",
        "https://www.lazada.vn/products/-i1986918923-s9200618135.html",
    ),
    (
        "KEYC-K2P",
        "https://www.lazada.vn/products/ban-phim-co-khong-day-keychron-k2-v2-24-ghz-bluetooth-52-thay-the-nong-type-c-trang-k2h-q1-hang-chinh-hang-i3052827631-s14687866379.html",
    ),
    (
        "SAMS-EVO-128",
        "https://www.lazada.vn/products/th-nh-microsdxc-samsung-evo-plus-128gb-u3-4k-r160mbs-w60mbs-km-adapter-trng-i1934737.html",
    ),
    (
        "XIAOMI-BAND9",
        "https://www.lazada.vn/products/khuyen-mai-dac-biet-vong-deo-tay-thong-minh-xiaomi-mi-band-9-blue-nang-cap-kha-nang-theo-doi-giac-ngu-toan-dien-cai-thien-kha-nang-theo-doi-nhip-tim-va-spo-ho-tro-hon-150-che-do-the-thao-i3085514801.html",
    ),
    (
        "LOGI-C270",
        "https://www.lazada.vn/products/webcam-logitech-c270c270i-hd-720-chinh-hang-logitech-moi-100-i1512551616.html",
    ),
    (
        "LOGI-MK295",
        "https://www.lazada.vn/products/bn-phm-chut-logitech-mk295-silent-yn-lng-kt-ni-khng-dy-usb-24ghz-bo-hnh-12-thng-i1001646456.html",
    ),
    (
        "LOGI-M650",
        "https://www.lazada.vn/products/-i298500998-s12591493273.html",
    ),
    (
        "KASP-PLUS-1D",
        "https://www.lazada.vn/products/phn-mm-kaspersky-plus-1pc1nm-i3141000547.html",
    ),
    (
        "RAZER-DA-ESS",
        "https://www.lazada.vn/products/razer-deathadder-essential-quang-hoc-6400-dpi-5-nut-lap-trinh-cong-tac-co-led-don-dem-hong-cao-su-i2138686859.html",
    ),
    (
        "LOGI-MXKEYS-S",
        "https://www.lazada.vn/products/ban-phim-khong-day-logitech-mx-keys-s-hang-chinh-hang-i2364671916.html",
    ),
    (
        "SONY-CH520",
        "https://www.lazada.vn/products/tai-nghe-chup-tai-bluetooth-sony-wh-ch520-dsee-pin-50h-bluetooth-52-sbc-aac-am-thanh-manh-me-chi-tiet-co-micro-dam-thoai-i2315644108.html",
    ),
    (
        "SONY-CH520",
        "https://www.lazada.vn/products/tai-nghe-chup-tai-bluetooth-sony-wh-ch520-hang-chinh-hang-thoi-gian-su-dung-len-den-50-gio-cong-nghe-ky-thuat-so-dsee-ket-noi-voi-2-thiet-bi-bluetooth-cung-luc-i2305650073.html",
    ),
    (
        "ANKER-NANO-65W",
        "https://www.lazada.vn/products/cu-sac-nhanh-anker-65w-nano-ii-3-cong-a2667-ho-tro-sac-pdiq-30-cho-laptop-bao-hanh-12-thang-i2552592970.html",
    ),
    (
        "SAMS-T7-1TB",
        "https://www.lazada.vn/products/o-cung-ssd-di-dong-samsung-t7-shield-1tb-usb-32-gen-2-bao-hanh-3-nam-1-doi-1-i2024616690.html",
    ),
    (
        "KING-NV2-500",
        "https://www.lazada.vn/products/ssd-kingston-nv2-500gb-m2-2280-pcie-gen-40-nvme-snv2s500g-i2518975262.html",
    ),
    (
        "TPLINK-AX23",
        "https://www.lazada.vn/products/bo-phat-wifi-6-tp-link-archer-ax23-router-wifi-bang-tan-kep-ax1800-mbps-4-ang-ten-sieu-manh-wifi-6-the-he-moi-quan-ly-de-dang-qua-app-i2659884162.html",
    ),
    (
        "TPLINK-AX23",
        "https://www.lazada.vn/products/bo-phat-wifi-6-tp-link-archer-ax23-ax1800-router-wi-fi-6-bang-tan-kep-chinh-hang-full-vat-i3271117437-s15796475474.html",
    ),
    (
        "TPLINK-C210",
        "https://www.lazada.vn/products/camera-wifi-trong-nha-tapo-c210-3mp-xoay-360-do-dam-thoai-hai-chieu-phat-hien-chuyen-dong-canh-bao-den-i13434054677-s117209689559.html",
    ),
    (
        "AKKO-3087",
        "https://www.lazada.vn/products/ban-phim-co-akko-3087-rf-matcha-red-bean-24ghz-akko-sw-v3-hang-chinh-hang-i2227053203.html",
    ),
    (
        "AKKO-5075B",
        "https://www.lazada.vn/products/ban-phim-co-akko-5075b-plus-s-5075b-plus-dracula-castle-multi-modes-rgb-gasket-mount-hang-chinh-hang-i2097306206.html",
    ),
    (
        "DAREU-EK87",
        "https://www.lazada.vn/products/ban-phim-co-gaming-dareu-ek87-v2-grayxblack-2-sides-rgb-strip-multi-led-pbt-double-shot-oem-profile-dareu-dream-sw-i2770926487.html",
    ),
    (
        "LOGI-K580",
        "https://www.lazada.vn/products/ban-phim-khong-day-bluetooth-logitech-k580-ket-noi-2-thiet-bi-pin-2-nam-manh-gon-phu-hop-pc-ipad-dien-thoai-i1063088054.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/bn-phm-c-dareu-ek87-pro-triple-mode--87-phm--cloud-switch--gasket-mount--bo-hnh-24-thng-i13333007428.html",
    ),
    (
        "TPLINK-RE305",
        "https://www.lazada.vn/products/bo-mo-rong-song-wi-fi-ac1200-tp-link-re305-i3209546009.html",
    ),
    (
        "XIAOMI-AX3000T",
        "https://www.lazada.vn/products/bo-phat-wifi-mesh-wifi-6-xiaomi-ax3000t-ax3000-i3315361843-s16182202142.html",
    ),
    (
        "XIAOMI-AX3000T",
        "https://www.lazada.vn/products/bo-phat-wifi-router-xiaomi-ax3000t-voi-ho-tro-wi-fi-6-mesh-i2122690224.html",
    ),
    (
        "XIAOMI-AX3000T",
        "https://www.lazada.vn/products/bo-phat-wifi-xiaomi-router-ax3000t-eu-dvb4423gl-ban-quoc-te-hang-chinh-hang-i3165791308.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/bo-suu-tap-ugreen-x-pop-martsac-ugreen-nexode-pro-100w-4-cong-phien-ban-pop-mart-hacipupu20261211-10am-sale-i13511349523.html",
    ),
    (
        "XIAOMI-CAM-C300",
        "https://www.lazada.vn/products/camera-wifi-xiaomi-smart-camera-c300-camera-ip-giam-sat-2k-1296p-ban-quoc-te-bhr6540gl-hang-chinh-hang-i2306000660.html",
    ),
    (
        "LOGI-MXA3S",
        "https://www.lazada.vn/products/chuot-khong-day-bluetooth-logitech-mx-anywhere-3s-mau-than-chi-chinh-hang-bao-hanh-12-thang-i13429417572.html",
    ),
    (
        "LOGI-M196",
        "https://www.lazada.vn/products/chuot-khong-day-logitech-m196-bao-hanh-12-thang-i2861507090.html",
    ),
    (
        "LOGI-M240",
        "https://www.lazada.vn/products/chuot-khong-day-logitech-m240-silent-bluetooth-hang-chinh-hang-i2302160200.html",
    ),
    (
        "LOGI-M220",
        "https://www.lazada.vn/products/chuot-khong-day-logitech-m330-silent-plus-giam-on-m331-m220-m221-m333-i799402953-s11876148896.html",
    ),
    (
        "RAZER-ORV2",
        "https://www.lazada.vn/products/chuot-khong-day-razer-orochi-v2-i2482239418.html",
    ),
    (
        "LOGI-M240",
        "https://www.lazada.vn/products/chuot-khong-day-silent-bluetooth-logitech-m240-i13394780203.html",
    ),
    (
        "LOGI-M240",
        "https://www.lazada.vn/products/chuot-logitech-m240-mau-den-silent-khong-day-nho-gon-tuong-thich-windows-macos-chromeos-i2818007252.html",
    ),
    (
        "LOGI-M196",
        "https://www.lazada.vn/products/chut-khng-dy-bluetooth-logitech-m196--thit-k-cho-tay-thoi-mi-thi-lng-pin-12-thng-i13533927360.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/coc-sac-nhanh-anker-nano-2-100w-3-cong-pdpps-5aqc-a2145-cho-dien-thoai-may-tinh-bang-laptop-i2118561234-s9968723833.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/combo-ban-phim-khong-day-logitech-k380s-va-chuot-khong-day-logitech-m350s-yen-tinh-va-di-dong-phan-mem-tuy-chinh-easy-switch-cho-windows-macos-ipados-i2425367518.html",
    ),
    (
        "ANKER-PRIME-67W",
        "https://www.lazada.vn/products/cu-sac-nhanh-anker-735-prime-67w-gan-3-cong-a2669-sac-nhanh-dien-thoai-laptop-i1492101379.html",
    ),
    (
        "UGR-GAN-65W",
        "https://www.lazada.vn/products/cu-sac-type-c-65w-ugreen-nexode-pro-x753-gan-ultra-slim-sac-nhanh-65w-sieu-mong-gan-bao-hanh-18-thang-1-doi-1-15817-i2736334179.html",
    ),
    (
        "KASP-STD-1D",
        "https://www.lazada.vn/products/kaspersky-standard-2025-1-thiet-bi-1-nam-i2474998965.html",
    ),
    (
        "MS-365-PERS",
        "https://www.lazada.vn/products/key-gia-han-hoac-mua-moi-phan-mem-microsoft-365-personal-danh-cho-1-nguoi-12-thang-5-thiet-bitai-khoan-word-excel-powerpoint-1tb-onedrive-i985964411.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/key-online-microsoft-365-personal-01-nam-01-tai-khoan-05-thiet-bi-i1908127457.html",
    ),
    (
        "MS-365-PERS",
        "https://www.lazada.vn/products/key-online-microsoft-365-personal-01-nam-01-tai-khoan-05-thiet-bi-i1912438952.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/keychron-ban-phim-co-khong-day-tenkeyless-keychron-k8-pro-max-retro-rgb-hotswap-switch-banana-do-on-thap-i13352825086.html",
    ),
    (
        "KEYC-K3V2",
        "https://www.lazada.vn/products/keychron-k3v2-ban-phim-co-sieu-mong-i1431117025.html",
    ),
    (
        "LOGI-M240",
        "https://www.lazada.vn/products/logitech-chuot-bluetooth-logitech-m196-i13416530722.html",
    ),
    (
        "LOGI-M240",
        "https://www.lazada.vn/products/logitech-m240-silent-bluetooth-mouse-with-comfortable-shape-i2340914226.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/o-cung-di-dong-usb-31-sandisk-ultra-dual-drive-luxe-bao-hanh-60-thang-i3173489610.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/pdp-i13389905158.html",
    ),
    (
        "UGR-GAN-100W",
        "https://www.lazada.vn/products/pdp-i13481365940.html",
    ),
    (
        "KASP-STD-1D",
        "https://www.lazada.vn/products/pdp-i2394588391.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/pdp-i2652284752.html",
    ),
    (
        "AKKO-5075B",
        "https://www.lazada.vn/products/pdp-i2820620933.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/pdp-i2952520552.html",
    ),
    (
        "TPLINK-AX53",
        "https://www.lazada.vn/products/pdp-i3229537249.html",
    ),
    (
        "KASP-PLUS-1D",
        "https://www.lazada.vn/products/phan-mem-diet-virus-kaspersky-standard-5-thiet-binam-hang-chinh-hang-i2499296331.html",
    ),
    (
        "KASP-STD-1D",
        "https://www.lazada.vn/products/phan-mem-diet-virus-kaspersky-standard-i2498024157.html",
    ),
    (
        "BASEUS-BIPOW-20K",
        "https://www.lazada.vn/products/pin-sc-d-phng-15w20w-baseus-bipow-digital-display-power-bank-dung-lng-10000mah-20000-mah30000-mah-i1835389963.html",
    ),
    (
        "ANKER-ZOLO-10K",
        "https://www.lazada.vn/products/sac-du-phong-anker-zolo-a110j-10000mah-chuan-ccc-trung-quoc-sac-nhanh-30w-len-toi-3000-chu-ky-sac-i13401749933.html",
    ),
    (
        "ANKER-312-20W",
        "https://www.lazada.vn/products/sc-nhanh-anker-312-20w--a2678--hng-chnh-hng-i2505327413.html",
    ),
    (
        "UGR-GAN-65W",
        "https://www.lazada.vn/products/sc-ugreen-nexode-65w-usb-c-gan-cd244-i2761853043.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/tai-nghe-chng-n-sony-whch720n--chnh-hng-dgw--pin-50h--kt-ni-a-im--bo-hnh-12-thng-i13463445303.html",
    ),
    (
        "ASUS-IMPACT3",
        "https://www.lazada.vn/products/chut-chi-game-c-dy-asus-rog-strix-impact-iii-usb-rgb-en-hng-chnh-hng-i2669280839.html",
    ),
    (
        "LOGI-G502H",
        "https://www.lazada.vn/products/chut-game-hiu-sut-cao-logitech-g502-hero-cm-bin-hero-25k-rgb-lightsync-11-nt-lp-trnh-iu-chnh-trng-lng-pc-i280062489.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/chut-gaming-asus-rog-strix-impact-iii-hng-chnh-hng-bo-hnh-24-thng-i2896972464.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/hub-usb-c-ugreen-voi-hdmi-4k-bo-chuyen-doi-da-cong-type-c-5-trong-1-giao-hang-nguon-100w-dock-thunderbolt-3-voi-3-cong-usb-cao-cap-i2803361335.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/pdp-i13500533176.html",
    ),
    (
        "JBL-T520BT",
        "https://www.lazada.vn/products/pdp-i2423578053.html",
    ),
    (
        "CANDIDATE",
        "https://www.lazada.vn/products/samsung-990-pro-1tb-nvme-pcie-40-ban-heatsink-i13489902103-s117468162224.html",
    ),
    (
        "BASEUS-GAN5-65W",
        "https://www.lazada.vn/products/sc-nhanh-baseus-c-sc-nhanh-gan5-pro-65w-3-cng-i1731884150.html",
    ),
    (
        "SONY-XM5",
        "https://www.lazada.vn/products/tai-nghe-sony-wh1000xm5-hng-chnh-hng-i2400834141.html",
    ),
)

_JSON_STORE_SOURCES: tuple[tuple[str, str, str, str, int, str], ...] = (
    ("memoryzone.com.vn", "memoryzone_vn", "MemoryZone Official", "mz", 35, "alias"),
    ("xgear.net", "xgear_vn", "XGear Official", "xg", 25, "products"),
    ("playzone.vn", "playzone_vn", "PlayZone Official", "pz", 20, "products"),
    ("apshop.vn", "apshop_vn", "APShop Gaming Gear", "ap", 20, "products"),
    ("anker.vn", "anker_vn", "Anker Vietnam Official", "ank", 12, "products"),
    ("baseus.vn", "baseus_vn", "Baseus Vietnam Official", "bs", 15, "products"),
    ("tinhocngoisao.com", "tinhocngoisao_vn", "Tin Học Ngôi Sao", "thns", 25, "products"),
    ("tncstore.vn", "tncstore_vn", "TNC Store Official", "tnc", 20, "products"),
    ("soigear.vn", "soigear_vn", "Sói Gear Official", "sg", 20, "products"),
    ("maytinhbienhoa.vn", "maytinhbienhoa_vn", "Máy Tính Biên Hòa", "mtbh", 20, "products"),
    ("maytinhvietphong.vn", "maytinhvietphong_vn", "Máy Tính Việt Phong", "mtvp", 20, "products"),
    ("vitinhhoanglong.com", "vitinhhoanglong_vn", "Vi Tính Hoàng Long", "vthl", 20, "products"),
    ("hangchinhhieu.vn", "hangchinhhieu_vn", "Hàng Chính Hiệu", "hch", 20, "products"),
    ("chube.vn", "chube_vn", "Chú Bé Shop", "cb", 15, "products"),
    ("khanhlong.com", "khanhlong_vn", "Khánh Long Digital", "kl", 15, "products"),
    ("broshop.vn", "broshop_vn", "BroShop Official", "bro", 15, "products"),
    ("mistore.com.vn", "mistore_vn", "Mi Store Vietnam", "mi", 15, "products"),
    ("cuahangtcs.com", "cuahangtcs_vn", "Cửa Hàng TCS", "tcs", 15, "products"),
    ("hotgear.vn", "hotgear_vn", "HotGear Official", "hg", 15, "products"),
    ("techspace.vn", "techspace_vn", "TechSpace Vietnam", "ts", 15, "products"),
)

_WOOCOMMERCE_STORE_SOURCES: tuple[tuple[str, str, str, str, int], ...] = (
    ("ugreen.vn", "ugreen_vn", "UGREEN Vietnam Official", "ugr", 10),
    ("vietgear.vn", "vietgear_vn", "VietGear Official", "vg", 10),
    ("mechkey.vn", "mechkey_vn", "MechKey Shop", "mk", 10),
    ("owlgaming.vn", "owlgaming_vn", "OwlGaming Official", "owl", 10),
    ("pcngon.vn", "pcngon_vn", "PC Ngon Official", "pcn", 10),
)

_CELLPHONES_CATEGORIES: tuple[tuple[str, int], ...] = (
    ("664", 6),   # Chuột máy tính
    ("665", 6),   # Bàn phím
    ("106", 8),   # Tai nghe
    ("243", 6),   # Loa
    ("122", 6),   # Pin dự phòng
    ("114", 6),   # Sạc - Cáp
    ("109", 5),   # Thẻ nhớ, USB
    ("924", 6),   # Ổ cứng SSD/HDD
    ("676", 5),   # Thiết bị mạng / Router
    ("363", 5),   # Camera
    ("610", 5),   # Đồng hồ / Vòng đeo tay
    ("44", 6),    # Phụ kiện máy tính - laptop / Hub / Giá đỡ
)


def _make_client() -> httpx.Client:
    return httpx.Client(
        timeout=httpx.Timeout(8.0, connect=4.0),
        follow_redirects=True,
        verify=False,
        headers={
            "User-Agent": UA,
            "Accept-Language": "vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7",
        },
    )


def _parse_vnd(raw: Any) -> int | None:
    if raw is None:
        return None
    if isinstance(raw, int | float):
        val = int(round(float(raw)))
        return val if val > 0 else None
    text = str(raw).strip()
    if not text:
        return None
    if re.fullmatch(r"\d+\.\d{1,2}", text):
        val = int(round(float(text)))
        return val if val > 0 else None
    digits = re.sub(r"[^\d]", "", text)
    if not digits:
        return None
    val = int(digits)
    return val if val > 0 else None


def _parse_sold_text(raw: str) -> int | None:
    text = raw.strip().lower().replace(",", ".")
    m = re.search(r"([0-9]+(?:\.[0-9]+)?)\s*([kmb])?", text)
    if not m:
        return None
    val = float(m.group(1))
    suffix = m.group(2)
    if suffix == "k":
        val *= 1000
    elif suffix == "m":
        val *= 1_000_000
    return int(round(val))


def _crawl_tiki_keyword(
    client: httpx.Client,
    keyword: str,
    *,
    limit: int = 20,
    page: int = 1,
) -> list[dict[str, Any]]:
    try:
        r = client.get(
            "https://tiki.vn/api/v2/products",
            params={"q": keyword, "limit": limit, "page": page},
            headers={"Accept": "application/json"},
        )
        if r.status_code != 200:
            return []
        items = r.json().get("data", [])
    except Exception:
        return []

    out: list[dict[str, Any]] = []
    now_iso = datetime.now(UTC).isoformat()
    for p in items:
        if not isinstance(p, dict) or not p.get("id"):
            continue
        eff = _parse_vnd(p.get("price"))
        if not eff or eff < 20000:
            continue
        orig = _parse_vnd(p.get("original_price") or p.get("list_price")) or eff
        url_path = str(p.get("url_path") or "").lstrip("/")
        source_url = (
            f"https://tiki.vn/{url_path}" if url_path else f"https://tiki.vn/p{p['id']}.html"
        )
        seller = p.get("seller_name") or (
            p.get("seller", {}).get("name") if isinstance(p.get("seller"), dict) else None
        )
        sold = None
        if isinstance(p.get("quantity_sold"), dict):
            sold = p["quantity_sold"].get("value")
        elif isinstance(p.get("quantity_sold"), int):
            sold = p["quantity_sold"]
        rating_raw = p.get("rating_average")
        rating = round(float(rating_raw), 2) if rating_raw and float(rating_raw) > 0 else None
        out.append(
            {
                "marketplace_code": "TIKI",
                "external_item_id": f"tiki-{p['id']}",
                "raw_title": str(p.get("name") or "")[:450],
                "brand": str(p.get("brand_name") or "").strip() or None,
                "competitor_name": str(seller or "Tiki Marketplace")[:140],
                "source_type": "API",
                "source_name": "tiki_open_api",
                "source_url": source_url[:490],
                "listed_price": max(orig, eff),
                "effective_price": eff,
                "sold_count": int(sold) if sold is not None else None,
                "rating": rating,
                "observed_at": now_iso,
                "history": [{"date": now_iso[:10], "price": eff}],
            }
        )
    return out


def _crawl_shopee_via_lichsugia_keyword(
    client: httpx.Client,
    keyword: str,
    *,
    max_items: int = 8,
) -> list[dict[str, Any]]:
    try:
        r_sim = client.post(
            "https://lichsugia.com/api/similar-products.php",
            data={"title": keyword, "itemid": "1"},
            headers={
                "X-Requested-With": "XMLHttpRequest",
                "Referer": "https://lichsugia.com/",
            },
        )
        if r_sim.status_code != 200 or not r_sim.text:
            return []
    except Exception:
        return []

    soup = BeautifulSoup(r_sim.text, "html.parser")
    cards: list[dict[str, Any]] = []
    seen_ids: set[tuple[str, str]] = set()
    for a in soup.select('a[href*="/s/shopee-"]'):
        href = str(a.get("href") or "")
        m = re.search(r"/s/shopee-(\d+)\.(\d+)", href)
        if not m:
            continue
        pair = (m.group(1), m.group(2))
        if pair in seen_ids:
            continue
        seen_ids.add(pair)
        title_el = a.select_one("div.small.mb-1")
        img_el = a.select_one("img")
        price_el = a.select_one("div.font-weight-bold")
        sold_el = a.select_one("div.text-muted.small")
        title = (
            (title_el.get_text(" ", strip=True) if title_el else "")
            or (str(img_el.get("alt") or "") if img_el else "")
        ).strip()
        card_price = _parse_vnd(price_el.get_text(strip=True)) if price_el else None
        card_sold = _parse_sold_text(sold_el.get_text(" ", strip=True)) if sold_el else None
        cards.append(
            {
                "shop_id": pair[0],
                "item_id": pair[1],
                "title": title,
                "price": card_price,
                "sold": card_sold,
            }
        )

    out: list[dict[str, Any]] = []
    now_iso = datetime.now(UTC).isoformat()
    for card in cards[:max_items]:
        shop_id = card["shop_id"]
        item_id = card["item_id"]
        hist_by_date: dict[str, int] = {}
        eff = card["price"]
        orig = eff
        title = card["title"]
        sold = card["sold"]
        rating: float | None = None
        shop_name = f"Shopee #{shop_id}"
        product_link = f"https://shopee.vn/product/{shop_id}/{item_id}"

        # Try lichsugia.net JSON first for shop metadata + sold/rating + full history
        try:
            r_net = client.get(
                f"https://lichsugia.net/backend-api/api/public/products/platform/{shop_id}/{item_id}"
            )
            if r_net.status_code == 200:
                d = r_net.json()
                eff = _parse_vnd(d.get("price")) or eff
                orig = _parse_vnd(d.get("price_before_discount")) or orig or eff
                title = str(d.get("name") or title).strip()
                sold = int(d["sold"]) if d.get("sold") is not None else sold
                r_raw = d.get("rating_avg")
                if r_raw and float(r_raw) > 0:
                    rating = min(5.0, round(float(r_raw), 2))
                shop_name = str(d.get("shop_name") or "").strip() or (
                    f"Shopee Mall #{shop_id}" if d.get("is_mall_shop") else shop_name
                )
                product_link = str(d.get("product_link") or product_link)
                for pt in d.get("price_history") or []:
                    if isinstance(pt, dict):
                        dt_str = str(pt.get("date") or "")[:10]
                        pv = _parse_vnd(pt.get("price"))
                        if len(dt_str) == 10 and pv and pv >= 10000:
                            hist_by_date[dt_str] = pv
        except Exception:
            pass

        # Fallback or enrich history via lichsugia.com chart API (works even when .net is 404)
        if len(hist_by_date) < 3 and eff:
            try:
                r_com = client.post(
                    "https://lichsugia.com/api/price-history.php",
                    data={
                        "_saToken": "",
                        "tp": "history",
                        "history_action": "list_chart",
                        "filter[days]": "180",
                        "filter[domain]": "shopee",
                        "filter[sp_id]": f"{shop_id}.{item_id}",
                        "filter[title]": title,
                        "filter[price]": str(eff),
                        "filter[original_price]": str(orig or eff),
                    },
                    headers={
                        "X-Requested-With": "XMLHttpRequest",
                        "Referer": "https://lichsugia.com/",
                    },
                )
                if r_com.status_code == 200 and r_com.text:
                    cj = r_com.json()
                    chart = cj.get("data", {}).get("data", {})
                    labels = chart.get("labels") or []
                    ds = chart.get("datasets") or []
                    prices = ds[0].get("data", []) if ds and isinstance(ds[0], dict) else []
                    for dt_lbl, val in zip(labels, prices, strict=False):
                        dt_str = str(dt_lbl)[:10]
                        pv = _parse_vnd(val)
                        if len(dt_str) == 10 and pv and pv >= 10000:
                            hist_by_date[dt_str] = pv
                    statis = cj.get("statis") or {}
                    stat_max = _parse_vnd(statis.get("max"))
                    if stat_max and (orig is None or stat_max > orig):
                        orig = stat_max
            except Exception:
                pass

        if not title or not eff or eff < 20000:
            continue
        hist_by_date.setdefault(now_iso[:10], eff)
        hist_list = [{"date": dt, "price": pr} for dt, pr in sorted(hist_by_date.items())]
        out.append(
            {
                "marketplace_code": "SHOPEE",
                "external_item_id": f"{shop_id}.{item_id}",
                "raw_title": title[:450],
                "brand": None,
                "competitor_name": shop_name[:140],
                "source_type": "API",
                "source_name": "lichsugia",
                "source_url": product_link[:490],
                "listed_price": max(orig or eff, eff),
                "effective_price": eff,
                "sold_count": sold,
                "rating": rating,
                "observed_at": now_iso,
                "history": hist_list,
            }
        )
        time.sleep(0.05)
    return out


def _crawl_json_store_catalog(
    client: httpx.Client,
    domain: str,
    source_name: str,
    competitor_name: str,
    id_prefix: str,
    *,
    max_pages: int = 20,
    url_mode: str = "products",
) -> list[dict[str, Any]]:
    """Crawl public Shopify/Haravan/Bizweb `/collections/all/products.json` catalogs."""
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    now_iso = datetime.now(UTC).isoformat()
    for page in range(1, max_pages + 1):
        try:
            r = client.get(
                f"https://{domain}/collections/all/products.json",
                params={"limit": 50, "page": page},
                headers={"Accept": "application/json"},
            )
            if r.status_code != 200:
                break
            products = r.json().get("products", [])
        except Exception:
            break
        if not products:
            break
        added_on_page = 0
        for p in products:
            if not isinstance(p, dict):
                continue
            title = str(p.get("name") or p.get("title") or "").strip()
            variants = p.get("variants") or []
            v0 = variants[0] if variants and isinstance(variants[0], dict) else {}
            eff = _parse_vnd(v0.get("price") if v0 else p.get("price"))
            if not title or not eff or eff < 20000:
                continue
            ext_id = f"{id_prefix}-{p.get('id') or normalize_name(title)[:40]}"[:110]
            if ext_id in seen_ids:
                continue
            seen_ids.add(ext_id)
            orig = (
                _parse_vnd(
                    (v0.get("compare_at_price") if v0 else None)
                    or p.get("compare_at_price_max")
                    or p.get("compare_at_price")
                )
                or eff
            )
            slug = str(p.get("alias") or p.get("handle") or "").lstrip("/")
            if url_mode == "products" and p.get("handle"):
                full_url = f"https://{domain}/products/{str(p['handle']).lstrip('/')}"
            elif slug:
                full_url = f"https://{domain}/{slug}"
            else:
                full_url = f"https://{domain}"
            brand_raw = str(p.get("vendor") or "").strip()
            brand = brand_raw if brand_raw and brand_raw.casefold() != "khác" else None
            out.append(
                {
                    "marketplace_code": "WEBSITE",
                    "external_item_id": ext_id,
                    "raw_title": title[:450],
                    "brand": brand,
                    "competitor_name": competitor_name,
                    "source_type": "API",
                    "source_name": source_name,
                    "source_url": full_url[:490],
                    "listed_price": max(orig, eff),
                    "effective_price": eff,
                    "sold_count": None,
                    "rating": None,
                    "observed_at": now_iso,
                    "history": [{"date": now_iso[:10], "price": eff}],
                }
            )
            added_on_page += 1
        if added_on_page == 0:
            break
        time.sleep(0.06)
    return out


def _crawl_woocommerce_store(
    client: httpx.Client,
    domain: str,
    source_name: str,
    competitor_name: str,
    id_prefix: str,
    *,
    max_pages: int = 10,
) -> list[dict[str, Any]]:
    """Crawl public WooCommerce Store API (`/wp-json/wc/store/v1/products`) catalogs."""
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    now_iso = datetime.now(UTC).isoformat()
    for page in range(1, max_pages + 1):
        try:
            r = client.get(
                f"https://{domain}/wp-json/wc/store/v1/products",
                params={"per_page": 100, "page": page},
                headers={"Accept": "application/json"},
            )
            if r.status_code != 200:
                break
            products = r.json()
            if not isinstance(products, list) or not products:
                break
        except Exception:
            break

        added_on_page = 0
        for p in products:
            if not isinstance(p, dict) or not p.get("id"):
                continue
            title = str(p.get("name") or "").strip()
            prices = p.get("prices") or {}
            minor = int(prices.get("currency_minor_unit") or 0)
            scale = 10**minor if minor > 0 else 1
            eff_raw = _parse_vnd(prices.get("sale_price") or prices.get("price"))
            orig_raw = _parse_vnd(prices.get("regular_price") or prices.get("price"))
            eff = eff_raw // scale if (eff_raw and scale > 1) else eff_raw
            orig = (orig_raw // scale if (orig_raw and scale > 1) else orig_raw) or eff
            if not title or not eff or eff < 20000:
                continue
            ext_id = f"{id_prefix}-{p['id']}"[:110]
            if ext_id in seen_ids:
                continue
            seen_ids.add(ext_id)
            brands = p.get("brands")
            brand = None
            if isinstance(brands, list) and brands and isinstance(brands[0], dict):
                brand = str(brands[0].get("name") or "").strip() or None
            rating_raw = p.get("average_rating")
            try:
                rating_val = float(rating_raw) if rating_raw else 0.0
            except (TypeError, ValueError):
                rating_val = 0.0
            rating = min(5.0, round(rating_val, 2)) if rating_val > 0 else None
            full_url = str(p.get("permalink") or f"https://{domain}").strip()
            out.append(
                {
                    "marketplace_code": "WEBSITE",
                    "external_item_id": ext_id,
                    "raw_title": title[:450],
                    "brand": brand,
                    "competitor_name": competitor_name,
                    "source_type": "API",
                    "source_name": source_name,
                    "source_url": full_url[:490],
                    "listed_price": max(orig, eff),
                    "effective_price": eff,
                    "sold_count": None,
                    "rating": rating,
                    "observed_at": now_iso,
                    "history": [{"date": now_iso[:10], "price": eff}],
                }
            )
            added_on_page += 1
        if len(products) < 100 or added_on_page == 0:
            break
        time.sleep(0.08)
    return out


def _crawl_cellphones_category(
    client: httpx.Client,
    category_id: str,
    *,
    max_pages: int = 6,
) -> list[dict[str, Any]]:
    """Crawl CellphoneS official catalog categories via public GraphQL v2 API."""
    out: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    now_iso = datetime.now(UTC).isoformat()
    for page in range(1, max_pages + 1):
        query = (
            "query { products(filter: { static: { categories: "
            f'["{category_id}"], province_id: 30 '
            "} }, page: "
            f"{page}, size: 50) {{ general {{ product_id name sku url_path manufacturer }} "
            "filterable { price special_price } } }"
        )
        try:
            r = client.post(
                "https://api.cellphones.com.vn/v2/graphql/query",
                json={"query": query},
                headers={
                    "Content-Type": "application/json",
                    "Origin": "https://cellphones.com.vn",
                    "Referer": "https://cellphones.com.vn/",
                },
            )
            if r.status_code != 200:
                break
            prods = (r.json().get("data") or {}).get("products") or []
            if not prods:
                break
        except Exception:
            break

        added_on_page = 0
        for p in prods:
            if not isinstance(p, dict):
                continue
            gen = p.get("general") or {}
            filt = p.get("filterable") or {}
            pid = gen.get("product_id")
            title = str(gen.get("name") or "").strip()
            listed = _parse_vnd(filt.get("price"))
            special = _parse_vnd(filt.get("special_price"))
            eff = special if (special and special >= 20000) else listed
            if not pid or not title or not eff or eff < 20000:
                continue
            orig = max(listed or eff, eff)
            ext_id = f"cps-{pid}"[:110]
            if ext_id in seen_ids:
                continue
            seen_ids.add(ext_id)
            url_path = str(gen.get("url_path") or "").lstrip("/")
            source_url = (
                f"https://cellphones.com.vn/{url_path}"
                if url_path
                else "https://cellphones.com.vn"
            )
            brand = str(gen.get("manufacturer") or "").strip() or None
            out.append(
                {
                    "marketplace_code": "WEBSITE",
                    "external_item_id": ext_id,
                    "raw_title": title[:450],
                    "brand": brand,
                    "competitor_name": "CellphoneS Official",
                    "source_type": "API",
                    "source_name": "cellphones_vn",
                    "source_url": source_url[:490],
                    "listed_price": orig,
                    "effective_price": eff,
                    "sold_count": None,
                    "rating": None,
                    "observed_at": now_iso,
                    "history": [{"date": now_iso[:10], "price": eff}],
                }
            )
            added_on_page += 1
        if len(prods) < 50 or added_on_page == 0:
            break
        time.sleep(0.08)
    return out


def _crawl_teko_keyword(
    client: httpx.Client,
    keyword: str,
    *,
    terminal_code: str = "phongvu",
    id_prefix: str = "pv",
    source_name: str = "phongvu_vn",
    default_competitor: str = "Phong Vũ Official",
    base_url: str = "https://phongvu.vn",
    page_size: int = 40,
) -> list[dict[str, Any]]:
    """Crawl Teko Discovery retail terminals (Phong Vũ / VNShop) by keyword."""
    try:
        r = client.post(
            "https://discovery.tekoapis.com/api/v1/search",
            json={
                "terminalCode": terminal_code,
                "query": keyword,
                "page": 1,
                "pageSize": page_size,
            },
            headers={"Accept": "application/json"},
        )
        if r.status_code != 200:
            return []
        prods = r.json().get("result", {}).get("products", [])
    except Exception:
        return []

    out: list[dict[str, Any]] = []
    now_iso = datetime.now(UTC).isoformat()
    for entry in prods:
        if not isinstance(entry, dict):
            continue
        pinfo = entry.get("productInfo") or {}
        sku_id = pinfo.get("sku") or pinfo.get("skuId")
        title = str(pinfo.get("name") or "").strip()
        prices = entry.get("prices") or []
        p0 = prices[0] if prices and isinstance(prices[0], dict) else {}
        eff = _parse_vnd(p0.get("latestPrice") or p0.get("sellPrice") or p0.get("terminalPrice"))
        if not sku_id or not title or not eff or eff < 20000:
            continue
        orig = _parse_vnd(p0.get("supplierRetailPrice")) or eff
        brand_obj = pinfo.get("brand")
        brand = (
            str(brand_obj.get("name") or "").strip() or None
            if isinstance(brand_obj, dict)
            else None
        )
        seller_obj = pinfo.get("seller")
        comp_name = default_competitor
        if isinstance(seller_obj, dict):
            comp_name = (
                str(seller_obj.get("displayName") or seller_obj.get("name") or "").strip()
                or default_competitor
            )
        canonical = str(pinfo.get("canonical") or pinfo.get("slug") or "").lstrip("/")
        source_url = f"{base_url}/{canonical}" if canonical else base_url
        avg_rating = entry.get("averageRating")
        rating = (
            min(5.0, round(float(avg_rating), 2))
            if avg_rating and float(avg_rating) > 0
            else None
        )
        out.append(
            {
                "marketplace_code": "WEBSITE",
                "external_item_id": f"{id_prefix}-{sku_id}"[:110],
                "raw_title": title[:450],
                "brand": brand,
                "competitor_name": comp_name[:140],
                "source_type": "API",
                "source_name": source_name,
                "source_url": source_url[:490],
                "listed_price": max(orig, eff),
                "effective_price": eff,
                "sold_count": None,
                "rating": rating,
                "observed_at": now_iso,
                "history": [{"date": now_iso[:10], "price": eff}],
            }
        )
    return out


def _crawl_phongvu_keyword(
    client: httpx.Client,
    keyword: str,
    *,
    page_size: int = 20,
) -> list[dict[str, Any]]:
    """Crawl Phong Vũ public catalog search via Teko Discovery API."""
    return _crawl_teko_keyword(
        client,
        keyword,
        terminal_code="phongvu",
        id_prefix="pv",
        source_name="phongvu_vn",
        default_competitor="Phong Vũ Official",
        base_url="https://phongvu.vn",
        page_size=page_size,
    )


def _crawl_lazada_live(client: httpx.Client) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    now_iso = datetime.now(UTC).isoformat()
    consecutive_empty = 0
    for idx, (_, url) in enumerate(_LAZADA_URLS):
        try:
            res = crawl_lazada_direct_pdp(client, url)
            eff = _parse_vnd(res.get("price_vnd"))
            if (not eff or not res.get("name")) and out:
                time.sleep(0.8)
                res = crawl_lazada_direct_pdp(client, url)
                eff = _parse_vnd(res.get("price_vnd"))
            if not eff or not res.get("name"):
                consecutive_empty += 1
                # Bail early if Lazada returns anti-bot pages on initial probes
                if idx <= 2 and consecutive_empty >= 2 and not out:
                    break
                continue
            consecutive_empty = 0
            out.append(
                {
                    "marketplace_code": "LAZADA",
                    "external_item_id": f"laz-{res.get('item_id') or abs(hash(url))}",
                    "raw_title": str(res["name"])[:450],
                    "brand": str(res.get("brand") or "").strip() or None,
                    "competitor_name": f"Lazada Seller {res.get('seller_id') or 'Mall'}",
                    "source_type": "PUBLIC_PAGE",
                    "source_name": "lazada_direct_pdp",
                    "source_url": str(res.get("url") or url)[:490],
                    "listed_price": eff,
                    "effective_price": eff,
                    "sold_count": None,
                    "rating": None,
                    "observed_at": now_iso,
                    "history": [{"date": now_iso[:10], "price": eff}],
                }
            )
            time.sleep(0.35)
        except Exception:
            consecutive_empty += 1
            if idx <= 2 and consecutive_empty >= 2 and not out:
                break
            continue
    return out


def _include_verified_poc_samples() -> list[dict[str, Any]]:
    if not SAMPLE_PATH.exists():
        return []
    payload = json.loads(SAMPLE_PATH.read_text(encoding="utf-8"))
    now_iso = datetime.now(UTC).isoformat()
    items: list[dict[str, Any]] = []

    for row in payload.get("shopee_via_history_apis", []):
        eff = _parse_vnd(row.get("price_vnd"))
        if not eff:
            continue
        orig = _parse_vnd(row.get("original_price_vnd")) or eff
        hist_pts: dict[str, int] = {}
        for pt in row.get("history_sample_first_3", []) + row.get("history_sample_last_3", []):
            dt = str(pt.get("date") or "")[:10]
            pv = _parse_vnd(pt.get("price"))
            if len(dt) == 10 and pv:
                hist_pts[dt] = pv
        hist_pts.setdefault(now_iso[:10], eff)
        items.append(
            {
                "marketplace_code": "SHOPEE",
                "external_item_id": f"{row['shop_id']}.{row['item_id']}",
                "raw_title": str(row.get("name") or "")[:450],
                "brand": None,
                "competitor_name": (
                    "Logitech Official Shop"
                    if row.get("is_mall_shop")
                    else f"Shopee #{row['shop_id']}"
                ),
                "source_type": "API",
                "source_name": "lichsugia_poc",
                "source_url": str(row.get("product_url") or "")[:490],
                "listed_price": max(orig, eff),
                "effective_price": eff,
                "sold_count": row.get("sold"),
                "rating": row.get("rating_avg"),
                "observed_at": now_iso,
                "history": [{"date": k, "price": v} for k, v in sorted(hist_pts.items())],
            }
        )

    giare = payload.get("giarevn_chart_sample")
    if isinstance(giare, dict) and giare.get("prices"):
        hist_pts = {}
        for lbl, val in zip(giare.get("labels", []), giare.get("prices", []), strict=False):
            parts = str(lbl).strip().split("/")
            if len(parts) == 3:
                dt = f"{parts[2]}-{parts[1].zfill(2)}-{parts[0].zfill(2)}"
                pv = _parse_vnd(val)
                if pv:
                    hist_pts[dt] = pv
        if hist_pts:
            latest_p = list(hist_pts.values())[-1]
            items.append(
                {
                    "marketplace_code": "SHOPEE",
                    "external_item_id": "giarevn-1592328943",
                    "raw_title": "Chuột không dây Logitech M220 Silent",
                    "brand": "Logitech",
                    "competitor_name": "Logitech Official Shop",
                    "source_type": "API",
                    "source_name": "giarevn",
                    "source_url": str(giare.get("target_url") or "")[:490],
                    "listed_price": 450000,
                    "effective_price": latest_p,
                    "sold_count": 70000,
                    "rating": 4.95,
                    "observed_at": now_iso,
                    "history": [{"date": k, "price": v} for k, v in sorted(hist_pts.items())],
                }
            )
    return items


def _is_likely_accessory(title_norm: str, erp_cat: str, model_norm: str, sku: str = "") -> bool:
    if sku == "BASEUS-STAND":
        if any(bad in title_norm for bad in ("dien thoai", "o to", "xe hoi", "taplo")):
            return True
        if any(ok in title_norm for ok in ("laptop", "macbook", "notebook")):
            return False
    if erp_cat == "POWER" and any(tok in title_norm for tok in ("cap", "day", "sac")):
        return False
    if any(bad in title_norm and bad not in model_norm for bad in _ACCESSORY_REJECT_TOKENS):
        return True
    return not title_norm.startswith(("ban phim", "bo ban phim")) and any(
        tok in title_norm and tok not in model_norm for tok in _SPEC_OR_ACCESSORY_TOKENS
    )


def _match_observation_to_sku(obs: dict[str, Any]) -> tuple[str | None, str, float, str | None]:
    """Match a real competitor listing against the 65 internal SKUs cleanly."""
    title_norm = normalize_name(obs["raw_title"])
    brand_norm = normalize_name(obs.get("brand") or "")
    eff_price = float(obs["effective_price"])

    best_sku: str | None = None
    best_score = 0.0
    best_model: str | None = None

    for item in _SKU_MATCH_PREP:
        sku = item["sku"]
        brand_erp_norm = item["brand_erp_norm"]
        brand_matches_alias = sku == "TPLINK-C210" and brand_norm == "tapo"
        if (
            brand_norm
            and brand_norm != brand_erp_norm
            and brand_erp_norm not in brand_norm
            and not brand_matches_alias
        ):
            continue
        brand_in_title = bool(item["brand_re"].search(title_norm))
        tapo_in_title = sku == "TPLINK-C210" and bool(_TAPO_WORD_RE.search(title_norm))
        brand_present = (
            brand_in_title
            or brand_norm == brand_erp_norm
            or brand_matches_alias
            or tapo_in_title
        )
        if not brand_present:
            other_brand_in_title = any(
                b != brand_erp_norm and pat.search(title_norm)
                for b, pat in _BRAND_WORD_PATTERNS.items()
            )
            if other_brand_in_title:
                continue
        if _is_likely_accessory(title_norm, item["cat"], item["model_norm"], sku=sku):
            continue

        ratio = eff_price / item["ref_price"]
        if not (0.35 <= ratio <= 2.35):
            continue

        token_res = item["token_res"]
        compact_re = item["compact_re"]
        exact_model = bool(
            token_res
            and (
                all(pat.search(title_norm) for pat in token_res)
                or (compact_re is not None and compact_re.search(title_norm))
            )
        )
        alias_hit = any(alias in title_norm for alias in item["aliases"])
        sim = _similarity_norm(item["name_norm"], title_norm)
        bonus = (
            24.0
            if (exact_model or alias_hit) and brand_present
            else (8.0 if exact_model else 0.0)
        )
        score = min(99.0, sim + bonus)

        if score > best_score and ((exact_model or alias_hit) and brand_present or sim >= 84.0):
            best_score = score
            best_sku = sku
            best_model = item["model"]

    if best_sku is not None and best_score >= 78.0:
        return best_sku, "AUTO_MATCHED", round(best_score / 100.0, 2), best_model
    if best_sku is not None and best_score >= 66.0:
        return None, "NEEDS_REVIEW", round(best_score / 100.0, 2), best_model
    return None, "REJECTED", round(max(0.30, best_score / 100.0), 2), None


def _load_existing_snapshot_items() -> list[dict[str, Any]]:
    """Load existing snapshot items so extension captures and throttled MPs are preserved."""
    if not OUT_PATH.exists():
        return []
    try:
        with gzip.open(OUT_PATH, "rt", encoding="utf-8") as fh:
            bundle = json.load(fh)
        return list(bundle.get("items", []))
    except Exception:
        return []


def crawl_all_real_market_data(*, lazada_only: bool = False) -> dict[str, Any]:
    """Crawl live sources across all 65 SKUs + broad tech catalogs, dedup, and match."""
    existing_snapshot_items = _load_existing_snapshot_items()
    raw_items: list[dict[str, Any]] = []

    with _make_client() as client:
        raw_items.extend(_crawl_lazada_live(client))

    if not lazada_only:
        raw_items.extend(_include_verified_poc_samples())

        # Parallel multi-store official VN retail catalogs (MemoryZone, XGear, PlayZone, etc.)
        def _run_store_crawl(cfg: tuple[str, str, str, str, int, str]) -> list[dict[str, Any]]:
            domain, src_name, comp_name, prefix, max_pg, u_mode = cfg
            with _make_client() as c:
                return _crawl_json_store_catalog(
                    c,
                    domain,
                    src_name,
                    comp_name,
                    prefix,
                    max_pages=max_pg,
                    url_mode=u_mode,
                )

        with ThreadPoolExecutor(max_workers=6) as pool:
            futs = [pool.submit(_run_store_crawl, cfg) for cfg in _JSON_STORE_SOURCES]
            for fut in as_completed(futs):
                raw_items.extend(fut.result())

        # Parallel WooCommerce Store API VN specialist gear stores
        def _run_wc_crawl(cfg: tuple[str, str, str, str, int]) -> list[dict[str, Any]]:
            domain, src_name, comp_name, prefix, max_pg = cfg
            with _make_client() as c:
                return _crawl_woocommerce_store(
                    c,
                    domain,
                    src_name,
                    comp_name,
                    prefix,
                    max_pages=max_pg,
                )

        with ThreadPoolExecutor(max_workers=4) as pool:
            wc_futs = [pool.submit(_run_wc_crawl, cfg) for cfg in _WOOCOMMERCE_STORE_SOURCES]
            for fut in as_completed(wc_futs):
                raw_items.extend(fut.result())

        # Parallel CellphoneS GraphQL v2 official categories
        def _run_cps_cat(cfg: tuple[str, int]) -> list[dict[str, Any]]:
            cid, max_pg = cfg
            with _make_client() as c:
                return _crawl_cellphones_category(c, cid, max_pages=max_pg)

        with ThreadPoolExecutor(max_workers=4) as pool:
            cps_futs = [pool.submit(_run_cps_cat, cfg) for cfg in _CELLPHONES_CATEGORIES]
            for fut in as_completed(cps_futs):
                raw_items.extend(fut.result())

        # Parallel Teko Discovery search across Phong Vũ & VNShop for 65 SKU keywords
        pv_keywords = [
            _SEARCH_KEYWORD_OVERRIDES.get(sku, f"{brand} {model}")
            for sku, _, brand, model, _, _, _, _, _, _ in SKUS_SEED
        ]

        def _run_teko_batch(kws: list[str]) -> list[dict[str, Any]]:
            collected: list[dict[str, Any]] = []
            with _make_client() as c:
                for kw in kws:
                    collected.extend(
                        _crawl_teko_keyword(
                            c,
                            kw,
                            terminal_code="phongvu",
                            id_prefix="pv",
                            source_name="phongvu_vn",
                            default_competitor="Phong Vũ Official",
                            base_url="https://phongvu.vn",
                            page_size=40,
                        )
                    )
                    collected.extend(
                        _crawl_teko_keyword(
                            c,
                            kw,
                            terminal_code="vnshop",
                            id_prefix="vns",
                            source_name="vnshop_teko",
                            default_competitor="VNShop Marketplace",
                            base_url="https://vnshop.vn",
                            page_size=40,
                        )
                    )
                    time.sleep(0.05)
            return collected

        pv_chunks = [pv_keywords[i::4] for i in range(4)]
        with ThreadPoolExecutor(max_workers=4) as pool:
            for fut in as_completed([pool.submit(_run_teko_batch, ch) for ch in pv_chunks]):
                raw_items.extend(fut.result())

        # Probe Tiki once; skip full Tiki fan-out if HTTP 403/throttled to avoid delay
        with _make_client() as client:
            tiki_probe = _crawl_tiki_keyword(client, "chuot logitech", limit=5, page=1)
        if tiki_probe:
            raw_items.extend(tiki_probe)
            tiki_queries: list[tuple[str, int, int]] = []
            for sku, _, brand, model, _, _, _, _, _, _ in SKUS_SEED:
                kw = _SEARCH_KEYWORD_OVERRIDES.get(sku, f"{brand} {model}")
                tiki_queries.append((kw, 15, 1))
            for q_extra, pages in _TIKI_EXTRA_QUERIES:
                for pg in range(1, pages + 1):
                    tiki_queries.append((q_extra, 35, pg))

            def _run_tiki_batch(batch: list[tuple[str, int, int]]) -> list[dict[str, Any]]:
                collected: list[dict[str, Any]] = []
                with _make_client() as c:
                    for q_str, lim, pg in batch:
                        collected.extend(_crawl_tiki_keyword(c, q_str, limit=lim, page=pg))
                        time.sleep(0.25)
                return collected

            chunks = [tiki_queries[i::2] for i in range(2)]
            with ThreadPoolExecutor(max_workers=2) as pool:
                for fut in as_completed([pool.submit(_run_tiki_batch, ch) for ch in chunks]):
                    raw_items.extend(fut.result())

        # LichSuGia (Shopee + multi-month price history) with gentle 2-worker throttling
        lsg_keywords = [
            _SEARCH_KEYWORD_OVERRIDES.get(sku, f"{brand} {model}")
            for sku, _, brand, model, _, _, _, _, _, _ in SKUS_SEED
        ]

        def _run_lsg_batch(kws: list[str]) -> list[dict[str, Any]]:
            collected: list[dict[str, Any]] = []
            with _make_client() as c:
                for kw in kws:
                    collected.extend(_crawl_shopee_via_lichsugia_keyword(c, kw, max_items=8))
                    time.sleep(0.15)
            return collected

        lsg_chunks = [lsg_keywords[i::2] for i in range(2)]
        with ThreadPoolExecutor(max_workers=2) as pool:
            for fut in as_completed([pool.submit(_run_lsg_batch, ch) for ch in lsg_chunks]):
                raw_items.extend(fut.result())

    # Seed dedup with ALL existing snapshot items so Extension, Tiki, Lazada, and past rows survive
    dedup: dict[tuple[str, str], dict[str, Any]] = {}
    for prev_item in existing_snapshot_items:
        key = (prev_item["marketplace_code"], prev_item["external_item_id"])
        dedup[key] = prev_item

    # Merge newly crawled live items onto dedup, unioning history & preserving richer Extension rows
    for item in raw_items:
        key = (item["marketplace_code"], item["external_item_id"])
        existing = dedup.get(key)
        if existing is None:
            dedup[key] = item
            continue
        hist_merged: dict[str, int] = {
            str(pt["date"]): int(pt["price"])
            for pt in existing.get("history", [])
            if pt.get("date") and pt.get("price")
        }
        for pt in item.get("history", []):
            if pt.get("date") and pt.get("price"):
                hist_merged[str(pt["date"])] = int(pt["price"])
        if existing.get("source_name") == "user_chrome_extension" and (
            item.get("source_name") != "user_chrome_extension"
        ):
            winner = existing
            fallback = item
        else:
            winner = item
            fallback = existing
        winner_sold = (
            winner.get("sold_count")
            if winner.get("sold_count") is not None
            else fallback.get("sold_count")
        )
        winner_rating = (
            winner.get("rating") if winner.get("rating") is not None else fallback.get("rating")
        )
        winner_shop_rating = (
            winner.get("shop_rating")
            if winner.get("shop_rating") is not None
            else fallback.get("shop_rating")
        )
        dedup[key] = {
            **winner,
            "sold_count": winner_sold,
            "rating": winner_rating,
            "shop_rating": winner_shop_rating,
            "history": [{"date": dt, "price": pr} for dt, pr in sorted(hist_merged.items())],
        }

    # Resolve SKU matches & compute real outlier / fake-sale flags
    enriched: list[dict[str, Any]] = []
    sku_prices: dict[str, list[int]] = {}
    for item in dedup.values():
        sku_code, match_status, confidence, model_code = _match_observation_to_sku(item)
        if (
            sku_code is None
            and item.get("source_name") == "user_chrome_extension"
            and item.get("sku_code")
        ):
            sku_code = item["sku_code"]
            match_status = item.get("match_status") or "AUTO_MATCHED"
            confidence = item.get("confidence") if item.get("confidence") is not None else 0.85
            model_code = item.get("extracted_model_code")
        listed = int(item["listed_price"])
        eff = int(item["effective_price"])
        fake_warn = listed >= eff * 2
        is_rejected = match_status == "REJECTED" and sku_code is None
        is_outlier = False if is_rejected else fake_warn
        if fake_warn and not is_rejected:
            verdict = "Cảnh báo giảm giá >= 50%"
        elif sku_code:
            verdict = "Khớp tự động dữ liệu thật"
        elif match_status == "NEEDS_REVIEW":
            verdict = "Cần duyệt ghép SKU thủ công"
        else:
            verdict = "Ngoài danh mục 65 SKU"
        row = {
            **item,
            "sku_code": sku_code,
            "extracted_model_code": model_code,
            "confidence": confidence,
            "match_status": match_status,
            "fake_sale_warning": fake_warn,
            "is_outlier": is_outlier,
            "verdict": verdict,
        }
        enriched.append(row)
        if sku_code:
            sku_prices.setdefault(sku_code, []).append(eff)

    for row in enriched:
        sku = row["sku_code"]
        if sku and len(sku_prices.get(sku, [])) >= 3:
            vals = sorted(sku_prices[sku])
            med = vals[len(vals) // 2]
            if row["effective_price"] < med * 0.55 or row["effective_price"] > med * 1.65:
                row["is_outlier"] = True
                if not row["fake_sale_warning"]:
                    row["verdict"] = "Ngoại lệ giá so với trung vị SKU"

    by_mp: dict[str, int] = {}
    total_history = 0
    matched_skus = set()
    for r in enriched:
        by_mp[r["marketplace_code"]] = by_mp.get(r["marketplace_code"], 0) + 1
        total_history += len(r.get("history", []))
        if r["sku_code"]:
            matched_skus.add(r["sku_code"])

    return {
        "crawled_at_utc": datetime.now(UTC).isoformat(),
        "total_listings": len(enriched),
        "total_history_points": total_history,
        "matched_sku_count": len(matched_skus),
        "by_marketplace": by_mp,
        "items": enriched,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Multi-platform real market crawler")
    parser.add_argument(
        "--lazada-only",
        action="store_true",
        help="Only crawl Lazada direct PDPs and merge into existing snapshot",
    )
    args = parser.parse_args(argv)
    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    bundle = crawl_all_real_market_data(lazada_only=args.lazada_only)
    raw_bytes = json.dumps(bundle, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with gzip.open(OUT_PATH, "wb", compresslevel=9) as fh:
        fh.write(raw_bytes)
    size_kb = OUT_PATH.stat().st_size / 1024.0
    print(
        f"Real market crawl saved -> {OUT_PATH.name} ({size_kb:.1f} KB): "
        f"listings={bundle['total_listings']}, "
        f"history_points={bundle['total_history_points']}, "
        f"matched_skus={bundle['matched_sku_count']}/65, "
        f"by_marketplace={bundle['by_marketplace']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
