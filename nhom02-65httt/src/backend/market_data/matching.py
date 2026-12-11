from __future__ import annotations

import re
import unicodedata
from difflib import SequenceMatcher

import pandas as pd

try:
    from rapidfuzz import fuzz
except ImportError:
    fuzz = None


NOISE_WORDS = {
    "chinh",
    "hang",
    "gia",
    "re",
    "cao",
    "cap",
    "new",
    "moi",
    "sale",
    "official",
    "store",
}

_KNOWN_BRANDS = (
    "attack shark",
    "royal kludge",
    "tp link",
    "steelseries",
    "logitech",
    "keychron",
    "kingston",
    "marshall",
    "samsung",
    "sandisk",
    "corsair",
    "hyperx",
    "leobog",
    "lingbao",
    "ugreen",
    "baseus",
    "xiaomi",
    "newmen",
    "fuhlen",
    "apple",
    "razer",
    "dareu",
    "anker",
    "ezviz",
    "rapoo",
    "ajazz",
    "akko",
    "sony",
    "asus",
    "imou",
    "tapo",
    "aula",
    "jbl",
    "msi",
    "wd",
)

_ACCESSORY_TOKENS = (
    "lot chuot",
    "pad chuot",
    "tam lot",
    "tui dung",
    "hop dung",
    "bao da",
    "vo boc",
    "op lung",
    "mieng dan",
    "day deo",
    "dem tai",
    "case ban phim",
    "kit ban phim",
    "bo keycap",
    "grip",
    "feet chuot",
    "skate chuot",
)

_SKU_MODEL_ALIASES: dict[str, tuple[str, ...]] = {
    "ASUS-IMPACT3": ("impact iii", "impact 3"),
    "BASEUS-STAND": (
        "do laptop",
        "do macbook",
        "chan de laptop",
        "de ke laptop",
        "do baseus cho laptop",
        "do baseus cho may tinh",
        "laptop stand",
        "laptop kickstand",
        "gia do laptop",
        "gia do baseus cho laptop",
    ),
    "LOGI-MXA3S": ("mx anywhere 3s",),
    "LOGI-MXM3S": ("mx master 3s",),
    "LOGI-MXKEYS-S": ("mx keys s",),
    "ANKER-312-20W": ("anker 312", "a2671"),
    "ANKER-NANO-65W": ("nano ii 65w", "nano 2 65w", "a2667"),
    "ANKER-PRIME-67W": ("prime 67w", "a2669"),
    "ANKER-C2C-100W": ("powerline iii 100w", "usb c 100w", "a8856"),
    "JBL-T520BT": ("520bt", "520 bt"),
    "SAMS-EVO-128": ("evo plus 128",),
    "KING-NV2-500": ("nv2 500", "nv2"),
    "MAR-EMB2": ("emberton ii", "emberton 2"),
}

# "switch"/"keycap" often appear inside keyboard titles, so only reject them when not a keyboard.
_SPEC_OR_ACCESSORY_TOKENS = ("keycap", "switch")


def normalize_name(value: str) -> str:
    value = str(value or "").casefold()
    value = value.replace("đ", "d")
    value = unicodedata.normalize("NFKD", value)
    value = "".join(char for char in value if not unicodedata.combining(char))
    value = re.sub(r"[^a-z0-9]+", " ", value)
    tokens = [t for t in value.split() if t not in NOISE_WORDS]
    return " ".join(tokens)


def _has_word(norm_text: str, token: str) -> bool:
    if not norm_text or not token:
        return False
    return bool(re.search(rf"(?:^|\s){re.escape(token)}(?=\s|$)", norm_text))


def extract_model(value: str) -> str:
    """Trích xuất mã model phổ biến."""
    text = str(value or "").upper()

    # AirPods: phân biệt AirPods 4, AirPods Pro 3, AirPods Max
    airpods = re.search(r"\bAIRPODS?\s*(PRO\s*)?(\d+)\b", text)
    if airpods:
        pro = "PRO" if airpods.group(1) else ""
        return f"AIRPODS{pro}{airpods.group(2)}"

    if re.search(r"\bAIRPODS?\s+MAX\b", text):
        return "AIRPODSMAX"

    patterns = [
        r"\b([A-Z]{1,5}[- ]?\d{2,}[A-Z0-9-]*)\b",
        r"\b([A-Z]{1,4}\d{1,4}[A-Z]{0,3})\b",
    ]
    for pattern in patterns:
        match = re.search(pattern, text)
        if match:
            return re.sub(r"[^A-Z0-9]", "", match.group(1))

    return ""


def similarity(a: str, b: str) -> float:
    a_norm = normalize_name(a)
    b_norm = normalize_name(b)

    if not a_norm or not b_norm:
        return 0.0

    if fuzz:
        return float(fuzz.token_set_ratio(a_norm, b_norm))

    return SequenceMatcher(None, a_norm, b_norm).ratio() * 100


def _check_explicit_model(
    erp_model_code: str,
    comp_norm: str,
    sku_code: str = "",
) -> tuple[bool, bool]:
    """Return `(has_explicit_model, explicit_model_hit)` for catalog `model_code`."""
    aliases = _SKU_MODEL_ALIASES.get(str(sku_code or "").upper(), ())
    if any(_has_word(comp_norm, al) or al in comp_norm for al in aliases):
        return True, True
    tokens = erp_model_code.split()
    if not tokens:
        return False, False
    all_words_hit = all(_has_word(comp_norm, tok) for tok in tokens)
    compact = "".join(tokens)
    compact_hit = len(compact) >= 4 and _has_word(comp_norm, compact)
    return True, (all_words_hit or compact_hit)


