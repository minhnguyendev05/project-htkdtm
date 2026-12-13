"""Sales channel, fee configuration, and connection test schemas."""

from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import Field, model_validator

from app.schemas.common import ApiModel


class ChannelRead(ApiModel):
    """Sales channel representation matching frontend Channel shape."""

    id: UUID
    code: str
    name: str
    integration_mode: str
    connection_status: str
    is_active: bool
    listing_count: int
    fee_rate: Decimal


class ChannelFeeComponentRead(ApiModel):
    """Individual fee component inside a channel fee configuration."""

    name: str
    type: Literal["PERCENT", "FIXED"] = "PERCENT"
    value: Decimal
    verified: bool = True


class ChannelFeeRead(ApiModel):
    """Channel fee configuration matching frontend ChannelFee shape."""

    channel_id: UUID
    channel_name: str
    total_rate: Decimal
    effective_from: datetime
    source: str
    components: list[ChannelFeeComponentRead]


class ChannelFeeUpdate(ApiModel):
    """Payload to update channel percentage fee components."""

    platform_fee_rate: Decimal = Field(ge=Decimal("0"), le=Decimal("0.5"))
    payment_fee_rate: Decimal = Field(ge=Decimal("0"), le=Decimal("0.5"))
    service_fee_rate: Decimal = Field(ge=Decimal("0"), le=Decimal("0.5"))
    source: str | None = Field(default=None, max_length=150)

    @model_validator(mode="after")
    def _validate_total_rate(self) -> ChannelFeeUpdate:
        total = self.platform_fee_rate + self.payment_fee_rate + self.service_fee_rate
        if total >= Decimal("1"):
            raise ValueError("Tổng tỷ lệ phí kênh bán phải nhỏ hơn 100%.")
        return self


class ConnectionTestRead(ApiModel):
    """Adapter connection check response matching frontend ConnectionTest shape."""

    ok: bool
    mode: str
    message: str
    checked_at: datetime
