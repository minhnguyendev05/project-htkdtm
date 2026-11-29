"""Core ERP CRUD endpoints: categories, suppliers, products, costs, inventory, listings."""

from __future__ import annotations

import math
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps import require_permission
from app.core.errors import ConflictError, NotFoundError
from app.core.rbac import Permission
from app.db.base import utc_now
from app.db.session import get_db
from app.models.erp import (
    Category,
    CostComponent,
    Inventory,
    Product,
    Supplier,
    SupplierProduct,
)
from app.models.market import ChannelProduct, SalesChannel
from app.models.pricing import PriceApproval, PriceRecommendation
from app.models.user import User
from app.schemas.common import Envelope, PageMeta
from app.schemas.erp import (
    CategoryCreate,
    CategoryRead,
    CategoryUpdate,
    ChannelListingCreate,
    ChannelListingRead,
    ChannelListingUpdate,
    CostBreakdownRead,
    CostComponentUpdate,
    InventoryRead,
    InventoryUpdate,
    ProductCreate,
    ProductDetailRead,
    ProductRead,
    ProductStatus,
    ProductUpdate,
    SupplierCreate,
    SupplierRead,
    SupplierStatus,
    SupplierUpdate,
)
from app.services.audit import record_audit_log
from app.services.pricing import serialize_recommendation

router = APIRouter(tags=["erp"])


def _money(value: Decimal | int | float | None) -> Decimal:
    if value is None:
        return Decimal("0.00")
    return Decimal(value).quantize(Decimal("0.01"))


def _build_product_read(
    product: Product,
    category: Category,
    supplier: Supplier | None,
    cost: CostComponent | None,
    inventory: Inventory | None,
) -> ProductRead:
    purchase = _money(cost.purchase_cost if cost is not None else 0)
    inbound = _money(cost.inbound_cost if cost is not None else 0)
    packaging = _money(cost.packaging_cost if cost is not None else 0)
    other = _money(cost.other_cost if cost is not None else 0)
    unit_cost = (purchase + inbound + packaging + other).quantize(Decimal("0.01"))
    available_qty = (
        max(0, inventory.on_hand_qty - inventory.reserved_qty) if inventory is not None else None
    )
    return ProductRead(
        id=product.id,
        sku_code=product.sku_code,
        name=product.name,
        variant_name=product.variant_name,
        brand=product.brand,
        model_code=product.model_code,
        category_id=category.id,
        category_name=category.name,
        unit=product.unit,
        current_price=_money(product.current_price),
        unit_cost=unit_cost,
        cost_breakdown=CostBreakdownRead(
            purchase=purchase,
            inbound=inbound,
            packaging=packaging,
            other=other,
        ),
        supplier_id=supplier.id if supplier is not None else None,
        supplier_name=supplier.name if supplier is not None else None,
        available_qty=available_qty,
        status=product.status,
        updated_at=product.updated_at,
    )


def _load_product_read(db: Session, product: Product) -> ProductRead:
    category = db.get(Category, product.category_id)
    if category is None:
        raise NotFoundError("Không tìm thấy danh mục của sản phẩm.")
    supplier = (
        db.get(Supplier, product.primary_supplier_id)
        if product.primary_supplier_id
        else None
    )
    cost = db.scalar(select(CostComponent).where(CostComponent.product_id == product.id))
    inventory = db.scalar(select(Inventory).where(Inventory.product_id == product.id))
    return _build_product_read(product, category, supplier, cost, inventory)


def _serialize_inventory(inventory: Inventory, product: Product) -> InventoryRead:
    return InventoryRead(
        id=inventory.id,
        product_id=product.id,
        sku_code=product.sku_code,
        product_name=product.name,
        warehouse_name=inventory.warehouse_name,
        on_hand_qty=inventory.on_hand_qty,
        reserved_qty=inventory.reserved_qty,
        reorder_point=inventory.reorder_point,
        days_of_supply=inventory.days_of_supply,
        updated_at=inventory.updated_at,
    )


def _serialize_listing(
    listing: ChannelProduct,
    product: Product,
    channel: SalesChannel,
) -> ChannelListingRead:
    return ChannelListingRead(
        id=listing.id,
        sku_id=product.id,
        sku_code=product.sku_code,
        product_name=product.name,
        channel_id=channel.id,
        channel_name=channel.name,
        external_listing_id=listing.external_listing_id,
        external_sku=listing.external_sku,
        external_url=listing.external_url,
        current_price=_money(listing.current_price),
        sync_status=listing.sync_status,
        last_synced_at=listing.last_synced_at,
    )


