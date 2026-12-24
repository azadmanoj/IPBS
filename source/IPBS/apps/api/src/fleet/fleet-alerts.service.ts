import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { AuthUser } from '../common/decorators';
import { ownerFilter } from '../common/owner-scope';
import { istJourneyDate } from '../common/utils';
import { NotificationsService } from '../notifications/notifications.service';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';

export type AlertSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM';
export type AlertKind = 'DOCUMENT_EXPIRED' | 'DOCUMENT_EXPIRING' | 'MAINTENANCE_OVERDUE' | 'MAINTENANCE_DUE';

export interface FleetAlert {
  /** Stable identity of the alert; doubles as the idempotency marker for notifications. */
  key: string;
  kind: AlertKind;
  severity: AlertSeverity;
  ownerId: string;
  busId: string;
  busName: string;
  registrationNumber: string;
  entityId: string;
  title: string;
  message: string;
  dueOn: string;
  /** Negative when already expired / overdue. */
  daysLeft: number;
}

const SEVERITY_ORDER: Record<AlertSeverity, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2 };
const DAY = 86_400_000;
const NOTIFICATION_LOCK_KEY = 7_265_001;

/**
 * Severity is derived from the configured alert window, never from fixed numbers:
 * CRITICAL = already expired/overdue, HIGH = inside the second half of the window, MEDIUM = rest of the window.
 */
const severityOf = (daysLeft: number, windowDays: number): AlertSeverity =>
  daysLeft < 0 ? 'CRITICAL' : daysLeft <= windowDays / 2 ? 'HIGH' : 'MEDIUM';

@Injectable()
export class FleetAlertsService {
  private readonly logger = new Logger(FleetAlertsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ConfigEngine,
    private readonly notifications: NotificationsService,
  ) {}

