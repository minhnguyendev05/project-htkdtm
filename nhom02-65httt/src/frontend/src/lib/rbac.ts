import type { Role } from '@/types/domain';

/*
 * UI permission gates aligned with backend `app/core/rbac.py`.
 * Backend enforces every request authoritatively; UI hiding is for UX only.
 */
export const PERMISSIONS = [
  'product.read',
  'product.write',
  'inventory.read',
  'inventory.write',
  'channel.read',
  'channel.write',
  'competitor.read',
  'competitor.write',
  'pricing.read',
  'pricing.run',
  'pricing.approve',
  'rule.read',
  'rule.write',
  'execution.read',
  'execution.retry',
  'execution.run',
  'bi.read',
  'settings.read',
  'settings.write',
  'audit.read',
  'user.manage',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  ADMIN: [...PERMISSIONS],
  MANAGER: [
    'product.read',
    'inventory.read',
    'channel.read',
    'competitor.read',
    'pricing.read',
    'pricing.run',
    'pricing.approve',
    'rule.read',
    'rule.write',
    'execution.read',
    'execution.retry',
    'execution.run',
    'bi.read',
    'settings.read',
    'audit.read',
  ],
  PRICING_ANALYST: [
    'product.read',
    'inventory.read',
    'channel.read',
    'competitor.read',
    'competitor.write',
    'pricing.read',
    'pricing.run',
    'rule.read',
    'rule.write',
    'execution.read',
    'bi.read',
  ],
  INVENTORY_STAFF: [
    'product.read',
    'product.write',
    'inventory.read',
    'inventory.write',
    'channel.read',
    'channel.write',
    'competitor.read',
    'bi.read',
  ],
  VIEWER: [
    'product.read',
    'inventory.read',
    'channel.read',
    'competitor.read',
    'pricing.read',
    'rule.read',
    'execution.read',
    'bi.read',
  ],
};

export function can(role: Role | undefined, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role].includes(permission);
}

export const ROLE_LABELS: Record<Role, string> = {
  ADMIN: 'Quản trị viên',
  MANAGER: 'Quản lý',
  PRICING_ANALYST: 'Chuyên viên định giá',
  INVENTORY_STAFF: 'Nhân viên kho',
  VIEWER: 'Chỉ xem',
};
