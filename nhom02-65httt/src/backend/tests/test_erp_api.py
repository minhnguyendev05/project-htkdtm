"""Tests for ERP CRUD APIs (categories, suppliers, products, costs, inventory, listings)."""

from __future__ import annotations

from decimal import Decimal

from app.core.rbac import Role
from app.db.base import utc_now
from app.models.audit_log import AuditLog
from app.models.market import CompetitorPrice
from app.services.channels import seed_default_channels
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session


def test_erp_crud_full_flow_and_audit_logs(
    client: TestClient,
    db_session: Session,
    make_user,
    auth_headers,
) -> None:
    seed_default_channels(db_session)
    staff = make_user("staff@erp.demo", role=Role.INVENTORY_STAFF, full_name="Phạm Thu Hà")
    viewer = make_user("viewer@erp.demo", role=Role.VIEWER, full_name="Đỗ Minh Khoa")

    # Viewer cannot mutate ERP catalog
    denied = client.post(
        "/api/v1/categories",
        json={"code": "MOUSE", "name": "Chuột máy tính"},
        headers=auth_headers(viewer),
    )
    assert denied.status_code == 403

    # Create & update category
    cat_resp = client.post(
        "/api/v1/categories",
        json={"code": "mouse", "name": "Chuột máy tính", "description": "Phụ kiện"},
        headers=auth_headers(staff),
    )
    assert cat_resp.status_code == 201
    cat_id = cat_resp.json()["data"]["id"]
    assert cat_resp.json()["data"]["code"] == "MOUSE"

    cat_patch = client.patch(
        f"/api/v1/categories/{cat_id}",
        json={"name": "Chuột không dây & Gaming"},
        headers=auth_headers(staff),
    )
    assert cat_patch.status_code == 200
    assert cat_patch.json()["data"]["name"] == "Chuột không dây & Gaming"

    # Create & list supplier
    sup_resp = client.post(
        "/api/v1/suppliers",
        json={"supplierCode": "dgw", "name": "Digiworld", "leadTimeDays": 2},
        headers=auth_headers(staff),
    )
    assert sup_resp.status_code == 201
    sup_id = sup_resp.json()["data"]["id"]
    assert sup_resp.json()["data"]["supplierCode"] == "DGW"

    # Create product with cost & inventory
    prod_resp = client.post(
        "/api/v1/products",
        json={
            "skuCode": "logi-m185",
            "name": "Chuột không dây Logitech M185",
            "brand": "Logitech",
            "modelCode": "M185",
            "categoryId": cat_id,
            "primarySupplierId": sup_id,
            "currentPrice": "285000",
            "purchaseCost": "185000",
            "inboundCost": "5000",
            "packagingCost": "3000",
            "otherCost": "2000",
            "onHandQty": 40,
            "reservedQty": 5,
            "reorderPoint": 10,
        },
        headers=auth_headers(staff),
    )
    assert prod_resp.status_code == 201
    prod_data = prod_resp.json()["data"]
    prod_id = prod_data["id"]
    assert prod_data["skuCode"] == "LOGI-M185"
    assert prod_data["unitCost"] == "195000.00"
    assert prod_data["availableQty"] == 35
    assert prod_data["costBreakdown"]["purchase"] == "185000.00"

    # Search products + verify supplier skuCount
    list_resp = client.get(
        "/api/v1/products?q=M185&page=1&pageSize=10", headers=auth_headers(viewer)
    )
    assert list_resp.status_code == 200
    assert list_resp.json()["meta"]["total"] == 1
    assert list_resp.json()["data"][0]["supplierName"] == "Digiworld"

    sups = client.get("/api/v1/suppliers", headers=auth_headers(viewer))
    assert sups.status_code == 200
    assert sups.json()["data"][0]["skuCount"] == 1

    # Update costs & inventory
    cost_resp = client.patch(
        f"/api/v1/products/{prod_id}/costs",
        json={
            "purchaseCost": "190000",
            "inboundCost": "5000",
            "packagingCost": "5000",
            "otherCost": "0",
        },
        headers=auth_headers(staff),
    )
    assert cost_resp.status_code == 200
    assert cost_resp.json()["data"]["unitCost"] == "200000.00"

    inv_resp = client.patch(
        f"/api/v1/inventory/{prod_id}",
        json={"onHandQty": 12, "reservedQty": 4, "reorderPoint": 10},
        headers=auth_headers(staff),
    )
    assert inv_resp.status_code == 200
    assert inv_resp.json()["data"]["onHandQty"] == 12

    low_inv = client.get("/api/v1/inventory?lowStockOnly=true", headers=auth_headers(viewer))
    assert low_inv.status_code == 200
    assert len(low_inv.json()["data"]) == 1

    # Create & update channel listing
    channels = client.get("/api/v1/channels", headers=auth_headers(viewer)).json()["data"]
    shopee_id = next(c["id"] for c in channels if c["code"] == "SHOPEE")
    listing_resp = client.post(
        "/api/v1/channel-listings",
        json={
            "productId": prod_id,
            "channelId": shopee_id,
            "externalListingId": "52679373.1592328943",
            "externalSku": "LOGI-M185-SHP",
            "currentPrice": "285000",
            "syncStatus": "SYNCED",
        },
        headers=auth_headers(staff),
    )
    assert listing_resp.status_code == 201
    listing_id = listing_resp.json()["data"]["id"]

    patched_listing = client.patch(
        f"/api/v1/channel-listings/{listing_id}",
        json={"currentPrice": "279000"},
        headers=auth_headers(staff),
    )
    assert patched_listing.status_code == 200
    assert patched_listing.json()["data"]["currentPrice"] == "279000.00"

    # Product detail composes product + inventory + listings + recommendations
    detail_resp = client.get(f"/api/v1/products/{prod_id}", headers=auth_headers(viewer))
    assert detail_resp.status_code == 200
    detail = detail_resp.json()["data"]
    assert detail["product"]["skuCode"] == "LOGI-M185"
    assert detail["inventory"]["onHandQty"] == 12
    assert len(detail["listings"]) == 1

    audit_actions = set(db_session.scalars(select(AuditLog.action)).all())
    assert {
        "CREATE_CATEGORY",
        "UPDATE_CATEGORY",
        "CREATE_SUPPLIER",
        "CREATE_PRODUCT",
        "UPDATE_PRODUCT_COSTS",
        "UPDATE_INVENTORY",
        "CREATE_CHANNEL_LISTING",
    }.issubset(audit_actions)