# ---------------------------------------------------------------------------
# Categories
# ---------------------------------------------------------------------------


@router.get("/categories", response_model=Envelope[list[CategoryRead]])
def list_categories(
    _: User = Depends(require_permission(Permission.PRODUCT_READ)),
    db: Session = Depends(get_db),
) -> Envelope[list[CategoryRead]]:
    """Return all product categories sorted alphabetically."""
    rows = db.scalars(select(Category).order_by(Category.name.asc())).all()
    return Envelope(data=[CategoryRead.model_validate(row) for row in rows])


@router.post(
    "/categories",
    response_model=Envelope[CategoryRead],
    status_code=status.HTTP_201_CREATED,
)
def create_category(
    payload: CategoryCreate,
    current_user: User = Depends(require_permission(Permission.PRODUCT_WRITE)),
    db: Session = Depends(get_db),
) -> Envelope[CategoryRead]:
    """Create a new product category."""
    if db.scalar(select(Category).where(Category.code == payload.code)) is not None:
        raise ConflictError("Mã danh mục đã tồn tại.")
    category = Category(
        code=payload.code,
        name=payload.name,
        description=payload.description,
    )
    db.add(category)
    record_audit_log(
        db,
        actor=current_user.full_name,
        action="CREATE_CATEGORY",
        resource_type="category",
        after_summary=f"{category.code} ({category.name})",
    )
    db.commit()
    db.refresh(category)
    return Envelope(data=CategoryRead.model_validate(category))


@router.patch("/categories/{category_id}", response_model=Envelope[CategoryRead])
def update_category(
    category_id: UUID,
    payload: CategoryUpdate,
    current_user: User = Depends(require_permission(Permission.PRODUCT_WRITE)),
    db: Session = Depends(get_db),
) -> Envelope[CategoryRead]:
    """Update category name or description."""
    category = db.get(Category, category_id)
    if category is None:
        raise NotFoundError("Không tìm thấy danh mục.")
    updates = payload.model_dump(exclude_unset=True)
    before = category.name
    for field, value in updates.items():
        setattr(category, field, value)
    if updates:
        record_audit_log(
            db,
            actor=current_user.full_name,
            action="UPDATE_CATEGORY",
            resource_type="category",
            before_summary=before,
            after_summary=category.name,
        )
        db.commit()
        db.refresh(category)
    return Envelope(data=CategoryRead.model_validate(category))


# ---------------------------------------------------------------------------
# Suppliers
# ---------------------------------------------------------------------------


@router.get("/suppliers", response_model=Envelope[list[SupplierRead]])
def list_suppliers(
    q: str | None = Query(default=None),
    supplier_status: SupplierStatus | None = Query(default=None, alias="status"),
    _: User = Depends(require_permission(Permission.PRODUCT_READ)),
    db: Session = Depends(get_db),
) -> Envelope[list[SupplierRead]]:
    """Return suppliers along with linked SKU counts."""
    filters = []
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        filters.append(or_(Supplier.supplier_code.ilike(pattern), Supplier.name.ilike(pattern)))
    if supplier_status is not None:
        filters.append(Supplier.status == supplier_status)

    sku_counts = dict(
        db.execute(
            select(Product.primary_supplier_id, func.count(Product.id))
            .where(Product.primary_supplier_id.is_not(None))
            .group_by(Product.primary_supplier_id)
        ).all()
    )
    rows = db.scalars(select(Supplier).where(*filters).order_by(Supplier.name.asc())).all()
    data = [
        SupplierRead(
            id=sup.id,
            supplier_code=sup.supplier_code,
            name=sup.name,
            contact_name=sup.contact_name,
            email=sup.email,
            phone=sup.phone,
            lead_time_days=sup.lead_time_days,
            sku_count=int(sku_counts.get(sup.id, 0)),
            last_quoted_at=sup.last_quoted_at,
            status=sup.status,
        )
        for sup in rows
    ]
    return Envelope(data=data)


