"""ERP master data schemas: categories, suppliers, products, costs, inventory, and listings."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import Field, field_validator

from app.schemas.common import ApiModel
from app.schemas.pricing import RecommendationRead

SupplierStatus = Literal["ACTIVE", "INACTIVE"]
ProductStatus = Literal["ACTIVE", "ARCHIVED"]
MappingSyncStatus = Literal["SYNCED", "PENDING", "ERROR", "NOT_MAPPED"]


class CategoryCreate(ApiModel):
    """Payload to create a product category."""

    code: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=150)
    description: str | None = Field(default=None, max_length=1000)

    @field_validator("code")
    @classmethod
    def _norm_code(cls, value: str) -> str:
        cleaned = value.strip().upper()
        if not cleaned:
            raise ValueError("Mã danh mục không được để trống.")
        return cleaned

    @field_validator("name")
    @classmethod
    def _clean_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Tên danh mục không được để trống.")
        return cleaned


class CategoryUpdate(ApiModel):
    """Partial update payload for a category."""

    name: str | None = Field(default=None, min_length=1, max_length=150)
    description: str | None = Field(default=None, max_length=1000)

    @field_validator("name")
    @classmethod
    def _clean_optional_name(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Tên danh mục không được để trống.")
        return cleaned


class CategoryRead(ApiModel):
    """Category master representation."""

    id: UUID
    code: str
    name: str
    description: str | None


class SupplierCreate(ApiModel):
    """Payload to register a new supplier."""

    supplier_code: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=200)
    contact_name: str | None = Field(default=None, max_length=150)
    email: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=32)
    lead_time_days: int = Field(default=3, ge=0, le=365)
    status: SupplierStatus = "ACTIVE"

    @field_validator("supplier_code")
    @classmethod
    def _norm_supplier_code(cls, value: str) -> str:
        cleaned = value.strip().upper()
        if not cleaned:
            raise ValueError("Mã nhà cung cấp không được để trống.")
        return cleaned

    @field_validator("name")
    @classmethod
    def _clean_supplier_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Tên nhà cung cấp không được để trống.")
        return cleaned


class SupplierUpdate(ApiModel):
    """Partial update payload for a supplier."""

    name: str | None = Field(default=None, min_length=1, max_length=200)
    contact_name: str | None = Field(default=None, max_length=150)
    email: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=32)
    lead_time_days: int | None = Field(default=None, ge=0, le=365)
    status: SupplierStatus | None = None


class SupplierRead(ApiModel):
    """Supplier directory item with active SKU count."""

    id: UUID
    supplier_code: str
    name: str
    contact_name: str | None
    email: str | None
    phone: str | None
    lead_time_days: int
    sku_count: int = 0
    last_quoted_at: datetime | None
    status: str


class CostBreakdownRead(ApiModel):
    """Unit cost breakdown matching frontend CostBreakdown contract."""

    purchase: Decimal
    inbound: Decimal
    packaging: Decimal
    other: Decimal


class CostComponentUpdate(ApiModel):
    """Payload to upsert SKU cost components."""

    purchase_cost: Decimal = Field(ge=Decimal("0"))
    inbound_cost: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"))
    packaging_cost: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"))
    other_cost: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"))


class ProductCreate(ApiModel):
    """Payload to create a master SKU along with optional cost and initial inventory."""

    sku_code: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=255)
    variant_name: str | None = Field(default=None, max_length=150)
    brand: str | None = Field(default=None, max_length=100)
    model_code: str | None = Field(default=None, max_length=100)
    category_id: UUID
    primary_supplier_id: UUID | None = None
    unit: str = Field(default="Cái", min_length=1, max_length=32)
    current_price: Decimal = Field(gt=Decimal("0"))
    status: ProductStatus = "ACTIVE"
    purchase_cost: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"))
    inbound_cost: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"))
    packaging_cost: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"))
    other_cost: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0"))
    warehouse_name: str = Field(default="Kho tổng", min_length=1, max_length=150)
    on_hand_qty: int = Field(default=0, ge=0)
    reserved_qty: int = Field(default=0, ge=0)
    reorder_point: int = Field(default=10, ge=0)

    @field_validator("sku_code")
    @classmethod
    def _norm_sku(cls, value: str) -> str:
        cleaned = value.strip().upper()
        if not cleaned:
            raise ValueError("Mã SKU không được để trống.")
        return cleaned

    @field_validator("name")
    @classmethod
    def _clean_product_name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Tên sản phẩm không được để trống.")
        return cleaned


class ProductUpdate(ApiModel):
    """Partial update payload for an internal SKU."""

    name: str | None = Field(default=None, min_length=1, max_length=255)
    variant_name: str | None = Field(default=None, max_length=150)
    brand: str | None = Field(default=None, max_length=100)
    model_code: str | None = Field(default=None, max_length=100)
    category_id: UUID | None = None
    primary_supplier_id: UUID | None = None
    unit: str | None = Field(default=None, min_length=1, max_length=32)
    current_price: Decimal | None = Field(default=None, gt=Decimal("0"))
    status: ProductStatus | None = None


class ProductRead(ApiModel):
    """Master SKU view matching frontend Product contract."""

    id: UUID
    sku_code: str
    name: str
    variant_name: str | None
    brand: str | None
    model_code: str | None
    category_id: UUID
    category_name: str
    unit: str
    current_price: Decimal
    unit_cost: Decimal
    cost_breakdown: CostBreakdownRead
    supplier_id: UUID | None
    supplier_name: str | None
    available_qty: int | None
    status: str
    updated_at: datetime


class InventoryUpdate(ApiModel):
    """Payload to adjust warehouse inventory levels."""

    warehouse_name: str | None = Field(default=None, min_length=1, max_length=150)
    on_hand_qty: int | None = Field(default=None, ge=0)
    reserved_qty: int | None = Field(default=None, ge=0)
    reorder_point: int | None = Field(default=None, ge=0)
    days_of_supply: int | None = Field(default=None, ge=0)


class InventoryRead(ApiModel):
    """Inventory balance row matching frontend InventoryBalance contract."""

    id: UUID
    product_id: UUID
    sku_code: str
    product_name: str
    warehouse_name: str
    on_hand_qty: int
    reserved_qty: int
    reorder_point: int
    days_of_supply: int | None
    updated_at: datetime


class ChannelListingCreate(ApiModel):
    """Payload to map an internal SKU to a marketplace channel listing."""

    product_id: UUID
    channel_id: UUID
    external_listing_id: str = Field(min_length=1, max_length=120)
    external_sku: str = Field(min_length=1, max_length=120)
    external_url: str | None = Field(default=None, max_length=500)
    current_price: Decimal = Field(gt=Decimal("0"))
    sync_status: MappingSyncStatus = "PENDING"


class ChannelListingUpdate(ApiModel):
    """Partial update payload for a channel SKU mapping."""

    external_listing_id: str | None = Field(default=None, min_length=1, max_length=120)
    external_sku: str | None = Field(default=None, min_length=1, max_length=120)
    external_url: str | None = Field(default=None, max_length=500)
    current_price: Decimal | None = Field(default=None, gt=Decimal("0"))
    sync_status: MappingSyncStatus | None = None


class ChannelListingRead(ApiModel):
    """SKU-to-channel mapping matching frontend ChannelListing contract."""

    id: UUID
    sku_id: UUID
    sku_code: str
    product_name: str
    channel_id: UUID
    channel_name: str
    external_listing_id: str
    external_sku: str
    external_url: str | None
    current_price: Decimal
    sync_status: str
    last_synced_at: datetime | None


class ProductDetailRead(ApiModel):
    """Composite detail payload for one SKU: master, inventory, recommendations, listings."""

    product: ProductRead
    inventory: InventoryRead | None
    recommendations: list[RecommendationRead]
    listings: list[ChannelListingRead]
