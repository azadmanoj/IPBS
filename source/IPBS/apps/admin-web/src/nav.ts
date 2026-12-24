import {
  CreditCard, Banknote, Bus, CalendarClock, ChartColumn, Cog, FileClock, History, LayoutDashboard, Map, Plug, Rows3, ScrollText, ShieldCheck, Tags, Ticket, Truck, Users, UserCog, Wallet, Building2, BadgePercent, FileSignature, PlusCircle,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shown only when the user holds ANY of these permissions (empty = always). */
  anyOf: string[];
  end?: boolean;
  /** Label for owner-bound users (they see their own business, not a list of owners). */
  ownerLabel?: string;
  group: 'Operations' | 'Fleet' | 'Commercial' | 'Finance' | 'Platform';
}

/**
 * Single source for the sidebar. An item is shown only when (1) a screen for it exists in PAGE_ROUTES and (2) the user holds one of
 * its permissions – so planned-but-unbuilt screens never appear as dead links. Permissions are enforced again by the backend.
 */
export const NAV: NavItem[] = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, anyOf: ['dashboard.view'], end: true, group: 'Operations' },
  { to: '/bookings', label: 'Bookings', icon: Ticket, anyOf: ['bookings.view'], group: 'Operations' },
  { to: '/sell', label: 'New booking', icon: PlusCircle, anyOf: ['bookings.create'], group: 'Operations' },
  { to: '/trips', label: 'Trips', icon: CalendarClock, anyOf: ['trips.view'], group: 'Operations' },
  { to: '/routes', label: 'Routes', icon: Map, anyOf: ['routes.view'], group: 'Operations' },

  { to: '/buses', label: 'Buses', icon: Bus, anyOf: ['buses.view'], group: 'Fleet' },
  { to: '/layouts', label: 'Seat layouts', icon: Rows3, anyOf: ['layouts.view'], group: 'Fleet' },
  { to: '/staff', label: 'Drivers & conductors', icon: Users, anyOf: ['staff.view'], group: 'Fleet' },
  { to: '/fleet', label: 'Fleet alerts', icon: Truck, anyOf: ['fleet.view'], group: 'Fleet' },

  { to: '/owners', label: 'Bus owners', ownerLabel: 'My business', icon: Building2, anyOf: ['owners.view', 'owners.self.edit'], group: 'Commercial' },
  { to: '/agreements', label: 'Agreements', icon: FileSignature, anyOf: ['agreements.view'], group: 'Commercial' },
  { to: '/pricing', label: 'Pricing rules', icon: Tags, anyOf: ['pricing.view'], group: 'Commercial' },

  { to: '/finance', label: 'Finance', icon: Wallet, anyOf: ['finance.view', 'settlements.view'], group: 'Finance' },
  { to: '/payments', label: 'Payments & refunds', icon: CreditCard, anyOf: ['payments.view', 'refunds.view'], group: 'Finance' },
  { to: '/expenses', label: 'Expenses', icon: Banknote, anyOf: ['expenses.create', 'expenses.approve', 'finance.view'], group: 'Finance' },
  { to: '/reports', label: 'Reports', icon: ChartColumn, anyOf: ['reports.view'], group: 'Finance' },

  { to: '/config', label: 'Configuration', icon: Cog, anyOf: ['config.view'], group: 'Platform' },
  { to: '/roles', label: 'Roles & permissions', icon: ShieldCheck, anyOf: ['roles.view'], group: 'Platform' },
  { to: '/users', label: 'Staff users', icon: UserCog, anyOf: ['users.manage'], group: 'Platform' },
  { to: '/integrations', label: 'Integrations', icon: Plug, anyOf: ['integrations.view'], group: 'Platform' },
  { to: '/templates', label: 'Notification templates', icon: ScrollText, anyOf: ['notifications.manage'], group: 'Platform' },
  { to: '/audit', label: 'Audit log', icon: History, anyOf: ['audit.view'], group: 'Platform' },
];

export const GROUP_ICONS = { Commercial: BadgePercent, Platform: FileClock };

/** Readable names for path segments that are not sidebar items (used by the breadcrumbs). */
export const SEGMENT_LABELS: Record<string, string> = {
  new: 'New',
  'change-requests': 'Change requests',
  seats: 'Seats',
  manifest: 'Manifest',
  sell: 'New booking',
};