@router.post(
    "/suppliers",
    response_model=Envelope[SupplierRead],
    status_code=status.HTTP_201_CREATED,
)
def create_supplier(
    payload: SupplierCreate,
    current_user: User = Depends(require_permission(Permission.PRODUCT_WRITE)),
    db: Session = Depends(get_db),
) -> Envelope[SupplierRead]:
    """Create a new supplier entry."""
    existing = db.scalar(
        select(Supplier).where(Supplier.supplier_code == payload.supplier_code)
    )
    if existing is not None:
        raise ConflictError("Mã nhà cung cấp đã tồn tại.")

    supplier = Supplier(
        supplier_code=payload.supplier_code,
        name=payload.name,
        contact_name=payload.contact_name,
        email=payload.email,
        phone=payload.phone,
        lead_time_days=payload.lead_time_days,
        status=payload.status,
        last_quoted_at=utc_now(),
    )
    db.add(supplier)
    record_audit_log(
        db,
        actor=current_user.full_name,
        action="CREATE_SUPPLIER",
        resource_type="supplier",
        after_summary=f"{supplier.supplier_code} ({supplier.name})",
    )
    db.commit()
    db.refresh(supplier)
    return Envelope(
        data=SupplierRead(
            id=supplier.id,
            supplier_code=supplier.supplier_code,
            name=supplier.name,
            contact_name=supplier.contact_name,
            email=supplier.email,
            phone=supplier.phone,
            lead_time_days=supplier.lead_time_days,
            sku_count=0,
            last_quoted_at=supplier.last_quoted_at,
            status=supplier.status,
        )
    )


@router.patch("/suppliers/{supplier_id}", response_model=Envelope[SupplierRead])
def update_supplier(
    supplier_id: UUID,
    payload: SupplierUpdate,
    current_user: User = Depends(require_permission(Permission.PRODUCT_WRITE)),
    db: Session = Depends(get_db),
) -> Envelope[SupplierRead]:
    """Update supplier contact details, lead time, or status."""
    supplier = db.get(Supplier, supplier_id)
    if supplier is None:
        raise NotFoundError("Không tìm thấy nhà cung cấp.")

    updates = payload.model_dump(exclude_unset=True)
    before = f"{supplier.name}:{supplier.status}"
    for field, value in updates.items():
        setattr(supplier, field, value)
    if updates:
        record_audit_log(
            db,
            actor=current_user.full_name,
            action="UPDATE_SUPPLIER",
            resource_type="supplier",
            before_summary=before,
            after_summary=f"{supplier.name}:{supplier.status}",
        )
        db.commit()
        db.refresh(supplier)

    sku_count = int(
        db.scalar(
            select(func.count(Product.id)).where(Product.primary_supplier_id == supplier.id)
        )
        or 0
    )
    return Envelope(
        data=SupplierRead(
            id=supplier.id,
            supplier_code=supplier.supplier_code,
            name=supplier.name,
            contact_name=supplier.contact_name,
            email=supplier.email,
            phone=supplier.phone,
            lead_time_days=supplier.lead_time_days,
            sku_count=sku_count,
            last_quoted_at=supplier.last_quoted_at,
            status=supplier.status,
        )
    )


# ---------------------------------------------------------------------------
# Products & Costs
# ---------------------------------------------------------------------------


