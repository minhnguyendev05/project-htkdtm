"""
- Tự động cấu hình Superset sau khi khởi động: kết nối tới PostgreSQL, đăng ký 10 dataset (3 vw_bi_* và 7 Star Schema views), 
tạo biểu đồ và khởi tạo 3 dashboard.
- Các chart hiện tại lấy dữ liệu từ 3 view vw_bi_*; 7 view dim_*/fact_* được đăng ký làm dataset nhưng chưa được dùng trực tiếp làm nguồn cho các chart này.
"""
from __future__ import annotations

import json
import os
import sys

from superset.app import create_app


def _pg_uri() -> str:
    pg_user = os.environ.get("POSTGRES_USER", "erp")
    pg_password = os.environ.get("POSTGRES_PASSWORD", "erp")
    pg_host = os.environ.get("POSTGRES_HOST", "postgres")
    pg_port = os.environ.get("POSTGRES_PORT", "5432")
    pg_db = os.environ.get("POSTGRES_DB", "erp_smart_pricing")
    return f"postgresql+psycopg2://{pg_user}:{pg_password}@{pg_host}:{pg_port}/{pg_db}"


def _ensure_database(db_session):  # type: ignore[no-untyped-def]
    from superset.models.core import Database

    db_name = "ERP Smart Pricing PostgreSQL"
    database = db_session.query(Database).filter_by(database_name=db_name).one_or_none()
    uri = _pg_uri()
    if database is None:
        database = Database(database_name=db_name, sqlalchemy_uri=uri, expose_in_sqllab=True)
        db_session.add(database)
    else:
        database.sqlalchemy_uri = uri
        database.expose_in_sqllab = True
    db_session.commit()
    return database


def _ensure_dataset(db_session, database, table_name: str):  # type: ignore[no-untyped-def]
    from superset.connectors.sqla.models import SqlaTable

    dataset = (
        db_session.query(SqlaTable)
        .filter_by(database_id=database.id, table_name=table_name)
        .one_or_none()
    )
    if dataset is None:
        dataset = SqlaTable(database_id=database.id, table_name=table_name, schema="public")
        db_session.add(dataset)
        db_session.commit()
    try:
        dataset.fetch_metadata()
        db_session.commit()
    except Exception as exc:  # pragma: no cover - runtime container warning only
        print(f"Warn: fetch_metadata skipped for {table_name}: {exc}", file=sys.stderr)
    return dataset


def _build_query_context(
    dataset,
    *,
    viz_type: str,
    params: dict,
) -> dict:  # type: ignore[no-untyped-def]
    """Build saved `query_context` so Superset guest tokens pass strict payload validation."""
    datasource_ref = {"id": dataset.id, "type": "table"}
    if viz_type == "big_number_total":
        query = {
            "columns": [],
            "metrics": [params["metric"]],
            "orderby": [],
        }
    elif viz_type == "table":
        cols = list(params.get("all_columns") or [])
        query = {
            "columns": cols,
            "metrics": [],
            "orderby": [[c, True] for c in cols] + [[c, False] for c in cols],
            "row_limit": int(params.get("row_limit") or 100),
        }
    else:
        metrics = list(params.get("metrics") or [])
        x_axis = params.get("x_axis")
        groupby = list(params.get("groupby") or [])
        cols: list = list(groupby)
        if x_axis:
            cols.append(x_axis)
            cols.append(
                {
                    "columnType": "BASE_AXIS",
                    "sqlExpression": x_axis,
                    "label": x_axis,
                    "expressionType": "SQL",
                }
            )
            if x_axis in ("order_date", "recorded_date", "created_at", "observed_at"):
                for grain in ("P1D", "P1W", "P1M"):
                    cols.append(
                        {
                            "timeGrain": grain,
                            "columnType": "BASE_AXIS",
                            "sqlExpression": x_axis,
                            "label": x_axis,
                            "expressionType": "SQL",
                        }
                    )
        query = {
            "columns": cols,
            "metrics": metrics,
            "orderby": [[m, False] for m in metrics] + [[m, True] for m in metrics],
            "row_limit": int(params.get("row_limit") or 10000),
        }

    return {
        "datasource": datasource_ref,
        "force": False,
        "queries": [query],
        "form_data": params,
        "result_format": "json",
        "result_type": "full",
    }


def _upsert_slice(
    db_session,
    *,
    title: str,
    legacy_title: str | None = None,
    viz_type: str,
    dataset,
    params: dict,
):  # type: ignore[no-untyped-def]
    from superset.models.slice import Slice

    merged_params = {
        "datasource": f"{dataset.id}__table",
        "viz_type": viz_type,
        **params,
    }
    chart = db_session.query(Slice).filter_by(slice_name=title).one_or_none()
    if chart is None and legacy_title:
        chart = db_session.query(Slice).filter_by(slice_name=legacy_title).one_or_none()
    if chart is None:
        chart = Slice(
            slice_name=title,
            viz_type=viz_type,
            datasource_type="table",
            datasource_id=dataset.id,
            params=json.dumps(merged_params, ensure_ascii=False),
        )
        db_session.add(chart)
        db_session.flush()
    else:
        chart.slice_name = title
        chart.viz_type = viz_type
        chart.datasource_id = dataset.id

    final_params = {**merged_params, "slice_id": chart.id}
    chart.params = json.dumps(final_params, ensure_ascii=False)
    qc = _build_query_context(dataset, viz_type=viz_type, params=final_params)
    chart.query_context = json.dumps(qc, ensure_ascii=False)
    db_session.commit()
    return chart


