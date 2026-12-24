/**
 * Permission catalog (the *set of permissions that exist*). Which role holds which permission is data
 * (RolePermission) and is editable by the Super Admin; SUPER_ADMIN always receives every permission.
 */
export interface PermissionDef {
  code: string;
  module: string;
  description: string;
}

const p = (code: string, description: string): PermissionDef => ({ code, module: code.split('.')[0], description });

export const PERMISSIONS: PermissionDef[] = [
  p('dashboard.view', 'View dashboards'),

  p('config.view', 'View platform configuration'),
  p('config.edit', 'Create and change configuration'),
  p('config.approve', 'Approve or reject sensitive configuration changes'),
  p('config.owner.edit', 'Change configuration for own owner / buses / trips'),

  p('owners.view', 'View bus owners'),
  p('owners.create', 'Register bus owners'),
  p('owners.edit', 'Edit owner profile, contacts, bank accounts and documents'),
  p('owners.verify', 'Verify owners and their documents'),
  p('owners.suspend', 'Suspend, deactivate and reactivate owners'),
  p('owners.approve', 'Approve or reject owner onboarding and sensitive owner changes (never your own submission)'),
  p('owners.kyc.view', 'View unmasked PAN and GSTIN of owners'),
  p('owners.documents.view', 'View and download owner KYC documents'),
  p('owners.bank.view', 'View full bank account details'),
  p('owners.self.edit', 'Manage own owner profile contacts and documents (owner self-service)'),

  p('agreements.view', 'View commercial agreements'),
  p('agreements.create', 'Create and edit agreement drafts'),
  p('agreements.approve', 'Approve agreement versions'),
  p('agreements.accept', 'Accept own commercial agreement on behalf of the owner'),
  p('agreements.terminate', 'Terminate commercial agreements'),

  p('pricing.view', 'View pricing rules'),
  p('pricing.manage', 'Create, edit and delete platform-wide and any owner\'s pricing rules'),
  p('pricing.owner.manage', 'Create, edit and delete the pricing rules of your own owner (subject to the owner-rule setting and approval)'),
  p('pricing.approve', 'Approve pricing rules'),

  p('roles.view', 'View roles and permissions'),
  p('roles.manage', 'Create and edit custom roles and permission assignments'),
  p('users.manage', 'Create and manage staff user accounts'),

  p('routes.view', 'View routes, cities and points'),
  p('routes.manage', 'Create and edit cities, routes and points'),

  p('buses.view', 'View buses'),
  p('buses.manage', 'Create, edit and deactivate buses'),
  p('buses.approve', 'Approve or reject buses and their documents (the platform decides what may operate)'),
  p('layouts.view', 'View seat layouts'),
  p('layouts.manage', 'Create seat layouts'),
  p('fleet.view', 'View fleet documents, maintenance and alerts'),
  p('fleet.manage', 'Manage fleet documents and maintenance'),
  p('staff.view', 'View drivers and conductors'),
  p('staff.manage', 'Manage drivers, conductors and assignments'),

  p('trips.view', 'View trips'),
  p('trips.manage', 'Create, edit and deactivate trips; request cancellation or rescheduling of booked trips'),
  p('trips.approve', 'Approve or reject trip cancellation and rescheduling requests'),
  p('seats.view', 'View seat maps'),
  p('seats.manage', 'Block and release seats'),

  p('bookings.view', 'View bookings'),
  p('bookings.create', 'Create admin, offline, walk-in and agent bookings'),
  p('bookings.manage', 'Cancel, modify and refund bookings'),
  p('bookings.view_all', 'See every booking of your scope (without it only bookings you created yourself are listed)'),
  p('bookings.verify', 'Verify tickets at boarding'),
  p('passengers.view', 'See passenger names, contact details, manifests and tickets (without it they are masked)'),

  p('finance.view', 'View ledger and financial transactions'),
  p('finance.settings', 'Manage financial settings and expense categories'),
  p('expenses.create', 'Record and submit expenses'),
  p('expenses.approve', 'Approve or reject expenses'),
  p('settlements.view', 'View settlements'),
  p('settlements.manage', 'Create settlements'),
  p('settlements.approve', 'Approve settlements for payout'),
  p('settlements.payout', 'Initiate, confirm, fail or reverse settlement payouts (platform finance)'),

  p('payments.view', 'View payments, gateway status and webhook events of your scope'),
  p('payments.manage', 'Re-check payments with the gateway and retry failed refunds (platform finance)'),
  p('refunds.view', 'View refunds and refund requests of your scope'),
  p('refunds.request', 'Request a full or partial refund for a booking'),
  p('refunds.approve', 'Approve or reject refund requests (independent of the requester)'),
  p('reconciliation.view', 'View reconciliation exceptions and adjustment requests'),
  p('reconciliation.manage', 'Run reconciliation, resolve exceptions and request adjustments'),
  p('reconciliation.approve', 'Approve or reject financial adjustment requests'),

  p('reports.view', 'View operational reports'),
  p('reports.financial', 'View financial reports'),
  p('reports.export', 'Export reports'),

  p('audit.view', 'View audit logs'),
  p('integrations.view', 'View integrations'),
  p('integrations.manage', 'Enable, disable and configure integrations'),
  p('notifications.manage', 'Manage notification templates'),
];