@router.get("/products", response_model=Envelope[list[ProductRead]])
def list_products(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200, alias="pageSize"),
    q: str | None = Query(default=None),
    category_id: UUID | None = Query(default=None, alias="categoryId"),
    supplier_id: UUID | None = Query(default=None, alias="supplierId"),
    product_status: ProductStatus | None = Query(default=None, alias="status"),
    _: User = Depends(require_permission(Permission.PRODUCT_READ)),
    db: Session = Depends(get_db),
) -> Envelope[list[ProductRead]]:
    """Return paginated master SKUs with category, supplier, cost, and inventory summary."""
    filters = []
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        filters.append(
            or_(
                Product.sku_code.ilike(pattern),
                Product.name.ilike(pattern),
                Product.brand.ilike(pattern),
                Product.model_code.ilike(pattern),
            )
        )
    if category_id is not None:
        filters.append(Product.category_id == category_id)
    if supplier_id is not None:
        filters.append(Product.primary_supplier_id == supplier_id)
    if product_status is not None:
        filters.append(Product.status == product_status)

    total = int(db.scalar(select(func.count()).select_from(Product).where(*filters)) or 0)
    total_pages = max(1, math.ceil(total / page_size))

    rows = db.execute(
        select(Product, Category, Supplier, CostComponent, Inventory)
        .join(Category, Product.category_id == Category.id)
        .outerjoin(Supplier, Product.primary_supplier_id == Supplier.id)
        .outerjoin(CostComponent, CostComponent.product_id == Product.id)
        .outerjoin(Inventory, Inventory.product_id == Product.id)
        .where(*filters)
        .order_by(Product.sku_code.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    data = [
        _build_product_read(product, category, supplier, cost, inventory)
        for product, category, supplier, cost, inventory in rows
    ]
    return Envelope(
        data=data,
        meta=PageMeta(
            page=page,
            page_size=page_size,
            total=total,
            total_pages=total_pages,
        ),
    )


@router.post(
    "/products",
    response_model=Envelope[ProductRead],
    status_code=status.HTTP_201_CREATED,
)
def create_product(
    payload: ProductCreate,
    current_user: User = Depends(require_permission(Permission.PRODUCT_WRITE)),
    db: Session = Depends(get_db),
) -> Envelope[ProductRead]:
    """Create a new SKU together with initial cost breakdown and inventory balance."""
    if db.scalar(select(Product).where(Product.sku_code == payload.sku_code)) is not None:
        raise ConflictError("Mã SKU đã tồn tại trong hệ thống.")
    if db.get(Category, payload.category_id) is None:
        raise NotFoundError("Không tìm thấy danh mục sản phẩm.")
    if (
        payload.primary_supplier_id is not None
        and db.get(Supplier, payload.primary_supplier_id) is None
    ):
        raise NotFoundError("Không tìm thấy nhà cung cấp.")

    product = Product(
        sku_code=payload.sku_code,
        name=payload.name,
        variant_name=payload.variant_name,
        brand=payload.brand,
        model_code=payload.model_code,
        category_id=payload.category_id,
        primary_supplier_id=payload.primary_supplier_id,
        unit=payload.unit,
        current_price=_money(payload.current_price),
        status=payload.status,
    )
    db.add(product)
    db.flush()

    cost = CostComponent(
        product_id=product.id,
        purchase_cost=_money(payload.purchase_cost),
        inbound_cost=_money(payload.inbound_cost),
        packaging_cost=_money(payload.packaging_cost),
        other_cost=_money(payload.other_cost),
    )
    db.add(cost)

    inv = Inventory(
        product_id=product.id,
        warehouse_name=payload.warehouse_name,
        on_hand_qty=payload.on_hand_qty,
        reserved_qty=min(payload.reserved_qty, payload.on_hand_qty),
        reorder_point=payload.reorder_point,
    )
    db.add(inv)

    if payload.primary_supplier_id is not None:
        db.add(
            SupplierProduct(
                supplier_id=payload.primary_supplier_id,
                product_id=product.id,
                supplier_sku=payload.sku_code,
                purchase_cost=_money(payload.purchase_cost),
                last_quoted_at=utc_now(),
                is_preferred=True,
            )
        )

    record_audit_log(
        db,
        actor=current_user.full_name,
        action="CREATE_PRODUCT",
        resource_type="product",
        after_summary=f"{product.sku_code} ({product.name}) @ {product.current_price}",
    )
    db.commit()
    db.refresh(product)
    return Envelope(data=_load_product_read(db, product))


@router.get("/products/{product_id}", response_model=Envelope[ProductDetailRead])
def get_product_detail(
    product_id: UUID,
    _: User = Depends(require_permission(Permission.PRODUCT_READ)),
    db: Session = Depends(get_db),
) -> Envelope[ProductDetailRead]:
    """Return full SKU detail: master info, inventory, recent recommendations, and listings."""
    product = db.get(Product, product_id)
    if product is None:
        raise NotFoundError("Không tìm thấy sản phẩm.")

    product_read = _load_product_read(db, product)
    inventory = db.scalar(select(Inventory).where(Inventory.product_id == product.id))
    inventory_read = _serialize_inventory(inventory, product) if inventory is not None else None

    listing_rows = db.execute(
        select(ChannelProduct, SalesChannel)
        .join(SalesChannel, ChannelProduct.channel_id == SalesChannel.id)
        .where(ChannelProduct.product_id == product.id)
        .order_by(SalesChannel.name.asc())
    ).all()
    listings = [_serialize_listing(listing, product, channel) for listing, channel in listing_rows]

    rec_rows = db.execute(
        select(PriceRecommendation, SalesChannel)
        .join(SalesChannel, PriceRecommendation.channel_id == SalesChannel.id)
        .where(PriceRecommendation.product_id == product.id)
        .order_by(PriceRecommendation.created_at.desc())
        .limit(20)
    ).all()
    rec_ids = [rec.id for rec, _ in rec_rows]
    approvals_by_rec: dict[UUID, list[PriceApproval]] = {rid: [] for rid in rec_ids}
    if rec_ids:
        for approval in db.scalars(
            select(PriceApproval)
            .where(PriceApproval.recommendation_id.in_(rec_ids))
            .order_by(PriceApproval.decided_at.desc())
        ).all():
            approvals_by_rec[approval.recommendation_id].append(approval)

    recommendations = [
        serialize_recommendation(
            db,
            rec,
            product=product,
            channel=channel,
            approvals=approvals_by_rec.get(rec.id, []),
        )
        for rec, channel in rec_rows
    ]

    return Envelope(
        data=ProductDetailRead(
            product=product_read,
            inventory=inventory_read,
            recommendations=recommendations,
            listings=listings,
        )
    )


@router.patch("/products/{product_id}", response_model=Envelope[ProductRead])
def update_product(
    product_id: UUID,
    payload: ProductUpdate,
    current_user: User = Depends(require_permission(Permission.PRODUCT_WRITE)),
    db: Session = Depends(get_db),
) -> Envelope[ProductRead]:
    """Update SKU metadata, category, supplier, list price, or status."""
    product = db.get(Product, product_id)
    if product is None:
        raise NotFoundError("Không tìm thấy sản phẩm.")

    updates = payload.model_dump(exclude_unset=True)
    if "category_id" in updates and db.get(Category, updates["category_id"]) is None:
        raise NotFoundError("Không tìm thấy danh mục sản phẩm.")
    if (
        "primary_supplier_id" in updates
        and updates["primary_supplier_id"] is not None
        and db.get(Supplier, updates["primary_supplier_id"]) is None
    ):
        raise NotFoundError("Không tìm thấy nhà cung cấp.")

    before = f"{product.sku_code}@{product.current_price} ({product.status})"
    for field, value in updates.items():
        if field == "current_price" and value is not None:
            setattr(product, field, _money(value))
        else:
            setattr(product, field, value)

    if updates:
        record_audit_log(
            db,
            actor=current_user.full_name,
            action="UPDATE_PRODUCT",
            resource_type="product",
            before_summary=before,
            after_summary=f"{product.sku_code}@{product.current_price} ({product.status})",
        )
        db.commit()
        db.refresh(product)
    return Envelope(data=_load_product_read(db, product))


@router.patch("/products/{product_id}/costs", response_model=Envelope[ProductRead])
def update_product_costs(
    product_id: UUID,
    payload: CostComponentUpdate,
    current_user: User = Depends(require_permission(Permission.PRODUCT_WRITE)),
    db: Session = Depends(get_db),
) -> Envelope[ProductRead]:
    """Upsert unit cost breakdown for a SKU."""
    product = db.get(Product, product_id)
    if product is None:
        raise NotFoundError("Không tìm thấy sản phẩm.")

    cost = db.scalar(select(CostComponent).where(CostComponent.product_id == product.id))
    before_total = (
        Decimal(cost.purchase_cost + cost.inbound_cost + cost.packaging_cost + cost.other_cost)
        if cost is not None
        else Decimal("0.00")
    )
    if cost is None:
        cost = CostComponent(product_id=product.id)
        db.add(cost)

    cost.purchase_cost = _money(payload.purchase_cost)
    cost.inbound_cost = _money(payload.inbound_cost)
    cost.packaging_cost = _money(payload.packaging_cost)
    cost.other_cost = _money(payload.other_cost)
    after_total = (
        cost.purchase_cost + cost.inbound_cost + cost.packaging_cost + cost.other_cost
    ).quantize(Decimal("0.01"))

    record_audit_log(
        db,
        actor=current_user.full_name,
        action="UPDATE_PRODUCT_COSTS",
        resource_type="cost_component",
        before_summary=f"{product.sku_code}:{before_total}",
        after_summary=f"{product.sku_code}:{after_total}",
    )
    db.commit()
    return Envelope(data=_load_product_read(db, product))


# ---------------------------------------------------------------------------
# Inventory
# ---------------------------------------------------------------------------


@router.get("/inventory", response_model=Envelope[list[InventoryRead]])
def list_inventory(
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200, alias="pageSize"),
    q: str | None = Query(default=None),
    low_stock_only: bool = Query(default=False, alias="lowStockOnly"),
    _: User = Depends(require_permission(Permission.INVENTORY_READ)),
    db: Session = Depends(get_db),
) -> Envelope[list[InventoryRead]]:
    """Return paginated warehouse inventory balances."""
    filters = []
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        filters.append(
            or_(
                Product.sku_code.ilike(pattern),
                Product.name.ilike(pattern),
                Inventory.warehouse_name.ilike(pattern),
            )
        )
    if low_stock_only:
        filters.append((Inventory.on_hand_qty - Inventory.reserved_qty) <= Inventory.reorder_point)

    total = int(
        db.scalar(
            select(func.count())
            .select_from(Inventory)
            .join(Product, Inventory.product_id == Product.id)
            .where(*filters)
        )
        or 0
    )
    total_pages = max(1, math.ceil(total / page_size))

    rows = db.execute(
        select(Inventory, Product)
        .join(Product, Inventory.product_id == Product.id)
        .where(*filters)
        .order_by(Product.sku_code.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    return Envelope(
        data=[_serialize_inventory(inv, prod) for inv, prod in rows],
        meta=PageMeta(
            page=page,
            page_size=page_size,
            total=total,
            total_pages=total_pages,
        ),
    )


@router.patch("/inventory/{product_id}", response_model=Envelope[InventoryRead])
def update_inventory(
    product_id: UUID,
    payload: InventoryUpdate,
    current_user: User = Depends(require_permission(Permission.INVENTORY_WRITE)),
    db: Session = Depends(get_db),
) -> Envelope[InventoryRead]:
    """Adjust inventory quantities or reorder point for a SKU."""
    product = db.get(Product, product_id)
    if product is None:
        raise NotFoundError("Không tìm thấy sản phẩm.")

    inventory = db.scalar(select(Inventory).where(Inventory.product_id == product.id))
    if inventory is None:
        inventory = Inventory(product_id=product.id)
        db.add(inventory)
        db.flush()

    before = f"{product.sku_code}:onHand={inventory.on_hand_qty},reserved={inventory.reserved_qty}"
    updates = payload.model_dump(exclude_unset=True)
    for field, value in updates.items():
        setattr(inventory, field, value)

    if inventory.reserved_qty > inventory.on_hand_qty:
        raise ConflictError(
            "Số lượng giữ chỗ (reservedQty) không được vượt quá tồn kho (onHandQty)."
        )

    if updates:
        record_audit_log(
            db,
            actor=current_user.full_name,
            action="UPDATE_INVENTORY",
            resource_type="inventory",
            before_summary=before,
            after_summary=(
                f"{product.sku_code}:onHand={inventory.on_hand_qty},reserved={inventory.reserved_qty}"
            ),
        )
        db.commit()
        db.refresh(inventory)
    return Envelope(data=_serialize_inventory(inventory, product))


# ---------------------------------------------------------------------------
# Channel Listings (SKU <-> Marketplace mappings)
# ---------------------------------------------------------------------------


@router.get("/channel-listings", response_model=Envelope[list[ChannelListingRead]])
def list_channel_listings(
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=200, alias="pageSize"),
    q: str | None = Query(default=None),
    channel_id: UUID | None = Query(default=None, alias="channelId"),
    sync_status: str | None = Query(default=None, alias="syncStatus"),
    _: User = Depends(require_permission(Permission.CHANNEL_READ)),
    db: Session = Depends(get_db),
) -> Envelope[list[ChannelListingRead]]:
    """Return paginated SKU-to-channel listing mappings."""
    filters = []
    if q and q.strip():
        pattern = f"%{q.strip()}%"
        filters.append(
            or_(
                Product.sku_code.ilike(pattern),
                Product.name.ilike(pattern),
                ChannelProduct.external_listing_id.ilike(pattern),
                ChannelProduct.external_sku.ilike(pattern),
            )
        )
    if channel_id is not None:
        filters.append(ChannelProduct.channel_id == channel_id)
    if sync_status and sync_status.strip():
        filters.append(ChannelProduct.sync_status == sync_status.strip().upper())

    total = int(
        db.scalar(
            select(func.count())
            .select_from(ChannelProduct)
            .join(Product, ChannelProduct.product_id == Product.id)
            .where(*filters)
        )
        or 0
    )
    total_pages = max(1, math.ceil(total / page_size))

    rows = db.execute(
        select(ChannelProduct, Product, SalesChannel)
        .join(Product, ChannelProduct.product_id == Product.id)
        .join(SalesChannel, ChannelProduct.channel_id == SalesChannel.id)
        .where(*filters)
        .order_by(Product.sku_code.asc(), SalesChannel.name.asc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    ).all()

    return Envelope(
        data=[_serialize_listing(listing, prod, channel) for listing, prod, channel in rows],
        meta=PageMeta(
            page=page,
            page_size=page_size,
            total=total,
            total_pages=total_pages,
        ),
    )


@router.post(
    "/channel-listings",
    response_model=Envelope[ChannelListingRead],
    status_code=status.HTTP_201_CREATED,
)
def create_channel_listing(
    payload: ChannelListingCreate,
    current_user: User = Depends(require_permission(Permission.CHANNEL_WRITE)),
    db: Session = Depends(get_db),
) -> Envelope[ChannelListingRead]:
    """Create a mapping between an internal SKU and a marketplace channel."""
    product = db.get(Product, payload.product_id)
    if product is None:
        raise NotFoundError("Không tìm thấy sản phẩm.")
    channel = db.get(SalesChannel, payload.channel_id)
    if channel is None:
        raise NotFoundError("Không tìm thấy kênh bán.")

    listing = ChannelProduct(
        product_id=product.id,
        channel_id=channel.id,
        external_listing_id=payload.external_listing_id,
        external_sku=payload.external_sku,
        external_url=payload.external_url,
        current_price=_money(payload.current_price),
        sync_status=payload.sync_status,
        last_synced_at=utc_now() if payload.sync_status == "SYNCED" else None,
    )
    db.add(listing)
    record_audit_log(
        db,
        actor=current_user.full_name,
        action="CREATE_CHANNEL_LISTING",
        resource_type="channel_product",
        after_summary=f"{product.sku_code} -> {channel.code} ({listing.external_listing_id})",
    )
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise ConflictError("Sản phẩm đã được ánh xạ với kênh bán này.") from exc
    db.refresh(listing)
    return Envelope(data=_serialize_listing(listing, product, channel))


@router.patch("/channel-listings/{listing_id}", response_model=Envelope[ChannelListingRead])
def update_channel_listing(
    listing_id: UUID,
    payload: ChannelListingUpdate,
    current_user: User = Depends(require_permission(Permission.CHANNEL_WRITE)),
    db: Session = Depends(get_db),
) -> Envelope[ChannelListingRead]:
    """Update external listing ID, channel price, or sync status."""
    listing = db.get(ChannelProduct, listing_id)
    if listing is None:
        raise NotFoundError("Không tìm thấy ánh xạ kênh bán.")
    product = db.get(Product, listing.product_id)
    channel = db.get(SalesChannel, listing.channel_id)
    if product is None or channel is None:
        raise NotFoundError("Dữ liệu sản phẩm hoặc kênh bán không tồn tại.")

    updates = payload.model_dump(exclude_unset=True)
    before = f"{product.sku_code}@{listing.current_price} ({listing.sync_status})"
    for field, value in updates.items():
        if field == "current_price" and value is not None:
            setattr(listing, field, _money(value))
        else:
            setattr(listing, field, value)
    if updates.get("sync_status") == "SYNCED":
        listing.last_synced_at = utc_now()

    if updates:
        record_audit_log(
            db,
            actor=current_user.full_name,
            action="UPDATE_CHANNEL_LISTING",
            resource_type="channel_product",
            before_summary=before,
            after_summary=f"{product.sku_code}@{listing.current_price} ({listing.sync_status})",
        )
        db.commit()
        db.refresh(listing)
    return Envelope(data=_serialize_listing(listing, product, channel))
