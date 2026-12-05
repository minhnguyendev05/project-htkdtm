"""Aggregate API v1 router."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1.endpoints import (
    audit_logs,
    auth,
    channels,
    competitors,
    dashboard,
    erp,
    executions,
    health,
    pricing,
    pricing_rules,
    recommendations,
    superset,
    users,
)

api_router = APIRouter()
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(users.router)
api_router.include_router(audit_logs.router)
api_router.include_router(erp.router)
api_router.include_router(channels.router)
api_router.include_router(competitors.router)
api_router.include_router(dashboard.router)
api_router.include_router(superset.router)
api_router.include_router(executions.router)
api_router.include_router(pricing_rules.router)
api_router.include_router(pricing.router)
api_router.include_router(recommendations.router)
