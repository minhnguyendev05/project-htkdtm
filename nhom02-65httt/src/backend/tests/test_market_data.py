import pandas as pd
from market_data.matching import match_sku, extract_model, normalize_name
from market_data.normalize import normalize_dataframe

def test_exact_product_match():
    result = match_sku({"sku": "ERP-1", "name": "Apple AirPods 4", "brand": "Apple"},
        {"product_id": "P1", "title": "Tai nghe Apple AirPods 4", "brand": "Apple", "marketplace": "TIKI"})
    assert result["status"] == "MATCHED"

def test_model_conflict_rejected():
    result = match_sku({"sku": "ERP-1", "name": "Samsung Galaxy A55", "brand": "Samsung"},
        {"product_id": "P2", "title": "Samsung Galaxy A35", "brand": "Samsung"})
    assert result["status"] == "REJECTED"

def test_model_extraction():
    assert extract_model("Samsung Galaxy A55 5G") == "A55"

def test_name_normalization_handles_vietnamese_diacritics():
    assert normalize_name("Điện thoại ĐỒNG hồ chính hãng") == "dien thoai dong ho"

def test_vietnamese_product_titles_match():
    result = match_sku(
        {"sku": "ERP-1", "name": "Tai nghe Apple AirPods 4", "brand": "Apple"},
        {
            "product_id": "P1",
            "title": "Tai nghe Apple AirPods 4 chính hãng",
            "brand": "Apple",
            "marketplace": "TIKI",
        },
    )
    assert result["status"] == "MATCHED"

def test_normalizer_handles_optional_columns_and_whitespace():
    df = pd.DataFrame([{"marketplace":" tiki ", "category":"audio", "product_id":"1", "title":"  AirPods   4 ", "price_vnd":"1000000", "observed_at":"2026-11-22T00:00:00Z"}])
    result = normalize_dataframe(df)
    assert len(result) == 1
    assert result.iloc[0].title == "AirPods 4"
    assert result.iloc[0].marketplace == "TIKI"

def test_normalizer_deduplicates_same_snapshot():
    row = {"marketplace":"TIKI", "category":"audio", "product_id":"1", "title":"AirPods 4", "price_vnd":100, "observed_at":"2026-11-22T00:00:00Z"}
    result = normalize_dataframe(pd.DataFrame([row, row]))
    assert len(result) == 1


def test_matching_akko_3087_and_rejecting_cross_brand_or_different_model():
    akko_3087 = {
        "sku": "AKKO-3087",
        "name": "Bàn phím cơ Akko 3087 RF Ocean Star",
        "brand": "Akko",
        "model_code": "3087 RF",
        "current_price": 1_690_000,
    }
    akko_5075b = {
        "sku": "AKKO-5075B",
        "name": "Bàn phím cơ Akko 5075B Plus Black Cyan",
        "brand": "Akko",
        "model_code": "5075B",
        "current_price": 1_790_000,
    }
    logi_mxkeys = {
        "sku": "LOGI-MXKEYS-S",
        "name": "Bàn phím Logitech MX Keys S Wireless",
        "brand": "Logitech",
        "model_code": "MX Keys S",
        "current_price": 2_890_000,
    }

    res_3087 = match_sku(
        akko_3087,
        {
            "product_id": "23743563687",
            "title": "Bàn phím cơ AKKO 3087 RF Dragon Ball Z – Goku (Dual-mode / Akko Switch V3)",
            "brand": None,
            "price_vnd": 1_690_000,
        },
    )
    assert res_3087["status"] == "MATCHED"
    assert res_3087["score"] >= 85

    # Akko 5075 V3 must NOT match Logitech MX Keys S or Akko 5075B
    res_cross = match_sku(
        logi_mxkeys,
        {
            "product_id": "45604119284",
            "title": "Bàn phím cơ AKKO 5075 V3 White&Purple Gradient",
            "brand": None,
            "price_vnd": 1_190_000,
        },
    )
    assert res_cross["status"] == "REJECTED"

    res_diff_model = match_sku(
        akko_5075b,
        {
            "product_id": "45604119284",
            "title": "Bàn phím cơ AKKO 5075 V3 White&Purple Gradient",
            "brand": None,
            "price_vnd": 1_190_000,
        },
    )
    assert res_diff_model["status"] == "REJECTED"

    # Case accessory must NOT match full keyboard
    res_case = match_sku(
        akko_3087,
        {
            "product_id": "47907373799",
            "title": "Case bàn phím cơ full size WK102 - 3 mode - LED RGB",
            "brand": None,
            "price_vnd": 1_149_000,
        },
    )
    assert res_case["status"] == "REJECTED"


def test_matching_asus_impact3_and_baseus_laptop_stand_aliases() -> None:
    asus_impact = {
        "sku": "ASUS-IMPACT3",
        "name": "Chuột gaming Asus ROG Strix Impact III WL",
        "brand": "Asus",
        "model_code": "IMPACT3",
        "current_price": 850_000,
    }
    baseus_stand = {
        "sku": "BASEUS-STAND",
        "name": "Giá đỡ laptop nhôm gấp gọn Baseus Ultra Stable",
        "brand": "Baseus",
        "model_code": "Ultra Stable",
        "current_price": 349_000,
    }

    assert (
        match_sku(
            asus_impact,
            {
                "product_id": "44068144899",
                "title": "Chuột Game không dây Asus Rog Strix Impact III wireless (Trắng)",
                "brand": None,
                "price_vnd": 1_350_000,
            },
        )["status"]
        == "MATCHED"
    )
    assert (
        match_sku(
            asus_impact,
            {
                "product_id": "43362076092",
                "title": "Chuột Grip Asus ROG Strix Impact III Không Dây Có Dây",
                "brand": None,
                "price_vnd": 155_631,
            },
        )["status"]
        == "REJECTED"
    )
    assert (
        match_sku(
            baseus_stand,
            {
                "product_id": "4060616130",
                "title": "Giá đỡ BASEUS cho Laptop/Macbook Air Pro cỡ 13/14/15/16 Inch",
                "brand": None,
                "price_vnd": 369_000,
            },
        )["status"]
        == "MATCHED"
    )
    assert (
        match_sku(
            baseus_stand,
            {
                "product_id": "24352734731",
                "title": "Baseus Giá đỡ điện thoại trên ô tô kim loại trọng lực",
                "brand": None,
                "price_vnd": 239_000,
            },
        )["status"]
        == "REJECTED"
    )
