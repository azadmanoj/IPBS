import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, TripSchedule } from '@prisma/client';
import { BusinessClock } from '../common/business-clock';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { AuditService } from '../platform/audit/audit.module';
import { ConfigEngine } from '../platform/config/config.engine';
import { PrismaService } from '../prisma/prisma.service';
import { CancelScheduleDto, CreateScheduleDto, DuplicateTripDto, GenerateScheduleDto, ListSchedulesQuery } from './dto/schedules.dto';
import { TripsService } from './trips.service';

export type DateOutcome = {
  date: string;
  departureTime: string | null;
  status: 'CREATED' | 'WOULD_CREATE' | 'SKIPPED_EXISTS' | 'CONFLICT' | 'INVALID';
  code?: string;
  message?: string;
  tripId?: string;
};

const DAY = 86_400_000;
const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const weekday = (ymd: string) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
const isYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const ymdOf = (d: Date) => d.toISOString().slice(0, 10);

const view = (s: TripSchedule) => ({
  id: s.id, ownerId: s.ownerId, busId: s.busId, routeId: s.routeId, name: s.name, kind: s.kind, status: s.status,
  startDate: s.startDate ? ymdOf(s.startDate) : null, endDate: s.endDate ? ymdOf(s.endDate) : null, daysOfWeek: s.daysOfWeek,
  customDates: s.customDates.map(ymdOf), departureTime: s.departureLocal, durationMinutes: s.durationMinutes, timezone: s.timezone,
  fares: { seater: s.seaterFare.toNumber(), sleeperSingle: s.sleeperSingleFare.toNumber(), sleeperDouble: s.sleeperDoubleFare.toNumber() },
  driverId: s.driverId, conductorId: s.conductorId, generatedThrough: s.generatedThrough ? ymdOf(s.generatedThrough) : null, createdAt: s.createdAt,
});

/**
 * Recurring schedules and trip duplication. A schedule only describes a pattern; every generated trip is an ordinary trip that
 * passes the same rules as one created by hand (approved bus, active agreement, stop sequence, bus and crew availability).
 * Dates are evaluated in the schedule's timezone, so "21:00" stays 21:00 local and an overnight trip ends the next calendar day.
 */