def _has_price_conflict(erp_product: dict, competitor_product: dict) -> bool:
    erp_raw = erp_product.get("current_price")
    comp_raw = competitor_product.get("price_vnd")
    if erp_raw is None or comp_raw is None:
        return False
    try:
        erp_price = float(erp_raw)
        comp_price = float(comp_raw)
    except (TypeError, ValueError):
        return False
    if erp_price <= 0 or comp_price <= 0:
        return False
    ratio = comp_price / erp_price
    return ratio < 0.30 or ratio > 2.60


def match_sku(erp_product: dict, competitor_product: dict) -> dict:
    """Resolve whether an observed competitor listing matches an internal ERP SKU."""
    erp_name = str(erp_product.get("name") or erp_product.get("title") or "")
    comp_name = str(
        competitor_product.get("title") or competitor_product.get("product_title") or ""
    )

    erp_norm = normalize_name(erp_name)
    comp_norm = normalize_name(comp_name)
    erp_brand = normalize_name(erp_product.get("brand") or "")
    comp_brand = normalize_name(competitor_product.get("brand") or "")
    erp_model_code = normalize_name(erp_product.get("model_code") or "")

    name_score = similarity(erp_name, comp_name)

    brand_known = bool(erp_brand and comp_brand)
    brand_in_title = bool(erp_brand and _has_word(comp_norm, erp_brand))
    brand_match_exact = bool(erp_brand and (comp_brand == erp_brand or brand_in_title))
    other_brand_in_title = bool(
        erp_brand and any(b != erp_brand and _has_word(comp_norm, b) for b in _KNOWN_BRANDS)
    )
    brand_conflict = bool(
        erp_brand
        and (
            (brand_known and erp_brand != comp_brand)
            or (not brand_match_exact and other_brand_in_title)
        )
    )
    brand_missing = bool(erp_brand and not brand_match_exact)
    brand_match = (erp_brand == comp_brand) if brand_known else (True if brand_in_title else None)

    erp_sku_code = str(erp_product.get("sku") or erp_product.get("sku_code") or "").upper()
    has_phone_car_conflict = erp_sku_code == "BASEUS-STAND" and any(
        _has_word(comp_norm, bad) for bad in ("dien thoai", "o to", "xe hoi", "taplo")
    )
    is_keyboard_headline = comp_norm.startswith(("ban phim", "bo ban phim"))
    accessory_conflict = (
        has_phone_car_conflict
        or any(
            _has_word(comp_norm, tok) and not _has_word(erp_norm, tok)
            for tok in _ACCESSORY_TOKENS
        )
        or (
            not is_keyboard_headline
            and any(
                _has_word(comp_norm, tok) and not _has_word(erp_norm, tok)
                for tok in _SPEC_OR_ACCESSORY_TOKENS
            )
        )
    )
    price_conflict = _has_price_conflict(erp_product, competitor_product)

    has_explicit_model, explicit_model_hit = _check_explicit_model(
        erp_model_code,
        comp_norm,
        sku_code=erp_sku_code,
    )
    model_a = extract_model(erp_name)
    model_b = extract_model(comp_name)
    extracted_model_same = bool(model_a and model_b and model_a == model_b)

    explicit_model_miss = bool(
        has_explicit_model and not explicit_model_hit and not extracted_model_same
    )
    model_conflict = bool(
        (not explicit_model_hit and model_a and model_b and model_a != model_b)
        or (explicit_model_miss and name_score < 92.0)
    )

    score = name_score
    if (
        (brand_match_exact or not erp_brand)
        and (explicit_model_hit or extracted_model_same)
        and not accessory_conflict
        and not price_conflict
    ):
        score = min(99.0, max(score + 26.0, 90.0))

    if brand_conflict or model_conflict or accessory_conflict or price_conflict or brand_missing:
        score = min(score, 40.0)
        status = "REJECTED"
    elif score >= 85:
        status = "MATCHED"
    elif score >= 65:
        status = "NEEDS_REVIEW"
    else:
        status = "REJECTED"

    return {
        "erp_sku": (erp_product.get("sku") or erp_product.get("product_id")),
        "competitor_product_id": (
            competitor_product.get("product_id") or competitor_product.get("external_product_id")
        ),
        "marketplace": competitor_product.get("marketplace"),
        "score": round(score, 2),
        "name_score": round(name_score, 2),
        "brand_match": brand_match,
        "model_conflict": model_conflict,
        "erp_model": (erp_model_code.upper() if erp_model_code else model_a) or None,
        "competitor_model": model_b or None,
        "status": status,
    }


def match_catalog(
    erp_products: list[dict], competitor_products: pd.DataFrame, top_n: int = 5
) -> pd.DataFrame:
    """Tìm top-N sản phẩm đối thủ cho từng SKU ERP."""
    results = []
    candidates = competitor_products.to_dict(orient="records")

    for erp in erp_products:
        scored = [match_sku(erp, cp) for cp in candidates]
        scored.sort(key=lambda x: x["score"], reverse=True)
        results.extend(scored[:top_n])

    return pd.DataFrame(results)
