/* Role-Based Access Control (RBAC) catalog and permission evaluation for standalone admins. */

export const PERMISSIONS = Object.freeze([
  Object.freeze({ id: 'overview.read', group: 'overview', label: 'View overview' }),
  Object.freeze({ id: 'users.read', group: 'users', label: 'View users' }),
  Object.freeze({ id: 'users.write', group: 'users', label: 'Edit users' }),
  Object.freeze({ id: 'users.suspend', group: 'users', label: 'Suspend & restore users' }),
  Object.freeze({ id: 'users.delete', group: 'users', label: 'Delete users' }),
  Object.freeze({ id: 'auth.read', group: 'auth', label: 'View auth & password resets' }),
  Object.freeze({ id: 'auth.manage', group: 'auth', label: 'Manage auth policy & credentials' }),
  Object.freeze({ id: 'sessions.revoke', group: 'auth', label: 'Revoke sessions' }),
  Object.freeze({ id: 'contacts.read', group: 'contacts', label: 'View contact verifications' }),
  Object.freeze({ id: 'contacts.verify_exception', group: 'contacts', label: 'Grant contact verification exceptions' }),
  Object.freeze({ id: 'subscriptions.read', group: 'billing', label: 'View subscriptions' }),
  Object.freeze({ id: 'subscriptions.manage', group: 'billing', label: 'Manage subscriptions & plans' }),
  Object.freeze({ id: 'payments.read', group: 'billing', label: 'View payments' }),
  Object.freeze({ id: 'payments.refund', group: 'billing', label: 'Issue payment refunds' }),
  Object.freeze({ id: 'notifications.read', group: 'notifications', label: 'View notifications' }),
  Object.freeze({ id: 'notifications.manage', group: 'notifications', label: 'Manage notification settings' }),
  Object.freeze({ id: 'campaigns.manage', group: 'notifications', label: 'Send & manage campaigns' }),
  Object.freeze({ id: 'catalogue.read', group: 'content', label: 'View exercise & workout catalogue' }),
  Object.freeze({ id: 'catalogue.manage', group: 'content', label: 'Manage catalogue & shared library' }),
  Object.freeze({ id: 'coach.read', group: 'coach', label: 'View AI coach settings & jobs' }),
  Object.freeze({ id: 'coach.manage', group: 'coach', label: 'Manage AI coach settings' }),
  Object.freeze({ id: 'settings.read', group: 'settings', label: 'View site & brand settings' }),
  Object.freeze({ id: 'settings.manage', group: 'settings', label: 'Manage site & brand settings' }),
  Object.freeze({ id: 'analytics.read', group: 'analytics', label: 'View analytics' }),
  Object.freeze({ id: 'roles.read', group: 'rbac', label: 'View admin roles & accounts' }),
  Object.freeze({ id: 'roles.manage', group: 'rbac', label: 'Manage admin roles & accounts' }),
  Object.freeze({ id: 'security.read', group: 'security', label: 'View security center & audit logs' }),
  Object.freeze({ id: 'security.manage', group: 'security', label: 'Manage security center & audit logs' }),
  Object.freeze({ id: 'backups.read', group: 'backups', label: 'View backups' }),
  Object.freeze({ id: 'backups.manage', group: 'backups', label: 'Manage backups & restores' }),
]);

const PERMISSION_IDS = PERMISSIONS.map(p => p.id);
const PERMISSION_SET = new Set(PERMISSION_IDS);

// Admin has full operational control except destructive DB restore (backups.manage)
// and admin/role governance (roles.manage), preventing privilege escalation or removing super_admin.
const ADMIN_PERMISSIONS = Object.freeze(
  PERMISSION_IDS.filter(id => id !== 'backups.manage' && id !== 'roles.manage')
);

export const ROLE_IDS = Object.freeze([
  'super_admin',
  'admin',
  'subscription_manager',
  'support_manager',
  'content_manager',
  'finance_manager',
]);

const ROLE_SET = new Set(ROLE_IDS);