def _build_layout(charts: list) -> dict:  # type: ignore[no-untyped-def]
    layout: dict[str, dict] = {
        "DASHBOARD_VERSION_KEY": "v2",
        "ROOT_ID": {"id": "ROOT_ID", "type": "ROOT", "children": ["GRID_ID"]},
        "GRID_ID": {
            "id": "GRID_ID",
            "type": "GRID",
            "children": [],
            "parents": ["ROOT_ID"],
        },
    }
    for idx, chart in enumerate(charts):
        row_id = f"ROW-{idx // 2}"
        if row_id not in layout:
            layout[row_id] = {
                "id": row_id,
                "type": "ROW",
                "children": [],
                "parents": ["ROOT_ID", "GRID_ID"],
                "meta": {"background": "BACKGROUND_TRANSPARENT"},
            }
            layout["GRID_ID"]["children"].append(row_id)
        chart_key = f"CHART-{chart.id}"
        layout[chart_key] = {
            "id": chart_key,
            "type": "CHART",
            "children": [],
            "parents": ["ROOT_ID", "GRID_ID", row_id],
            "meta": {
                "chartId": chart.id,
                "sliceName": chart.slice_name,
                "width": 6,
                "height": 50,
            },
        }
        layout[row_id]["children"].append(chart_key)
    return layout


def _ensure_guest_role(db_session) -> None:  # type: ignore[no-untyped-def]
    """Create/update read-only guest role for Embedded Superset dashboards."""
    from superset.extensions import security_manager

    role_name = os.environ.get("SUPERSET_GUEST_ROLE_NAME", "EmbeddedBI")
    role = security_manager.find_role(role_name)
    if role is None:
        role = security_manager.add_role(role_name)

    gamma = security_manager.find_role("Gamma")
    merged_perms = list(gamma.permissions) if gamma else []
    seen_ids = {p.id for p in merged_perms}

    required_pvms = (
        ("all_datasource_access", "all_datasource_access"),
        ("all_database_access", "all_database_access"),
        ("can_read", "Dashboard"),
        ("can_read", "Chart"),
        ("can_read", "Dataset"),
    )
    for perm_name, view_name in required_pvms:
        pvm = security_manager.add_permission_view_menu(perm_name, view_name)
        if pvm is not None and pvm.id not in seen_ids:
            merged_perms.append(pvm)
            seen_ids.add(pvm.id)

    role.permissions = merged_perms
    db_session.commit()


def _upsert_dashboard(
    db_session,
    *,
    title: str,
    slug: str,
    charts: list,
) -> None:  # type: ignore[no-untyped-def]
    from superset.daos.dashboard import EmbeddedDashboardDAO
    from superset.models.dashboard import Dashboard

    dash = db_session.query(Dashboard).filter_by(slug=slug).one_or_none()
    pos_json = json.dumps(_build_layout(charts))
    if dash is None:
        dash = Dashboard(
            dashboard_title=title,
            slug=slug,
            published=True,
            position_json=pos_json,
            slices=charts,
        )
        db_session.add(dash)
    else:
        dash.dashboard_title = title
        dash.published = True
        dash.position_json = pos_json
        dash.slices = charts
    db_session.commit()

    embedded = EmbeddedDashboardDAO.upsert(dash, [])
    db_session.commit()
    print(f"Embedded dashboard ready: slug={slug}, uuid={embedded.uuid}")


