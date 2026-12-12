"""Demand forecasting models (LinearRegression baseline + ML-assisted predictor)."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import timedelta
from typing import Any

import numpy as np
from sklearn.linear_model import LinearRegression

from app.ml.preprocessing import build_sales_features


class DemandBaseline:
    """Linear regression baseline for daily demand forecasting."""

    def __init__(self) -> None:
        self.model = LinearRegression()

    def fit(self, X: np.ndarray, y: np.ndarray) -> DemandBaseline:
        """Fit linear regression on feature matrix X and target demand y."""
        self.model.fit(X, y)
        return self

    def predict(self, X: np.ndarray) -> np.ndarray:
        """Predict demand for input feature matrix X."""
        return self.model.predict(X)


def forecast_demand_ml(
    records: Sequence[Any],
    *,
    target_price: float,
    min_samples: int = 4,
) -> tuple[float, float, str] | None:
    """Forecast next-day demand and growth rate from chronological SalesRecord rows.

    Returns ``(predicted_demand, growth_rate, model_name)`` or ``None`` if history
    has fewer than ``min_samples`` rows.
    """
    if len(records) < min_samples:
        return None

    X, y = build_sales_features(records)
    if len(y) < min_samples:
        return None

    mean_price = float(np.mean(X[:, 0])) if np.mean(X[:, 0]) > 0 else max(target_price, 1.0)
    rolling_7d = float(np.mean(y[-min(7, len(y)) :]))
    rolling_30d = float(np.mean(y[-min(30, len(y)) :]))
    last_qty = float(y[-1])
    last_date = getattr(records[-1], "order_date", None)
    if last_date is not None and hasattr(last_date, "weekday"):
        next_date = last_date + timedelta(days=1)
        next_dow = float(next_date.weekday())
        next_month = float(next_date.month)
        next_weekend = 1.0 if next_date.weekday() >= 5 else 0.0
        next_double = 1.0 if next_date.day == next_date.month else 0.0
    else:
        next_dow = 0.0
        next_month = 1.0
        next_weekend = 0.0
        next_double = 0.0

    next_x = np.array(
        [
            [
                float(target_price),
                float(target_price) / mean_price,
                rolling_7d,
                rolling_30d,
                last_qty,
                next_dow,
                next_month,
                next_weekend,
                next_double,
            ]
        ],
        dtype=float,
    )

    if len(records) >= 12:
        from xgboost import XGBRegressor

        xgb = XGBRegressor(
            n_estimators=150,
            max_depth=4,
            learning_rate=0.05,
            min_child_weight=5,
            subsample=0.85,
            colsample_bytree=0.85,
            reg_lambda=2.0,
            objective="reg:squarederror",
            random_state=42,
        )
        xgb.fit(X, y)
        pred = max(0.0, float(xgb.predict(next_x)[0]))
        model_name = "XGBoost"
    else:
        baseline = DemandBaseline().fit(X, y)
        pred = max(0.0, float(baseline.predict(next_x)[0]))
        model_name = "LinearRegression"

    recent_avg = float(np.mean(y[-min(7, len(y)) :]))
    growth = 0.0
    if recent_avg > 0:
        growth = max(-0.5, min(1.0, (pred - recent_avg) / recent_avg))

    return round(pred, 2), round(growth, 4), model_name
