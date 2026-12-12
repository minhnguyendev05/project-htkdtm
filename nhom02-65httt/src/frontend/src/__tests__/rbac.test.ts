import { describe, expect, it } from 'vitest';
import { ROLE_LABELS, can } from '@/lib/rbac';

describe('RBAC client permission gates', () => {
  it('grants full permissions to ADMIN', () => {
    expect(can('ADMIN', 'user.manage')).toBe(true);
    expect(can('ADMIN', 'settings.write')).toBe(true);
    expect(can('ADMIN', 'pricing.approve')).toBe(true);
  });

  it('enforces role boundaries for MANAGER, PRICING_ANALYST, INVENTORY_STAFF, and VIEWER', () => {
    expect(can('MANAGER', 'pricing.approve')).toBe(true);
    expect(can('MANAGER', 'user.manage')).toBe(false);

    expect(can('PRICING_ANALYST', 'pricing.run')).toBe(true);
    expect(can('PRICING_ANALYST', 'competitor.write')).toBe(true);
    expect(can('PRICING_ANALYST', 'pricing.approve')).toBe(false);

    expect(can('INVENTORY_STAFF', 'product.write')).toBe(true);
    expect(can('INVENTORY_STAFF', 'inventory.write')).toBe(true);
    expect(can('INVENTORY_STAFF', 'pricing.run')).toBe(false);

    expect(can('VIEWER', 'bi.read')).toBe(true);
    expect(can('VIEWER', 'product.write')).toBe(false);
    expect(can(undefined, 'bi.read')).toBe(false);
  });

  it('provides Vietnamese labels for all 5 roles', () => {
    expect(Object.keys(ROLE_LABELS)).toHaveLength(5);
    expect(ROLE_LABELS.MANAGER).toBe('Quản lý');
  });
});
