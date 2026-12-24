import { describe, expect, it } from 'vitest';
import { buildCrumbs, visibleNav } from './nav-utils';

const IMPLEMENTED = ['', 'owners', 'owners/:id', 'agreements', 'finance', 'fleet', 'config', 'audit'];
const labels = (perms: string[]) => visibleNav(perms, IMPLEMENTED).map((n) => n.label);

describe('owner-scoped sidebar', () => {
  const impl = ['', 'owners', 'bookings', 'sell', 'trips', 'expenses'];
  it('calls the owners entry "My business" for owner-bound users only', () => {
    expect(visibleNav(['owners.self.edit'], impl, true).map((n) => n.label)).toEqual(['My business']);
    expect(visibleNav(['owners.view'], impl, false).map((n) => n.label)).toEqual(['Bus owners']);
  });

  it('shows the sales screen only to users who can create bookings (booking agents), not to read-only roles', () => {
    expect(visibleNav(['bookings.view', 'bookings.create'], impl, true).map((n) => n.to)).toEqual(['/bookings', '/sell']);
    expect(visibleNav(['bookings.view'], impl, true).map((n) => n.to)).toEqual(['/bookings']);
  });

  it('shows expenses to anyone who records, approves or views finance', () => {
    expect(visibleNav(['expenses.create'], impl, true).map((n) => n.to)).toEqual(['/expenses']);
    expect(visibleNav(['finance.view'], impl, true).map((n) => n.to)).toEqual(['/expenses']);
  });
});

describe('sidebar visibility', () => {
  it('shows an item only when its screen exists AND the user holds one of its permissions', () => {
    expect(labels(['owners.view'])).toEqual(['Bus owners']);
    expect(labels(['finance.view'])).toEqual(['Finance']);
    expect(labels(['settlements.view'])).toEqual(['Finance']);
  });

  it('never lists a screen that is not implemented, even for a user who holds the permission', () => {
    // pricing / expenses / integrations / templates have navigation entries but no screen yet
    expect(labels(['pricing.view', 'expenses.approve', 'integrations.view', 'notifications.manage'])).toEqual([]);
  });

  it('shows nothing for a user without permissions', () => {
    expect(labels([])).toEqual([]);
  });

  it('lets an owner user reach their own record through owners.self.edit', () => {
    expect(labels(['owners.self.edit'])).toEqual(['Bus owners']);
  });

  it('hides platform-only screens from an owner-style permission set', () => {
    const owner = ['dashboard.view', 'owners.self.edit', 'agreements.view', 'fleet.view', 'finance.view'];
    expect(labels(owner)).toEqual(['Dashboard', 'Fleet alerts', 'Bus owners', 'Agreements', 'Finance']);
    expect(labels(owner)).not.toContain('Audit log');
    expect(labels(owner)).not.toContain('Configuration');
  });
});

describe('breadcrumbs', () => {
  it('has only Home on the dashboard', () => {
    expect(buildCrumbs('/', null)).toEqual([{ label: 'Home', to: '/' }]);
  });

  it('uses sidebar labels for the first segment and links every crumb except the last', () => {
    expect(buildCrumbs('/owners', null)).toEqual([{ label: 'Home', to: '/' }, { label: 'Bus owners' }]);
  });

  it('replaces an id with the record name supplied by the page, falling back to "Details"', () => {
    const id = '6f1c2a3e-4b5d-4e6f-8a9b-0c1d2e3f4a5b';
    expect(buildCrumbs(`/owners/${id}`, 'Sharma Travels')).toEqual([{ label: 'Home', to: '/' }, { label: 'Bus owners', to: '/owners' }, { label: 'Sharma Travels' }]);
    expect(buildCrumbs(`/agreements/${id}`, null).at(-1)).toEqual({ label: 'Details' });
  });

  it('prettifies unknown segments', () => {
    expect(buildCrumbs('/agreements/new', null).at(-1)).toEqual({ label: 'New' });
  });
});
