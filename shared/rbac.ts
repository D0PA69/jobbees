export type UserRole = 'customer' | 'specialist' | 'admin';

export const VALID_ROLES: readonly UserRole[] = ['customer', 'specialist', 'admin'];

export type Permission =
  | 'atelier:access'
  | 'profile:own:read'
  | 'profile:own:write'
  | 'jobs:own:read'
  | 'jobs:own:write'
  | 'jobs:delegate'
  | 'interviews:own'
  | 'billing:own'
  | 'specialist:desk:access'
  | 'specialist:tasks:read'
  | 'specialist:tasks:fulfill'
  | 'consultations:manage'
  | 'support:tickets:manage'
  | 'admin:panel:access'
  | 'admin:users:read'
  | 'admin:roles:assign'
  | 'admin:tasks:assign'
  | 'admin:audit:read'
  | 'admin:jobs:override'
  | 'admin:payments:refund';

const CUSTOMER_PERMISSIONS: Permission[] = [
  'atelier:access',
  'profile:own:read',
  'profile:own:write',
  'jobs:own:read',
  'jobs:own:write',
  'jobs:delegate',
  'interviews:own',
  'billing:own',
];

const SPECIALIST_PERMISSIONS: Permission[] = [
  ...CUSTOMER_PERMISSIONS,
  'specialist:desk:access',
  'specialist:tasks:read',
  'specialist:tasks:fulfill',
  'consultations:manage',
  'support:tickets:manage',
];

const ADMIN_PERMISSIONS: Permission[] = [
  ...SPECIALIST_PERMISSIONS,
  'admin:panel:access',
  'admin:users:read',
  'admin:roles:assign',
  'admin:tasks:assign',
  'admin:audit:read',
  'admin:jobs:override',
  'admin:payments:refund',
];

export const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  customer: new Set(CUSTOMER_PERMISSIONS),
  specialist: new Set(SPECIALIST_PERMISSIONS),
  admin: new Set(ADMIN_PERMISSIONS),
};

export function isValidRole(value: unknown): value is UserRole {
  return typeof value === 'string' && (VALID_ROLES as readonly string[]).includes(value);
}

export function hasPermission(role: UserRole | null | undefined, permission: Permission): boolean {
  if (!role || !isValidRole(role)) return false;
  return ROLE_PERMISSIONS[role].has(permission);
}

export function canAccessSpecialistDesk(role: UserRole | null | undefined): boolean {
  return hasPermission(role, 'specialist:desk:access');
}

export function canAccessAdminPanel(role: UserRole | null | undefined): boolean {
  return hasPermission(role, 'admin:panel:access');
}

export const ROUTES = {
  HOME: '/',
  LOGIN: '/login',
  REGISTER: '/register',
  ATELIER: '/client-atelier',
  SPECIALIST: '/specialist-desk',
  ADMIN: '/admin',
} as const;

export const ROLE_LABELS: Record<UserRole, string> = {
  customer: 'Customer',
  specialist: 'Career Specialist',
  admin: 'Administrator',
};
