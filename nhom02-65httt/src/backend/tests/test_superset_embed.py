"""Tests for embedded Apache Superset BI metadata and guest token broker API."""

from __future__ import annotations

import httpx
from app.core.rbac import Role
from fastapi.testclient import TestClient


class _DummySupersetClient:
    """Minimal mock of `httpx.Client` for Superset REST API interactions."""

    def __init__(self, *, fail_connect: bool = False, **_: object) -> None:
        self.fail_connect = fail_connect

    def __enter__(self) -> _DummySupersetClient:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def post(self, url: str, **kwargs: object) -> httpx.Response:
        if self.fail_connect:
            raise httpx.ConnectError("Connection refused")
        req = httpx.Request("POST", f"http://superset:8088{url}")
        if url == "/api/v1/security/login":
            return httpx.Response(200, request=req, json={"access_token": "sup-jwt"})
        if url == "/api/v1/security/guest_token/":
            body = kwargs.get("json") or {}
            assert isinstance(body, dict)
            return httpx.Response(200, request=req, json={"token": "guest-jwt-123"})
        return httpx.Response(404, request=req, json={"message": "Not found"})

    def get(self, url: str, **_: object) -> httpx.Response:
        if self.fail_connect:
            raise httpx.ConnectError("Connection refused")
        req = httpx.Request("GET", f"http://superset:8088{url}")
        if url == "/api/v1/security/csrf_token/":
            return httpx.Response(200, request=req, json={"result": "csrf-xyz"})
        slug_map = {
            "/api/v1/dashboard/erp-profitability": (1, "1. Profitability & Margin Overview"),
            "/api/v1/dashboard/erp-competitors": (2, "2. Competitor & Price History"),
            "/api/v1/dashboard/erp-pricing-strategy": (3, "3. Pricing Strategy Performance"),
        }
        if url in slug_map:
            did, title = slug_map[url]
            return httpx.Response(
                200,
                request=req,
                json={"result": {"id": did, "dashboard_title": title}},
            )
        if url.endswith("/embedded"):
            did = url.split("/")[-2]
            uuid_val = f"00000000-0000-4000-8000-00000000000{did}"
            return httpx.Response(200, request=req, json={"result": {"uuid": uuid_val}})
        return httpx.Response(404, request=req, json={"message": "Not found"})


def test_superset_endpoints_require_auth(client: TestClient) -> None:
    resp = client.get("/api/v1/bi/superset/dashboards")
    assert resp.status_code == 401
    resp2 = client.post("/api/v1/bi/superset/guest-token", json={"slug": "erp-profitability"})
    assert resp2.status_code == 401


def test_superset_dashboards_and_guest_token_success(
    client: TestClient,
    make_user,
    auth_headers,
    monkeypatch,
) -> None:
    import app.api.v1.endpoints.superset as sup_ep

    monkeypatch.setattr(sup_ep.httpx, "Client", lambda **kw: _DummySupersetClient(**kw))
    user = make_user("analyst@erp.demo", role=Role.PRICING_ANALYST)
    headers = auth_headers(user)

    list_resp = client.get("/api/v1/bi/superset/dashboards", headers=headers)
    assert list_resp.status_code == 200, list_resp.text
    dashboards = list_resp.json()["data"]
    assert len(dashboards) == 3
    assert [d["slug"] for d in dashboards] == [
        "erp-profitability",
        "erp-competitors",
        "erp-pricing-strategy",
    ]
    assert dashboards[0]["embeddedId"] == "00000000-0000-4000-8000-000000000001"

    tok_resp = client.post(
        "/api/v1/bi/superset/guest-token",
        headers=headers,
        json={"slug": "erp-competitors"},
    )
    assert tok_resp.status_code == 200, tok_resp.text
    tok_data = tok_resp.json()["data"]
    assert tok_data["slug"] == "erp-competitors"
    assert tok_data["embeddedId"] == "00000000-0000-4000-8000-000000000002"
    assert tok_data["supersetUrl"] == "http://localhost:8088"
    assert tok_data["token"] == "guest-jwt-123"


def test_superset_returns_503_when_service_unreachable(
    client: TestClient,
    make_user,
    auth_headers,
    monkeypatch,
) -> None:
    import app.api.v1.endpoints.superset as sup_ep

    monkeypatch.setattr(
        sup_ep.httpx,
        "Client",
        lambda **kw: _DummySupersetClient(fail_connect=True, **kw),
    )
    user = make_user("admin@erp.demo", role=Role.ADMIN)
    headers = auth_headers(user)

    resp = client.post(
        "/api/v1/bi/superset/guest-token",
        headers=headers,
        json={"slug": "erp-profitability"},
    )
    assert resp.status_code == 503