@Injectable()
export class SchedulesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly trips: TripsService,
    private readonly engine: ConfigEngine,
    private readonly audit: AuditService,
    private readonly clock: BusinessClock,
  ) {}

  /** Dates a pattern covers inside [from, to] (inclusive). */
  static datesFor(p: { kind: string; startDate?: string | null; endDate?: string | null; daysOfWeek: number[]; customDates: string[] }, from: string, to: string): string[] {
    const out: string[] = [];
    if (p.kind === 'ONCE' || p.kind === 'CUSTOM') {
      return [...new Set(p.customDates)].filter((d) => d >= from && d <= to).sort();
    }
    const first = p.startDate && p.startDate > from ? p.startDate : from;
    const last = p.endDate && p.endDate < to ? p.endDate : to;
    for (let d = first; d <= last; d = addDays(d, 1)) {
      if (p.kind === 'DAILY' || (p.kind === 'WEEKLY' && p.daysOfWeek.includes(weekday(d)))) out.push(d);
    }
    return out;
  }

  private async limits(ownerId: string, busId?: string) {
    const [horizon, perRun] = await Promise.all([
      this.engine.get('fleet.schedule_max_horizon_days', { ownerId, busId }),
      this.engine.get('fleet.schedule_max_trips_per_run', { ownerId, busId }),
    ]);
    return { horizon, perRun };
  }

  private async load(user: AuthUser, id: string) {
    const s = await this.prisma.tripSchedule.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Schedule not found');
    assertOwnerAccess(user, s.ownerId);
    return s;
  }

  /** Validates and (unless dryRun) creates one trip per date. Failures are reported per date and never abort the other dates. */
  private async run(
    user: AuthUser,
    spec: { busId: string; routeId: string; departureTime: string; durationMinutes: number; tz: string; fares: { seaterFare: number; sleeperSingleFare: number; sleeperDoubleFare: number }; driverId?: string | null; conductorId?: string | null; scheduleId?: string },
    dates: string[],
    dryRun: boolean,
    ownerId: string,
  ): Promise<DateOutcome[]> {
    const gap = (await this.engine.get('fleet.min_turnaround_minutes', { ownerId, busId: spec.busId })) * 60_000;
    const planned: Array<[number, number]> = [];
    const out: DateOutcome[] = [];
    for (const date of dates) {
      const dep = BusinessClock.zonedInstant(date, spec.departureTime, spec.tz);
      const arr = new Date(dep.getTime() + spec.durationMinutes * 60_000);
      const row: DateOutcome = { date, departureTime: dep.toISOString(), status: 'WOULD_CREATE' };
      try {
        if (dep <= new Date()) throw new BadRequestException({ code: 'IN_THE_PAST', message: 'This departure is in the past.' });
        if (await this.prisma.trip.findFirst({ where: { busId: spec.busId, departureTime: dep }, select: { id: true } })) {
          out.push({ ...row, status: 'SKIPPED_EXISTS', message: 'A trip of this bus already departs at this time.' });
          continue;
        }
        const dto = {
          busId: spec.busId, routeId: spec.routeId, departureTime: dep.toISOString(), arrivalTime: arr.toISOString(), ...spec.fares,
          driverId: spec.driverId ?? undefined, conductorId: spec.conductorId ?? undefined,
        };
        if (dryRun) {
          // Dry run writes nothing, so trips of this same run are checked against each other here.
          await this.trips.prepare(dto, user, (d, a) => {
            if (planned.some(([pd, pa]) => d.getTime() < pa + gap && a.getTime() > pd - gap)) {
              throw new ConflictException({ code: 'BUS_CONFLICT', message: 'This trip would overlap the previous generated trip of the same bus.' });
            }
          });
          planned.push([dep.getTime(), arr.getTime()]);
          out.push(row);
        } else {
          const created = await this.trips.create(dto, user, { scheduleId: spec.scheduleId });
          out.push({ ...row, status: 'CREATED', tripId: created.id });
        }
      } catch (e) {
        const r = (e as { getResponse?: () => unknown }).getResponse?.() as { code?: string; message?: string } | string | undefined;
        const code = typeof r === 'object' ? r?.code : undefined;
        const message = typeof r === 'object' ? r?.message : typeof r === 'string' ? r : (e as Error).message;
        out.push({ ...row, status: e instanceof ConflictException ? 'CONFLICT' : 'INVALID', code, message });
      }
    }
    return out;
  }

  private summarize(rows: DateOutcome[]) {
    const n = (s: DateOutcome['status']) => rows.filter((r) => r.status === s).length;
    return { created: n('CREATED'), wouldCreate: n('WOULD_CREATE'), skipped: n('SKIPPED_EXISTS'), conflicts: n('CONFLICT'), invalid: n('INVALID') };
  }

  async create(user: AuthUser, dto: CreateScheduleDto) {
    const [bus, route] = await Promise.all([
      this.prisma.bus.findUnique({ where: { id: dto.busId }, select: { ownerId: true } }),
      this.prisma.route.findUnique({ where: { id: dto.routeId }, select: { durationMinutes: true } }),
    ]);
    if (!bus) throw new BadRequestException('Select an active bus.');
    assertOwnerAccess(user, bus.ownerId);
    if (!route) throw new BadRequestException('Select an active route.');
    const bad = (message: string, code = 'INVALID_SCHEDULE') => new BadRequestException({ code, message });

    const customDates = [...new Set(dto.customDates ?? [])].sort();
    if (customDates.some((d) => !isYmd(d))) throw bad('One of the dates is not a valid calendar date.');
    if (dto.startDate && !isYmd(dto.startDate)) throw bad('startDate is not a valid calendar date.');
    if (dto.endDate && !isYmd(dto.endDate)) throw bad('endDate is not a valid calendar date.');
    if (dto.kind === 'ONCE' && customDates.length !== 1) throw bad('A one-time schedule needs exactly one date in customDates.');
    if (dto.kind === 'CUSTOM' && customDates.length < 1) throw bad('A custom schedule needs at least one date.');
    if ((dto.kind === 'DAILY' || dto.kind === 'WEEKLY') && !dto.startDate) throw bad('startDate is required for daily and weekly schedules.');
    if (dto.kind === 'WEEKLY' && !dto.daysOfWeek?.length) throw bad('Pick at least one weekday for a weekly schedule.');
    if (dto.startDate && dto.endDate && dto.endDate < dto.startDate) throw bad('endDate must not be before startDate.');

    const tz = await this.clock.tz({ ownerId: bus.ownerId, routeId: dto.routeId });
    const durationMinutes = dto.durationMinutes ?? route.durationMinutes;
    const fares = { seaterFare: dto.seaterFare, sleeperSingleFare: dto.sleeperSingleFare, sleeperDoubleFare: dto.sleeperDoubleFare };
    const { horizon, perRun } = await this.limits(bus.ownerId, dto.busId);
    const today = BusinessClock.ymd(new Date(), tz);
    const through = addDays(today, horizon - 1);
    const pattern = { kind: dto.kind, startDate: dto.startDate ?? customDates[0], endDate: dto.endDate ?? null, daysOfWeek: dto.daysOfWeek ?? [], customDates };
    const dates = dto.generate === false ? [] : SchedulesService.datesFor(pattern, today, through);
    if (dates.length > perRun) throw bad(`This would create ${dates.length} trips; at most ${perRun} can be generated at once. Shorten the range or generate in steps.`, 'TOO_MANY_TRIPS');

    const spec = { busId: dto.busId, routeId: dto.routeId, departureTime: dto.departureTime, durationMinutes, tz, fares, driverId: dto.driverId, conductorId: dto.conductorId };
    if (dto.dryRun) {
      const results = await this.run(user, spec, dates, true, bus.ownerId);
      return { dryRun: true, horizon: { from: today, through }, summary: this.summarize(results), results };
    }

    const schedule = await this.prisma.tripSchedule.create({
      data: {
        ownerId: bus.ownerId, busId: dto.busId, routeId: dto.routeId, name: dto.name.trim(), kind: dto.kind,
        startDate: new Date(`${pattern.startDate}T00:00:00Z`), endDate: pattern.endDate ? new Date(`${pattern.endDate}T00:00:00Z`) : null,
        daysOfWeek: pattern.daysOfWeek, customDates: customDates.map((d) => new Date(`${d}T00:00:00Z`)),
        departureLocal: dto.departureTime, durationMinutes, timezone: tz, ...fares, driverId: dto.driverId ?? null, conductorId: dto.conductorId ?? null, createdByUserId: user.id,
      },
    });
    const results = await this.run(user, { ...spec, scheduleId: schedule.id }, dates, false, bus.ownerId);
    // Generated through the end of the window, or the pattern's last day when that comes first.
    const covered = pattern.endDate && pattern.endDate < through ? pattern.endDate : through;
    const updated = dto.generate === false ? schedule : await this.prisma.tripSchedule.update({ where: { id: schedule.id }, data: { generatedThrough: new Date(`${covered}T00:00:00Z`) } });
    await this.audit.log({ actor: user, action: 'TRIP_SCHEDULE_CREATED', entityType: 'TripSchedule', entityId: schedule.id, ownerId: bus.ownerId, after: { ...view(schedule), summary: this.summarize(results) } });
    return { dryRun: false, schedule: view(updated), summary: this.summarize(results), results };
  }

  async generate(user: AuthUser, id: string, dto: GenerateScheduleDto) {
    const s = await this.load(user, id);
    if (s.status !== 'ACTIVE') throw new ConflictException({ code: 'SCHEDULE_NOT_ACTIVE', message: `This schedule is ${s.status.toLowerCase()}; resume it to generate trips.` });
    const { horizon, perRun } = await this.limits(s.ownerId, s.busId);
    const today = BusinessClock.ymd(new Date(), s.timezone);
    const maxThrough = addDays(today, horizon - 1);
    const through = dto.through ?? maxThrough;
    if (!isYmd(through)) throw new BadRequestException('through is not a valid calendar date.');
    if (through > maxThrough) throw new BadRequestException({ code: 'BEYOND_HORIZON', message: `Trips can be generated at most ${horizon} days ahead (through ${maxThrough}).` });
    const dates = SchedulesService.datesFor({ ...view(s), startDate: view(s).startDate, endDate: view(s).endDate }, today, through);
    if (dates.length > perRun) throw new BadRequestException({ code: 'TOO_MANY_TRIPS', message: `This would create ${dates.length} trips; at most ${perRun} can be generated at once.` });
    const spec = {
      busId: s.busId, routeId: s.routeId, departureTime: s.departureLocal, durationMinutes: s.durationMinutes, tz: s.timezone,
      fares: { seaterFare: s.seaterFare.toNumber(), sleeperSingleFare: s.sleeperSingleFare.toNumber(), sleeperDoubleFare: s.sleeperDoubleFare.toNumber() },
      driverId: s.driverId, conductorId: s.conductorId, scheduleId: s.id,
    };
    const results = await this.run(user, spec, dates, !!dto.dryRun, s.ownerId);
    if (!dto.dryRun) {
      const end = s.endDate ? ymdOf(s.endDate) : null;
      await this.prisma.tripSchedule.update({ where: { id }, data: { generatedThrough: new Date(`${end && end < through ? end : through}T00:00:00Z`) } });
      await this.audit.log({ actor: user, action: 'TRIP_SCHEDULE_GENERATED', entityType: 'TripSchedule', entityId: id, ownerId: s.ownerId, after: { through, summary: this.summarize(results) } });
    }
    return { dryRun: !!dto.dryRun, through, summary: this.summarize(results), results };
  }

  async list(user: AuthUser, q: ListSchedulesQuery) {
    const owner = ownerFilter(user, q.ownerId);
    const where: Prisma.TripScheduleWhereInput = {
      ...(owner ? { ownerId: owner } : {}), ...(q.busId ? { busId: q.busId } : {}),
      ...(q.status ? { status: q.status } : q.includeCancelled ? {} : { status: { not: 'CANCELLED' } }),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [rows, total] = await Promise.all([
      this.prisma.tripSchedule.findMany({
        where, orderBy: { createdAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize,
        include: { bus: { select: { name: true, registrationNumber: true } }, route: { select: { sourceCity: { select: { name: true } }, destinationCity: { select: { name: true } } } }, _count: { select: { trips: true } } },
      }),
      this.prisma.tripSchedule.count({ where }),
    ]);
    return paginate(rows.map((r) => ({ ...view(r), bus: `${r.bus.name} (${r.bus.registrationNumber})`, route: `${r.route.sourceCity.name} → ${r.route.destinationCity.name}`, tripCount: r._count.trips })), total, page, pageSize);
  }

  async get(user: AuthUser, id: string) {
    const s = await this.load(user, id);
    const trips = await this.prisma.trip.findMany({ where: { scheduleId: id }, orderBy: { departureTime: 'asc' }, select: { id: true, departureTime: true, arrivalTime: true, isActive: true, _count: { select: { bookings: true } } }, take: 200 });
    return { ...view(s), trips: trips.map((t) => ({ id: t.id, departureTime: t.departureTime, arrivalTime: t.arrivalTime, isActive: t.isActive, bookings: t._count.bookings })) };
  }

  private async setStatus(user: AuthUser, id: string, from: string[], status: 'ACTIVE' | 'PAUSED', action: string) {
    const s = await this.load(user, id);
    if (!from.includes(s.status)) throw new ConflictException({ code: 'INVALID_STATE', message: `A ${s.status.toLowerCase()} schedule cannot do this.` });
    const done = await this.prisma.tripSchedule.update({ where: { id }, data: { status } });
    await this.audit.log({ actor: user, action, entityType: 'TripSchedule', entityId: id, ownerId: s.ownerId, before: { status: s.status }, after: { status } });
    return view(done);
  }

  pause(user: AuthUser, id: string) {
    return this.setStatus(user, id, ['ACTIVE'], 'PAUSED', 'TRIP_SCHEDULE_PAUSED');
  }

  resume(user: AuthUser, id: string) {
    return this.setStatus(user, id, ['PAUSED'], 'ACTIVE', 'TRIP_SCHEDULE_RESUMED');
  }

  async cancel(user: AuthUser, id: string, dto: CancelScheduleDto) {
    const s = await this.load(user, id);
    if (s.status === 'CANCELLED') throw new ConflictException({ code: 'INVALID_STATE', message: 'This schedule is already cancelled.' });
    let switchedOff = 0;
    const withBookings: string[] = [];
    await this.prisma.$transaction(async (tx) => {
      await tx.tripSchedule.update({ where: { id }, data: { status: 'CANCELLED' } });
      if (dto.cancelFutureTrips) {
        const future = await tx.trip.findMany({ where: { scheduleId: id, isActive: true, departureTime: { gt: new Date() } }, select: { id: true, _count: { select: { bookings: { where: { status: { in: ['PENDING', 'CONFIRMED', 'CANCELLATION_REQUESTED'] } } } } } } });
        for (const t of future) {
          if (t._count.bookings > 0) withBookings.push(t.id);
          else { await tx.trip.update({ where: { id: t.id }, data: { isActive: false } }); switchedOff += 1; }
        }
      }
    });
    await this.audit.log({ actor: user, action: 'TRIP_SCHEDULE_CANCELLED', entityType: 'TripSchedule', entityId: id, ownerId: s.ownerId, after: { switchedOff, tripsWithBookings: withBookings.length }, reason: dto.reason });
    return { id, status: 'CANCELLED', switchedOffTrips: switchedOff, tripsWithBookings: withBookings };
  }

  /** Copies one trip (bus, route, fares, crew, same local departure time and duration) onto other dates. */
  async duplicate(user: AuthUser, tripId: string, dto: DuplicateTripDto) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('Trip not found');
    assertOwnerAccess(user, trip.ownerId);
    const dates = [...new Set(dto.dates)].sort();
    if (dates.some((d) => !isYmd(d))) throw new BadRequestException('One of the dates is not a valid calendar date.');
    const { perRun } = await this.limits(trip.ownerId, trip.busId);
    if (dates.length > perRun) throw new BadRequestException({ code: 'TOO_MANY_TRIPS', message: `At most ${perRun} trips can be created at once.` });
    const tz = await this.clock.tz({ ownerId: trip.ownerId, routeId: trip.routeId });
    const spec = {
      busId: trip.busId, routeId: trip.routeId, departureTime: BusinessClock.hhmm(trip.departureTime, tz), durationMinutes: Math.round((trip.arrivalTime.getTime() - trip.departureTime.getTime()) / 60_000), tz,
      fares: { seaterFare: trip.seaterFare.toNumber(), sleeperSingleFare: trip.sleeperSingleFare.toNumber(), sleeperDoubleFare: trip.sleeperDoubleFare.toNumber() },
      driverId: trip.driverId, conductorId: trip.conductorId,
    };
    const results = await this.run(user, spec, dates, !!dto.dryRun, trip.ownerId);
    if (!dto.dryRun) await this.audit.log({ actor: user, action: 'TRIP_DUPLICATED', entityType: 'Trip', entityId: tripId, ownerId: trip.ownerId, after: { summary: this.summarize(results) } });
    return { dryRun: !!dto.dryRun, summary: this.summarize(results), results };
  }
}