def test_list_competitors_aggregates_tracked_storefronts(
    client: TestClient,
    db_session: Session,
    make_user,
    auth_headers,
) -> None:
    viewer = make_user("viewer2@erp.demo", role=Role.VIEWER)
    now = utc_now()
    db_session.add_all(
        [
            CompetitorPrice(
                sku_code="LOGI-M185",
                product_name="Chuột Logitech M185",
                competitor_name="Logitech Official Shop",
                marketplace_code="SHOPEE",
                source_type="API",
                source_name="lichsugia",
                source_url="https://shopee.vn/logitech",
                listed_price=Decimal("265000.00"),
                observed_at=now,
                match_status="AUTO_MATCHED",
            ),
            CompetitorPrice(
                sku_code="LOGI-M220",
                product_name="Chuột Logitech M220",
                competitor_name="Logitech Official Shop",
                marketplace_code="SHOPEE",
                source_type="API",
                source_name="lichsugia",
                source_url="https://shopee.vn/logitech",
                listed_price=Decimal("329000.00"),
                observed_at=now,
                match_status="AUTO_MATCHED",
            ),
        ]
    )
    db_session.commit()

    resp = client.get("/api/v1/competitors", headers=auth_headers(viewer))
    assert resp.status_code == 200
    items = resp.json()["data"]
    assert len(items) == 1
    assert items[0]["name"] == "Logitech Official Shop"
    assert items[0]["marketplaceCode"] == "SHOPEE"
    assert items[0]["status"] == "TRACKING"
    assert items[0]["listingCount"] == 2