export interface SystemRoleDef {
  name: string;
  description: string;
  scope: 'PLATFORM' | 'OWNER';
  /** Initial grants when the role is first created. '*' = every permission. */
  permissions: string[] | '*';
}

export const SYSTEM_ROLES: SystemRoleDef[] = [
  { name: 'SUPER_ADMIN', description: 'Platform super administrator', scope: 'PLATFORM', permissions: '*' },
  {
    name: 'BUS_OWNER',
    description: 'Bus owner – manages own fleet, trips, finances and staff',
    scope: 'OWNER',
    permissions: [
      'dashboard.view', 'config.view', 'config.owner.edit', 'owners.self.edit', 'agreements.view', 'agreements.accept', 'pricing.view', 'pricing.owner.manage', 'routes.view',
      'buses.view', 'buses.manage', 'layouts.view', 'layouts.manage', 'fleet.view', 'fleet.manage', 'staff.view', 'staff.manage',
      'trips.view', 'trips.manage', 'seats.view', 'seats.manage', 'bookings.view', 'bookings.create', 'bookings.manage', 'bookings.view_all', 'bookings.verify', 'passengers.view',
      'finance.view', 'expenses.create', 'expenses.approve', 'settlements.view', 'payments.view', 'refunds.view', 'refunds.request', 'reports.view', 'reports.financial', 'reports.export', 'users.manage',
    ],
  },
  {
    name: 'OPERATIONS_MANAGER',
    description: 'Runs day-to-day operations for an owner',
    scope: 'OWNER',
    permissions: [
      'dashboard.view', 'routes.view', 'buses.view', 'layouts.view', 'fleet.view', 'fleet.manage', 'staff.view', 'staff.manage',
      'trips.view', 'trips.manage', 'seats.view', 'seats.manage', 'bookings.view', 'bookings.create', 'bookings.manage', 'bookings.view_all', 'bookings.verify', 'passengers.view', 'reports.view',
    ],
  },
  {
    name: 'ACCOUNTANT',
    description: 'Financial records, expenses and settlements for an owner',
    scope: 'OWNER',
    permissions: [
      'dashboard.view', 'buses.view', 'trips.view', 'bookings.view', 'bookings.view_all', 'finance.view', 'expenses.create', 'settlements.view', 'payments.view', 'refunds.view',
      'reports.view', 'reports.financial', 'reports.export', 'agreements.view',
    ],
  },
  {
    name: 'CONDUCTOR',
    description: 'On-board staff – verifies tickets and views manifests',
    scope: 'OWNER',
    permissions: ['trips.view', 'seats.view', 'bookings.view', 'bookings.view_all', 'bookings.verify', 'passengers.view'],
  },
  {
    name: 'BOOKING_AGENT',
    description: 'Sells tickets for an owner (counter / agent bookings); sees passengers only of the bookings it works with',
    scope: 'OWNER',
    permissions: ['dashboard.view', 'routes.view', 'trips.view', 'seats.view', 'bookings.view', 'bookings.create', 'passengers.view'],
  },
  { name: 'CUSTOMER', description: 'Bus customer', scope: 'PLATFORM', permissions: [] },
];

/**
 * When a permission is introduced, roles that hold the permission named here receive it too, so introducing a finer-grained
 * permission never silently removes access that existing (including custom) roles already had.
 */
export const IMPLIED_BY: Record<string, string> = { 'bookings.view_all': 'bookings.view' };
