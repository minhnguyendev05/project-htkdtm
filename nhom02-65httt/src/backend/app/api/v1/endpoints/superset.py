""" 
Cung cấp API cho frontend lấy thông tin dashboard nhúng và guest token. 
Backend liên hệ Superset để xác định dashboard và cấp token có phạm vi truy cập phù hợp.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, status

from app.api.deps import require_permission
from app.core.config import Settings, get_settings
from app.core.rbac import Permission
from app.models.user import User
from app.schemas.common import ApiModel, Envelope

router = APIRouter(prefix="/bi/superset", tags=["bi-superset"])

SupersetSlug = Literal["erp-profitability", "erp-competitors", "erp-pricing-strategy"]

_ERP_DASHBOARD_SLUGS: tuple[SupersetSlug, ...] = (
    "erp-profitability",
    "erp-competitors",
    "erp-pricing-strategy",
)


class SupersetDashboardRead(ApiModel):
    """Embedded Superset dashboard descriptor returned to frontend."""

    slug: SupersetSlug
    title: str
    dashboard_id: int
    embedded_id: str
    superset_url: str


class SupersetGuestTokenRequest(ApiModel):
    """Request body for minting a scoped Superset Guest Token."""

    slug: SupersetSlug


class SupersetGuestTokenRead(SupersetDashboardRead):
    """Scoped Superset Guest Token and target embedded dashboard UUID."""

    token: str


@dataclass(frozen=True)
class _ResolvedDashboard:
    slug: SupersetSlug
    title: str
    dashboard_id: int
    embedded_id: str


def _superset_login_session(
    client: httpx.Client,
    settings: Settings,
) -> dict[str, str]:
    """Authenticate service account against Superset REST API and return headers."""
    login_resp = client.post(
        "/api/v1/security/login",
        json={
            "username": settings.SUPERSET_ADMIN_USERNAME,
            "password": settings.SUPERSET_ADMIN_PASSWORD,
            "provider": "db",
            "refresh": True,
        },
    )
    login_resp.raise_for_status()
    access_token = str((login_resp.json() or {}).get("access_token") or "")
    if not access_token:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Không nhận được access token từ Apache Superset.",
        )

    auth_headers = {"Authorization": f"Bearer {access_token}"}
    csrf_resp = client.get("/api/v1/security/csrf_token/", headers=auth_headers)
    csrf_resp.raise_for_status()
    csrf_token = str((csrf_resp.json() or {}).get("result") or "")
    if csrf_token:
        auth_headers["X-CSRFToken"] = csrf_token
        auth_headers["Referer"] = settings.SUPERSET_INTERNAL_URL.rstrip("/")
    return auth_headers


def _resolve_embedded_dashboard(
    client: httpx.Client,
    headers: dict[str, str],
    slug: SupersetSlug,
) -> _ResolvedDashboard:
    """Fetch dashboard metadata by slug and ensure embedded UUID exists."""
    dash_resp = client.get(f"/api/v1/dashboard/{slug}", headers=headers)
    if dash_resp.status_code == status.HTTP_404_NOT_FOUND:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Dashboard Superset '{slug}' chưa được khởi tạo.",
        )
    dash_resp.raise_for_status()
    dash_result: dict[str, Any] = (dash_resp.json() or {}).get("result") or {}
    dash_id = int(dash_result["id"])
    title = str(dash_result.get("dashboard_title") or slug)

    emb_resp = client.get(f"/api/v1/dashboard/{dash_id}/embedded", headers=headers)
    if emb_resp.status_code == status.HTTP_404_NOT_FOUND:
        emb_resp = client.post(
            f"/api/v1/dashboard/{dash_id}/embedded",
            headers=headers,
            json={"allowed_domains": []},
        )
    emb_resp.raise_for_status()
    emb_result: dict[str, Any] = (emb_resp.json() or {}).get("result") or {}
    embedded_id = str(emb_result.get("uuid") or "")
    if not embedded_id:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=f"Chưa lấy được embedded UUID cho dashboard '{slug}'.",
        )
    return _ResolvedDashboard(
        slug=slug,
        title=title,
        dashboard_id=dash_id,
        embedded_id=embedded_id,
    )


def _split_user_name(user: User) -> tuple[str, str]:
    full = (user.full_name or user.email.split("@")[0] or "ERP User").strip()
    parts = full.split(None, 1)
    first_name = parts[0][:50]
    last_name = (parts[1] if len(parts) > 1 else "ERP")[:50]
    return first_name, last_name


@router.get("/dashboards", response_model=Envelope[list[SupersetDashboardRead]])
def list_embedded_dashboards(
    _: User = Depends(require_permission(Permission.BI_READ)),
    settings: Settings = Depends(get_settings),
) -> Envelope[list[SupersetDashboardRead]]:
    """Return the 3 bootstrapped ERP Superset dashboards and their embedded UUIDs."""
    public_url = settings.SUPERSET_PUBLIC_URL.rstrip("/")
    try:
        with httpx.Client(
            base_url=settings.SUPERSET_INTERNAL_URL.rstrip("/"),
            timeout=10.0,
        ) as client:
            headers = _superset_login_session(client, settings)
            dashboards: list[SupersetDashboardRead] = []
            for slug in _ERP_DASHBOARD_SLUGS:
                resolved = _resolve_embedded_dashboard(client, headers, slug)
                dashboards.append(
                    SupersetDashboardRead(
                        slug=resolved.slug,
                        title=resolved.title,
                        dashboard_id=resolved.dashboard_id,
                        embedded_id=resolved.embedded_id,
                        superset_url=public_url,
                    )
                )
            return Envelope(data=dashboards)
    except HTTPException:
        raise
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Apache Superset đang khởi động hoặc tạm thời không phản hồi. "
                "Vui lòng thử lại sau vài giây."
            ),
        ) from exc


@router.post("/guest-token", response_model=Envelope[SupersetGuestTokenRead])
def create_superset_guest_token(
    payload: SupersetGuestTokenRequest,
    current_user: User = Depends(require_permission(Permission.BI_READ)),
    settings: Settings = Depends(get_settings),
) -> Envelope[SupersetGuestTokenRead]:
    """Mint a short-lived Superset Guest Token scoped to one embedded dashboard."""
    public_url = settings.SUPERSET_PUBLIC_URL.rstrip("/")
    first_name, last_name = _split_user_name(current_user)
    try:
        with httpx.Client(
            base_url=settings.SUPERSET_INTERNAL_URL.rstrip("/"),
            timeout=10.0,
        ) as client:
            headers = _superset_login_session(client, settings)
            resolved = _resolve_embedded_dashboard(client, headers, payload.slug)
            token_resp = client.post(
                "/api/v1/security/guest_token/",
                headers=headers,
                json={
                    "user": {
                        "username": current_user.email,
                        "first_name": first_name,
                        "last_name": last_name,
                    },
                    "resources": [
                        {
                            "type": "dashboard",
                            "id": resolved.embedded_id,
                        }
                    ],
                    "rls": [],
                },
            )
            token_resp.raise_for_status()
            guest_token = str((token_resp.json() or {}).get("token") or "")
            if not guest_token:
                raise HTTPException(
                    status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                    detail="Apache Superset không trả về guest token.",
                )
            return Envelope(
                data=SupersetGuestTokenRead(
                    slug=resolved.slug,
                    title=resolved.title,
                    dashboard_id=resolved.dashboard_id,
                    embedded_id=resolved.embedded_id,
                    superset_url=public_url,
                    token=guest_token,
                )
            )
    except HTTPException:
        raise
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Apache Superset đang khởi động hoặc tạm thời không phản hồi. "
                "Vui lòng thử lại sau vài giây."
            ),
        ) from exc