def main() -> int:
    app = create_app()
    with app.app_context():
        from superset.extensions import db

        _ensure_guest_role(db.session)
        database = _ensure_database(db.session)
        dataset_names = (
            "vw_bi_sales_profitability",
            "vw_bi_competitor_price_history",
            "vw_bi_pricing_strategy_performance",
            "dim_product",
            "dim_channel",
            "dim_date",
            "dim_pricing_strategy",
            "fact_sales",
            "fact_price_history",
            "fact_competitor_price",
        )
        datasets = {name: _ensure_dataset(db.session, database, name) for name in dataset_names}

        sales_ds = datasets["vw_bi_sales_profitability"]
        comp_ds = datasets["vw_bi_competitor_price_history"]
        strat_ds = datasets["vw_bi_pricing_strategy_performance"]

        d1_charts = [
            _upsert_slice(
                db.session,
                title="Tổng doanh thu (VNĐ)",
                legacy_title="Tong doanh thu (VND)",
                viz_type="big_number_total",
                dataset=sales_ds,
                params={
                    "metric": {
                        "expressionType": "SIMPLE",
                        "column": {"column_name": "gross_revenue"},
                        "aggregate": "SUM",
                        "label": "Doanh thu",
                    },
                    "y_axis_format": ",.0f",
                },
            ),
            _upsert_slice(
                db.session,
                title="Tổng lợi nhuận ròng (VNĐ)",
                legacy_title="Tong loi nhuan rong (VND)",
                viz_type="big_number_total",
                dataset=sales_ds,
                params={
                    "metric": {
                        "expressionType": "SIMPLE",
                        "column": {"column_name": "net_profit"},
                        "aggregate": "SUM",
                        "label": "Lợi nhuận ròng",
                    },
                    "y_axis_format": ",.0f",
                },
            ),
            _upsert_slice(
                db.session,
                title="Xu hướng doanh thu & lợi nhuận theo ngày",
                legacy_title="Xu huong doanh thu & loi nhuan theo ngay",
                viz_type="echarts_timeseries_line",
                dataset=sales_ds,
                params={
                    "x_axis": "order_date",
                    "time_grain_sqla": "P1D",
                    "metrics": [
                        {
                            "expressionType": "SIMPLE",
                            "column": {"column_name": "gross_revenue"},
                            "aggregate": "SUM",
                            "label": "Doanh thu",
                        },
                        {
                            "expressionType": "SIMPLE",
                            "column": {"column_name": "net_profit"},
                            "aggregate": "SUM",
                            "label": "Lợi nhuận ròng",
                        },
                    ],
                },
            ),
            _upsert_slice(
                db.session,
                title="Lợi nhuận theo kênh bán & danh mục",
                legacy_title="Loi nhuan theo kenh ban & danh muc",
                viz_type="echarts_timeseries_bar",
                dataset=sales_ds,
                params={
                    "x_axis": "channel_name",
                    "groupby": ["category_name"],
                    "metrics": [
                        {
                            "expressionType": "SIMPLE",
                            "column": {"column_name": "net_profit"},
                            "aggregate": "SUM",
                            "label": "Lợi nhuận ròng",
                        }
                    ],
                },
            ),
        ]
        _upsert_dashboard(
            db.session,
            title="1. Tổng quan Lợi nhuận & Biên",
            slug="erp-profitability",
            charts=d1_charts,
        )

        d2_charts = [
            _upsert_slice(
                db.session,
                title="Số tin đăng đối thủ theo sàn",
                legacy_title="So listing doi thu theo san",
                viz_type="echarts_timeseries_bar",
                dataset=comp_ds,
                params={
                    "x_axis": "marketplace_code",
                    "metrics": ["count"],
                },
            ),
            _upsert_slice(
                db.session,
                title="Biến động giá đối thủ theo ngày",
                legacy_title="Bien dong gia doi thu theo ngay",
                viz_type="echarts_timeseries_line",
                dataset=comp_ds,
                params={
                    "x_axis": "recorded_date",
                    "time_grain_sqla": "P1D",
                    "groupby": ["marketplace_code"],
                    "metrics": [
                        {
                            "expressionType": "SIMPLE",
                            "column": {"column_name": "price"},
                            "aggregate": "AVG",
                            "label": "Giá trung bình",
                        }
                    ],
                },
            ),
            _upsert_slice(
                db.session,
                title="Bảng chi tiết giá đối thủ & cảnh báo sale ảo",
                legacy_title="Bang chi tiet gia doi thu & canh bao sale ao",
                viz_type="table",
                dataset=comp_ds,
                params={
                    "query_mode": "raw",
                    "all_columns": [
                        "sku_code",
                        "product_name",
                        "marketplace_code",
                        "competitor_name",
                        "price",
                        "erp_current_price",
                        "match_status",
                        "fake_sale_warning",
                    ],
                    "row_limit": 100,
                },
            ),
        ]
        _upsert_dashboard(
            db.session,
            title="2. Giá đối thủ & Lịch sử giá",
            slug="erp-competitors",
            charts=d2_charts,
        )

        d3_charts = [
            _upsert_slice(
                db.session,
                title="Đề xuất giá theo chiến lược & trạng thái",
                legacy_title="De xuat gia theo chien luoc & trang thai",
                viz_type="echarts_timeseries_bar",
                dataset=strat_ds,
                params={
                    "x_axis": "strategy",
                    "groupby": ["recommendation_status"],
                    "metrics": ["count"],
                },
            ),
            _upsert_slice(
                db.session,
                title="Bảng hiệu quả đề xuất, duyệt và đồng bộ",
                legacy_title="Bang hieu qua de xuat, duyet va dong bo",
                viz_type="table",
                dataset=strat_ds,
                params={
                    "query_mode": "raw",
                    "all_columns": [
                        "sku_code",
                        "channel_name",
                        "strategy",
                        "current_price",
                        "floor_price",
                        "recommended_price",
                        "expected_margin",
                        "recommendation_status",
                        "latest_approval_decision",
                        "latest_sync_status",
                    ],
                    "row_limit": 100,
                },
            ),
        ]
        _upsert_dashboard(
            db.session,
            title="3. Hiệu quả chiến lược định giá",
            slug="erp-pricing-strategy",
            charts=d3_charts,
        )

    print("Apache Superset bootstrap completed: 10 datasets & 3 dashboards ready.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
