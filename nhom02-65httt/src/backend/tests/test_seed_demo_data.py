"""Tests for idempotent 65-SKU real market + UCI sales seed script."""

from __future__ import annotations

from app.models.erp import Product
from app.models.market import CompetitorPrice, CompetitorPriceHistory, SalesRecord
from app.models.pricing import ModelRun, PriceRecommendation, PriceSyncLog, PricingRule
from app.scripts.seed_demo_data import seed_all_demo_data
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session


def test_seed_demo_data_is_idempotent_and_powers_dashboard_and_ml(
    client: TestClient,
    db_session: Session,
) -> None:
    first = seed_all_demo_data(db_session, "demo1234")
    second = seed_all_demo_data(db_session, "demo1234")

    assert first["total_products"] == 65
    assert second["products_created"] == 0
    assert second["competitor_prices_created"] == 0
    assert second["sales_created"] == 0
    assert int(db_session.scalar(select(func.count()).select_from(Product)) or 0) == 65
    assert int(db_session.scalar(select(func.count()).select_from(CompetitorPrice)) or 0) >= 2000
    assert (
        int(db_session.scalar(select(func.count()).select_from(CompetitorPriceHistory)) or 0)
        >= 8000
    )
    assert int(db_session.scalar(select(func.count()).select_from(SalesRecord)) or 0) >= 30000
    assert int(db_session.scalar(select(func.count()).select_from(PricingRule)) or 0) == 5
    assert int(db_session.scalar(select(func.count()).select_from(ModelRun)) or 0) == 2
    assert int(db_session.scalar(select(func.count()).select_from(PriceRecommendation)) or 0) >= 6
    assert int(db_session.scalar(select(func.count()).select_from(PriceSyncLog)) or 0) >= 3

    login_resp = client.post(
        "/api/v1/auth/login",
        json={"email": "admin@erp.demo", "password": "demo1234"},
    )
    assert login_resp.status_code == 200
    token = login_resp.json()["data"]["token"]
    headers = {"Authorization": f"Bearer {token}"}

    dash_resp = client.get("/api/v1/dashboard", headers=headers)
    assert dash_resp.status_code == 200
    dash = dash_resp.json()["data"]
    assert float(dash["revenue"]) > 0
    assert float(dash["grossProfit"]) > 0
    assert dash["lowStockCount"] >= 5
    assert dash["pendingApprovals"] >= 2
    assert len(dash["revenueTrend"]) >= 10
    assert len(dash["profitByChannel"]) == 3

    ml_resp = client.get("/api/v1/pricing/model-runs/summary", headers=headers)
    assert ml_resp.status_code == 200
    ml_data = ml_resp.json()["data"]
    assert len(ml_data["latestRuns"]) == 2
    assert ml_data["bestAlgorithmType"] in {"LINEAR_REGRESSION", "XGBOOST"}
