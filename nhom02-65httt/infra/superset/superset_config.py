""" Chứa cấu hình vận hành Superset, bao gồm các thiết lập cần thiết để frontend có thể nhúng dashboard và truy cập an toàn theo cấu hình của ứng dụng."""

import os

SECRET_KEY = os.environ.get("SUPERSET_SECRET_KEY", "change-me-superset-secret")

_pg_user = os.environ.get("POSTGRES_USER", "erp")
_pg_password = os.environ.get("POSTGRES_PASSWORD", "erp")
_pg_host = os.environ.get("POSTGRES_HOST", "postgres")
_pg_port = os.environ.get("POSTGRES_PORT", "5432")
_superset_db = os.environ.get("SUPERSET_DB", "superset")

SQLALCHEMY_DATABASE_URI = os.environ.get(
    "SUPERSET_DATABASE_URI",
    f"postgresql+psycopg2://{_pg_user}:{_pg_password}@{_pg_host}:{_pg_port}/{_superset_db}",
)

WTF_CSRF_ENABLED = True
ENABLE_PROXY_FIX = True

FEATURE_FLAGS = {
    "EMBEDDED_SUPERSET": True,
}

GUEST_ROLE_NAME = os.environ.get("SUPERSET_GUEST_ROLE_NAME", "EmbeddedBI")
GUEST_TOKEN_JWT_SECRET = SECRET_KEY
GUEST_TOKEN_JWT_ALGO = "HS256"
GUEST_TOKEN_JWT_EXP_SECONDS = 3600

# Allow embedding Superset dashboards natively inside the React ERP app (localhost:5173)
TALISMAN_ENABLED = False
HTTP_HEADERS = {}
ENABLE_CORS = True
CORS_OPTIONS = {
    "supports_credentials": True,
    "allow_headers": ["*"],
    "resources": ["*"],
    "origins": [
        origin.strip()
        for origin in os.environ.get(
            "SUPERSET_CORS_ORIGINS",
            "http://localhost:5173,http://127.0.0.1:5173",
        ).split(",")
        if origin.strip()
    ],
}