export const ROLES = Object.freeze({
  super_admin: Object.freeze({
    id: 'super_admin',
    label: 'Super Admin',
    description: 'Full platform control including role governance and destructive database operations.',
    mutable: false,
    permissions: Object.freeze(['*']),
  }),
  admin: Object.freeze({
    id: 'admin',
    label: 'Admin',
    description: 'Full operational control except destructive database restore and role management.',
    mutable: true,
    permissions: ADMIN_PERMISSIONS,
  }),
  subscription_manager: Object.freeze({
    id: 'subscription_manager',
    label: 'Subscription Manager',
    description: 'Manage plans, user subscriptions, and subscription analytics.',
    mutable: true,
    permissions: Object.freeze([
      'overview.read',
      'users.read',
      'subscriptions.read',
      'subscriptions.manage',
      'payments.read',
      'analytics.read',
    ]),
  }),
  support_manager: Object.freeze({
    id: 'support_manager',
    label: 'Support Manager',
    description: 'Assist users with account status, sessions, contacts, and notifications.',
    mutable: true,
    permissions: Object.freeze([
      'overview.read',
      'users.read',
      'users.write',
      'users.suspend',
      'contacts.read',
      'contacts.verify_exception',
      'auth.read',
      'sessions.revoke',
      'notifications.read',
    ]),
  }),
  content_manager: Object.freeze({
    id: 'content_manager',
    label: 'Content Manager',
    description: 'Manage exercise catalogue, community library, and AI coach configuration.',
    mutable: true,
    permissions: Object.freeze([
      'overview.read',
      'catalogue.read',
      'catalogue.manage',
      'coach.read',
      'coach.manage',
    ]),
  }),
  finance_manager: Object.freeze({
    id: 'finance_manager',
    label: 'Finance Manager',
    description: 'Review payments, issue refunds, and inspect billing analytics.',
    mutable: true,
    permissions: Object.freeze([
      'overview.read',
      'subscriptions.read',
      'payments.read',
      'payments.refund',
      'analytics.read',
    ]),
  }),
});

export function defaultPermissionsForRole(role) {
  if (!ROLE_SET.has(role)) return [];
  if (role === 'super_admin') return [...PERMISSION_IDS];
  return [...ROLES[role].permissions];
}

/**
 * Normalize role permission overrides against the known PERMISSIONS catalog.
 * Accepts either a per-role overrides map ({ [role]: [...] }) or a direct array/Set for `role`.
 */
export function normalizeRolePermissions(overrides, role) {
  if (!ROLE_SET.has(role)) return [];
  if (role === 'super_admin') return [...PERMISSION_IDS];
  const raw = Array.isArray(overrides) || overrides instanceof Set
    ? overrides
    : (overrides && typeof overrides === 'object' ? overrides[role] : undefined);
  if (raw === undefined || raw === null) return defaultPermissionsForRole(role);
  if (!Array.isArray(raw) && !(raw instanceof Set)) return defaultPermissionsForRole(role);
  const chosen = new Set();
  for (const item of raw) {
    if (typeof item === 'string' && PERMISSION_SET.has(item)) chosen.add(item);
  }
  return PERMISSION_IDS.filter(id => chosen.has(id));
}

export function hasPermission(adminOrRolePerms, permission) {
  if (!permission || typeof permission !== 'string' || !adminOrRolePerms) return false;
  if (typeof adminOrRolePerms === 'string') {
    const perms = defaultPermissionsForRole(adminOrRolePerms);
    return perms.includes('*') || perms.includes(permission);
  }
  if (Array.isArray(adminOrRolePerms)) {
    return adminOrRolePerms.includes('*') || adminOrRolePerms.includes(permission);
  }
  if (adminOrRolePerms instanceof Set) {
    return adminOrRolePerms.has('*') || adminOrRolePerms.has(permission);
  }
  if (typeof adminOrRolePerms === 'object') {
    if (adminOrRolePerms.disabled) return false;
    if (adminOrRolePerms.role === 'super_admin') return true;
    if (Array.isArray(adminOrRolePerms.permissions)) {
      return adminOrRolePerms.permissions.includes('*') || adminOrRolePerms.permissions.includes(permission);
    }
    if (adminOrRolePerms.permissions instanceof Set) {
      return adminOrRolePerms.permissions.has('*') || adminOrRolePerms.permissions.has(permission);
    }
    if (typeof adminOrRolePerms.role === 'string') {
      const perms = defaultPermissionsForRole(adminOrRolePerms.role);
      return perms.includes('*') || perms.includes(permission);
    }
  }
  return false;
}
