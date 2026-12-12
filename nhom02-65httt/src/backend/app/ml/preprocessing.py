"""ERP & price-history preprocessing, Pmin floor formula, and ML feature builder."""

from __future__ import annotations

from collections import deque
from collections.abc import Iterable, Sequence
from typing import Any

import numpy as np

FEATURE_COLUMNS: list[str] = [
    "unit_price",
    "price_ratio_vs_sku_mean",
    "rolling_7d_qty",
    "rolling_30d_qty",
    "last_qty",
    "day_of_week",
    "month",
    "is_weekend",
    "is_double_day",
]


def clean_price_history(rows: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """Filter out price-history records with missing or non-positive prices."""
    cleaned: list[dict[str, Any]] = []
    for row in rows:
        price = row.get("price")
        if price is None or price <= 0:
            continue
        cleaned.append(
            {
                "sku": row.get("sku"),
                "date": row.get("date"),
                "price": float(price),
            }
        )
    return cleaned


def compute_pmin(cost: float, fee_rate: float = 0.05, margin: float = 0.1) -> float:
    """Compute minimum safe floor price: Pmin = cost / (1 - fee_rate - margin)."""
    if cost < 0:
        raise ValueError("cost khong duoc am.")
    denominator = 1.0 - fee_rate - margin
    if denominator <= 0:
        raise ValueError("fee_rate + margin phai nho hon 1.")
    return round(cost / denominator, 2)


def build_sales_features(records: Sequence[Any]) -> tuple[np.ndarray, np.ndarray]:
    """Build strictly causal (X, y) features per (product_id, channel_id).

    Each record must expose ``unit_price``, ``quantity``, and ``order_date``.
    """
    if not records:
        return np.empty((0, len(FEATURE_COLUMNS)), dtype=float), np.empty((0,), dtype=float)

    sku_price_sum: dict[tuple[Any, Any], float] = {}
    sku_price_cnt: dict[tuple[Any, Any], int] = {}
    sku_hist_7: dict[tuple[Any, Any], deque[float]] = {}
    sku_hist_30: dict[tuple[Any, Any], deque[float]] = {}

    rows: list[list[float]] = []
    quantities: list[float] = []
    for rec in records:
        key = (getattr(rec, "product_id", None), getattr(rec, "channel_id", None))
        unit_price = float(rec.unit_price)
        qty = float(max(0, rec.quantity))

        ps = sku_price_sum.get(key, 0.0)
        pc = sku_price_cnt.get(key, 0)
        mean_p = (ps / pc) if pc > 0 else max(unit_price, 1.0)
        if mean_p <= 0:
            mean_p = 1.0

        h7 = sku_hist_7.get(key)
        h30 = sku_hist_30.get(key)
        r7 = (sum(h7) / len(h7)) if h7 else 0.0
        r30 = (sum(h30) / len(h30)) if h30 else 0.0
        last_q = h7[-1] if h7 else 0.0

        dt = getattr(rec, "order_date", None)
        dow = float(dt.weekday()) if hasattr(dt, "weekday") else 0.0
        month = float(dt.month) if hasattr(dt, "month") else 1.0
        is_weekend = 1.0 if (hasattr(dt, "weekday") and dt.weekday() >= 5) else 0.0
        is_double_day = (
            1.0 if (hasattr(dt, "day") and hasattr(dt, "month") and dt.day == dt.month) else 0.0
        )

        rows.append(
            [
                unit_price,
                unit_price / mean_p,
                r7,
                r30,
                last_q,
                dow,
                month,
                is_weekend,
                is_double_day,
            ]
        )
        quantities.append(qty)

        sku_price_sum[key] = ps + unit_price
        sku_price_cnt[key] = pc + 1
        if h7 is None:
            h7 = deque(maxlen=7)
            sku_hist_7[key] = h7
        if h30 is None:
            h30 = deque(maxlen=30)
            sku_hist_30[key] = h30
        h7.append(qty)
        h30.append(qty)

    return np.asarray(rows, dtype=float), np.asarray(quantities, dtype=float)
