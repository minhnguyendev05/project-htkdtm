"""Add Star Schema OLAP views (dim_*, fact_*) for Apache Superset BI.
Revision ID: 0004_star_schema_olap_views
Revises: 0003_market_data_bi_views
"""

"""
TẠO STAR SCHEMA OLAP VIEWS (dim_*, fact_*) DÀNH CHO APACHE SUPERSET BI.
- Migration tạo 7 view theo mô hình Star Schema trong PostgreSQL: 4 dimension (dim_product, dim_channel, dim_date, dim_pricing_strategy) 
và 3 fact (fact_sales, fact_price_history, fact_competitor_price).
- Alembic chạy file này để tạo các view khi nâng cấp database
"""
from __future__ import annotations

from collections.abc import Sequence

from alembic import op

revision: str = "0004_star_schema_olap_views"
down_revision: str | Sequence[str] | None = "0003_market_data_bi_views"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_STAR_VIEWS = (
    "fact_competitor_price",
    "fact_price_history",
    "fact_sales",
    "dim_pricing_strategy",
    "dim_date",
    "dim_channel",
    "dim_product",
)


def upgrade() -> None:
    dialect = op.get_bind().dialect.name
    for view_name in _STAR_VIEWS:
        op.execute(f"DROP VIEW IF EXISTS {view_name}")

    op.execute(
        """
        CREATE VIEW dim_product AS
        SELECT
            p.id AS product_id,
            p.sku_code,
            p.name AS product_name,
            p.brand,
            p.model_code,
            c.code AS category_code,
            c.name AS category_name,
            s.supplier_code,
            s.name AS supplier_name,
            p.current_price,
            COALESCE(
                cc.purchase_cost + cc.inbound_cost + cc.packaging_cost + cc.other_cost,
                0
            ) AS unit_cost,
            COALESCE(inv.on_hand_qty, 0) AS on_hand_qty,
            COALESCE(inv.reserved_qty, 0) AS reserved_qty,
            COALESCE(inv.on_hand_qty - inv.reserved_qty, 0) AS available_qty,
            COALESCE(inv.reorder_point, 0) AS reorder_point,
            p.status
        FROM products AS p
        JOIN categories AS c ON c.id = p.category_id
        LEFT JOIN suppliers AS s ON s.id = p.primary_supplier_id
        LEFT JOIN cost_components AS cc ON cc.product_id = p.id
        LEFT JOIN inventory AS inv ON inv.product_id = p.id
        """
    )

    op.execute(
        """
        CREATE VIEW dim_channel AS
        SELECT
            sc.id AS channel_id,
            sc.code AS channel_code,
            sc.name AS channel_name,
            sc.integration_mode,
            sc.connection_status,
            sc.platform_fee_rate,
            sc.payment_fee_rate,
            sc.service_fee_rate,
            sc.fee_rate,
            sc.is_active
        FROM sales_channels AS sc
        """
    )

    if dialect == "postgresql":
        op.execute(
            """
            CREATE VIEW dim_date AS
            SELECT DISTINCT
                d.date_key,
                EXTRACT(YEAR FROM d.date_key)::INT AS year_num,
                EXTRACT(MONTH FROM d.date_key)::INT AS month_num,
                EXTRACT(DAY FROM d.date_key)::INT AS day_num,
                EXTRACT(ISODOW FROM d.date_key)::INT AS day_of_week,
                CASE WHEN EXTRACT(ISODOW FROM d.date_key) >= 6 THEN TRUE ELSE FALSE END
                    AS is_weekend
            FROM (
                SELECT order_date AS date_key FROM sales_records
                UNION
                SELECT recorded_date AS date_key FROM competitor_price_history
                UNION
                SELECT CAST(created_at AS DATE) AS date_key FROM price_recommendations
            ) AS d
            """
        )
    else:
        op.execute(
            """
            CREATE VIEW dim_date AS
            SELECT DISTINCT
                d.date_key,
                CAST(STRFTIME('%Y', d.date_key) AS INTEGER) AS year_num,
                CAST(STRFTIME('%m', d.date_key) AS INTEGER) AS month_num,
                CAST(STRFTIME('%d', d.date_key) AS INTEGER) AS day_num,
                CAST(STRFTIME('%w', d.date_key) AS INTEGER) AS day_of_week,
                CASE WHEN CAST(STRFTIME('%w', d.date_key) AS INTEGER) IN (0, 6) THEN 1 ELSE 0 END
                    AS is_weekend
            FROM (
                SELECT order_date AS date_key FROM sales_records
                UNION
                SELECT recorded_date AS date_key FROM competitor_price_history
                UNION
                SELECT DATE(created_at) AS date_key FROM price_recommendations
            ) AS d
            """
        )

    op.execute(
        """
        CREATE VIEW dim_pricing_strategy AS
        SELECT
            pr.id AS rule_id,
            pr.name AS rule_name,
            pr.rule_type AS strategy_code,
            pr.priority,
            pr.scope_label,
            pr.min_margin,
            pr.max_price_change_pct,
            pr.approval_required,
            pr.status
        FROM pricing_rules AS pr
        """
    )

    op.execute(
        """
        CREATE VIEW fact_sales AS
        SELECT
            sr.id AS sales_id,
            sr.order_date AS date_key,
            sr.product_id,
            sr.channel_id,
            sr.quantity,
            sr.unit_price,
            sr.gross_revenue,
            sr.unit_cost,
            (sr.quantity * sr.unit_cost) AS cogs_amount,
            sr.channel_fee_amount,
            (sr.gross_revenue - (sr.quantity * sr.unit_cost)) AS gross_profit,
            sr.net_profit,
            CASE
                WHEN sr.gross_revenue > 0 THEN ROUND((sr.net_profit / sr.gross_revenue), 4)
                ELSE 0
            END AS net_margin_rate
        FROM sales_records AS sr
        """
    )

    op.execute(
        """
        CREATE VIEW fact_price_history AS
        SELECT
            rec.id AS recommendation_id,
            DATE(rec.created_at) AS date_key,
            rec.product_id,
            rec.channel_id,
            rec.rule_id,
            rec.algorithm_type,
            rec.current_price,
            rec.floor_price,
            rec.recommended_price,
            rec.expected_profit_per_unit,
            rec.expected_margin,
            rec.predicted_demand,
            rec.status AS recommendation_status,
            (
                SELECT pa.decision
                FROM price_approvals AS pa
                WHERE pa.recommendation_id = rec.id
                ORDER BY pa.decided_at DESC, pa.id DESC
                LIMIT 1
            ) AS latest_approval_decision,
            (
                SELECT ps.status
                FROM price_sync_logs AS ps
                WHERE ps.recommendation_id = rec.id
                ORDER BY ps.updated_at DESC, ps.id DESC
                LIMIT 1
            ) AS latest_sync_status
        FROM price_recommendations AS rec
        """
    )

    op.execute(
        """
        CREATE VIEW fact_competitor_price AS
        SELECT
            cph.id AS history_id,
            cph.recorded_date AS date_key,
            cp.id AS competitor_price_id,
            cp.product_id,
            cp.marketplace_code,
            cp.competitor_name,
            cp.source_type,
            cp.source_name,
            cph.price AS observed_price,
            cp.listed_price AS latest_listed_price,
            cp.effective_price AS latest_effective_price,
            cp.sold_count,
            cp.rating,
            cp.confidence,
            cp.match_status,
            cp.fake_sale_warning,
            cp.is_outlier
        FROM competitor_price_history AS cph
        JOIN competitor_prices AS cp ON cp.id = cph.competitor_price_id
        """
    )


def downgrade() -> None:
    for view_name in _STAR_VIEWS:
        op.execute(f"DROP VIEW IF EXISTS {view_name}")