  /** Alerts for active buses. Only the latest document of each type is considered (a renewal supersedes older ones). */
  async computeAlerts(filter: { ownerId?: string; busId?: string } = {}, now = new Date()): Promise<FleetAlert[]> {
    const today = istJourneyDate(now);
    const buses = await this.prisma.bus.findMany({
      where: { isActive: true, ...(filter.ownerId ? { ownerId: filter.ownerId } : {}), ...(filter.busId ? { id: filter.busId } : {}) },
      include: {
        documents: { where: { expiresOn: { not: null } } },
        maintenance: { where: { status: { in: ['SCHEDULED', 'IN_PROGRESS'] } } },
      },
    });

    const windows = new Map<string, { doc: number; maint: number }>();
    const windowFor = async (ownerId: string) => {
      if (!windows.has(ownerId)) {
        const cfg = await this.engine.getMany(['fleet.document_expiry_alert_days', 'fleet.maintenance_alert_days'] as const, { ownerId });
        windows.set(ownerId, { doc: cfg['fleet.document_expiry_alert_days'], maint: cfg['fleet.maintenance_alert_days'] });
      }
      return windows.get(ownerId)!;
    };

    const alerts: FleetAlert[] = [];
    for (const bus of buses) {
      const w = await windowFor(bus.ownerId);
      const base = { ownerId: bus.ownerId, busId: bus.id, busName: bus.name, registrationNumber: bus.registrationNumber };

      const latest = new Map<string, (typeof bus.documents)[number]>();
      for (const d of bus.documents) {
        const slot = d.type === 'OTHER' ? d.id : d.type;
        const cur = latest.get(slot);
        if (!cur || d.expiresOn!.getTime() > cur.expiresOn!.getTime()) latest.set(slot, d);
      }
      for (const d of latest.values()) {
        const daysLeft = Math.round((d.expiresOn!.getTime() - today.getTime()) / DAY);
        if (daysLeft > w.doc) continue;
        const dueOn = d.expiresOn!.toISOString().slice(0, 10);
        const expired = daysLeft < 0;
        alerts.push({
          ...base,
          key: `${expired ? 'DOCUMENT_EXPIRED' : 'DOCUMENT_EXPIRING'}:${d.id}:${dueOn}`,
          kind: expired ? 'DOCUMENT_EXPIRED' : 'DOCUMENT_EXPIRING',
          severity: severityOf(daysLeft, w.doc),
          entityId: d.id,
          title: expired ? `${d.type} expired – ${bus.registrationNumber}` : `${d.type} expiring – ${bus.registrationNumber}`,
          message: expired
            ? `${d.type} document${d.number ? ` ${d.number}` : ''} of ${bus.name} expired on ${dueOn}.`
            : `${d.type} document${d.number ? ` ${d.number}` : ''} of ${bus.name} expires on ${dueOn} (${daysLeft} day(s) left).`,
          dueOn,
          daysLeft,
        });
      }

      for (const m of bus.maintenance) {
        const daysLeft = Math.round((m.dueOn.getTime() - today.getTime()) / DAY);
        if (daysLeft > w.maint) continue;
        const dueOn = m.dueOn.toISOString().slice(0, 10);
        const overdue = daysLeft < 0;
        alerts.push({
          ...base,
          key: `${overdue ? 'MAINTENANCE_OVERDUE' : 'MAINTENANCE_DUE'}:${m.id}:${dueOn}`,
          kind: overdue ? 'MAINTENANCE_OVERDUE' : 'MAINTENANCE_DUE',
          severity: severityOf(daysLeft, w.maint),
          entityId: m.id,
          title: overdue ? `Maintenance overdue – ${bus.registrationNumber}` : `Maintenance due – ${bus.registrationNumber}`,
          message: overdue
            ? `"${m.title}" for ${bus.name} was due on ${dueOn}.`
            : `"${m.title}" for ${bus.name} is due on ${dueOn} (${daysLeft} day(s) left).`,
          dueOn,
          daysLeft,
        });
      }
    }
    return alerts.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.daysLeft - b.daysLeft || a.key.localeCompare(b.key));
  }

  async alerts(user: AuthUser, q: { ownerId?: string; severity?: AlertSeverity; busId?: string }) {
    const ownerId = ownerFilter(user, q.ownerId);
    const all = await this.computeAlerts({ ownerId, busId: q.busId });
    const items = q.severity ? all.filter((a) => a.severity === q.severity) : all;
    return {
      total: items.length,
      bySeverity: { CRITICAL: items.filter((a) => a.severity === 'CRITICAL').length, HIGH: items.filter((a) => a.severity === 'HIGH').length, MEDIUM: items.filter((a) => a.severity === 'MEDIUM').length },
      items,
    };
  }

  /** Owner-isolated fleet overview; platform users get one entry per owner plus totals. */
  async summary(user: AuthUser, requestedOwnerId?: string) {
    const ownerId = ownerFilter(user, requestedOwnerId);
    const [buses, alerts, openMaintenance] = await Promise.all([
      this.prisma.bus.groupBy({ by: ['ownerId', 'isActive'], where: ownerId ? { ownerId } : {}, _count: { _all: true } }),
      this.computeAlerts({ ownerId }),
      this.prisma.maintenanceSchedule.groupBy({
        by: ['status'],
        where: { status: { in: ['SCHEDULED', 'IN_PROGRESS'] }, bus: ownerId ? { ownerId } : {} },
        _count: { _all: true },
      }),
    ]);
    const owners = await this.prisma.busOwner.findMany({
      where: ownerId ? { id: ownerId } : { buses: { some: {} } },
      select: { id: true, displayName: true },
      orderBy: { displayName: 'asc' },
    });
    const rows = owners.map((o) => {
      const mine = alerts.filter((a) => a.ownerId === o.id);
      const count = (k: AlertKind) => mine.filter((a) => a.kind === k).length;
      return {
        ownerId: o.id,
        ownerName: o.displayName,
        buses: {
          total: buses.filter((b) => b.ownerId === o.id).reduce((n, b) => n + b._count._all, 0),
          active: buses.filter((b) => b.ownerId === o.id && b.isActive).reduce((n, b) => n + b._count._all, 0),
        },
        documents: { expired: count('DOCUMENT_EXPIRED'), expiring: count('DOCUMENT_EXPIRING') },
        maintenance: { overdue: count('MAINTENANCE_OVERDUE'), dueSoon: count('MAINTENANCE_DUE') },
        criticalAlerts: mine.filter((a) => a.severity === 'CRITICAL').length,
        totalAlerts: mine.length,
      };
    });
    const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + f(r), 0);
    return {
      totals: {
        buses: sum((r) => r.buses.total),
        activeBuses: sum((r) => r.buses.active),
        expiredDocuments: sum((r) => r.documents.expired),
        expiringDocuments: sum((r) => r.documents.expiring),
        overdueMaintenance: sum((r) => r.maintenance.overdue),
        maintenanceDueSoon: sum((r) => r.maintenance.dueSoon),
        openMaintenance: openMaintenance.reduce((n, m) => n + m._count._all, 0),
        inProgressMaintenance: openMaintenance.find((m) => m.status === 'IN_PROGRESS')?._count._all ?? 0,
        criticalAlerts: sum((r) => r.criticalAlerts),
      },
      owners: rows,
    };
  }

  // ───────────────────────── Notifications job ─────────────────────────

  @Cron('0 6 * * *', { name: 'fleet-alert-notifications' })
  async scheduledRun() {
    try {
      const res = await this.notifyAlerts();
      if (res.created) this.logger.log(`Fleet alerts: ${res.created} notification(s) created`);
    } catch (e) {
      this.logger.error(`Fleet alert job failed: ${(e as Error).message}`);
    }
  }

  /**
   * Notifies the platform admins (userId null) and the owner's staff holding `fleet.view`, once per alert and recipient.
   * The notification itself (data.alertKey) is the idempotency marker; a transaction-scoped advisory lock stops two
   * app instances from running the job at the same time.
   */
  async notifyAlerts(now = new Date()): Promise<{ alerts: number; created: number }> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${NOTIFICATION_LOCK_KEY})`;
        const alerts = await this.computeAlerts({}, now);
        const staffByOwner = new Map<string, string[]>();
        let created = 0;
        for (const alert of alerts) {
          if (!staffByOwner.has(alert.ownerId)) {
            const staff = await this.prisma.ownerStaff.findMany({
              where: {
                ownerId: alert.ownerId,
                isActive: true,
                user: { isActive: true },
                role: { isActive: true, rolePermissions: { some: { permission: { code: 'fleet.view' } } } },
              },
              select: { userId: true },
            });
            staffByOwner.set(alert.ownerId, staff.map((s) => s.userId));
          }
          for (const recipient of [null, ...staffByOwner.get(alert.ownerId)!]) {
            const exists = await this.prisma.notification.findFirst({
              where: { userId: recipient, data: { path: ['alertKey'], equals: alert.key } },
              select: { id: true },
            });
            if (exists) continue;
            await this.notifications.notify(recipient, alert.title, alert.message, {
              alertKey: alert.key,
              kind: alert.kind,
              severity: alert.severity,
              busId: alert.busId,
              ownerId: alert.ownerId,
              dueOn: alert.dueOn,
            });
            created += 1;
          }
        }
        return { alerts: alerts.length, created };
      },
      { timeout: 120_000, maxWait: 30_000 },
    );
  }
}
