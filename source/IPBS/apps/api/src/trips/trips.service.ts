import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Prisma, SeatType } from '@prisma/client';
import { BusinessClock } from '../common/business-clock';
import { AuthUser } from '../common/decorators';
import { paginate } from '../common/dto/pagination';
import { assertOwnerAccess, ownerFilter } from '../common/owner-scope';
import { ConfigEngine } from '../platform/config/config.engine';
import { FleetService } from '../fleet/fleet.service';
import { PrismaService } from '../prisma/prisma.service';
import { AdminTripsQuery, CreateTripDto, SearchTripsQuery, TripSort, UpdateTripDto } from './dto/trips.dto';

export const availableSeatWhere = (now: Date): Prisma.TripSeatWhereInput => ({
  OR: [{ status: 'AVAILABLE' }, { status: 'LOCKED', lockExpiresAt: { lt: now } }, { status: 'RESERVED', reservedUntil: { lt: now } }],
});

const tripInclude = {
  bus: { include: { seatLayout: true } },
  route: {
    include: {
      sourceCity: true,
      destinationCity: true,
      boardingPoints: { where: { isActive: true }, orderBy: { offsetMinutes: 'asc' } },
      droppingPoints: { where: { isActive: true }, orderBy: { offsetMinutes: 'desc' } },
    },
  },
  driver: true,
  conductor: true,
} satisfies Prisma.TripInclude;

type TripFull = Prisma.TripGetPayload<{ include: typeof tripInclude }>;

@Injectable()
export class TripsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: ConfigEngine,
    private readonly clock: BusinessClock,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {}

  /** Departure-time buckets come from `platform.search_departure_slots` (supports wrap-around, e.g. 21 → 5). */
  private inSlot(hour: number, slot: { fromHour: number; toHour: number }) {
    return slot.fromHour <= slot.toHour ? hour >= slot.fromHour && hour < slot.toHour : hour >= slot.fromHour || hour < slot.toHour;
  }

  /** Shared shape for search results, trip detail and admin lists. */
  toSummary(trip: TripFull, availableSeats: number) {
    const fares = [trip.seaterFare, trip.sleeperSingleFare, trip.sleeperDoubleFare].map((f) => f.toNumber()).filter((f) => f > 0);
    const dep = trip.departureTime.getTime();
    const arr = trip.arrivalTime.getTime();
    return {
      id: trip.id,
      isActive: trip.isActive,
      journeyDate: trip.journeyDate.toISOString().slice(0, 10),
      departureTime: trip.departureTime,
      arrivalTime: trip.arrivalTime,
      durationMinutes: Math.round((arr - dep) / 60_000),
      route: {
        id: trip.route.id,
        source: trip.route.sourceCity.name,
        destination: trip.route.destinationCity.name,
        distanceKm: trip.route.distanceKm,
      },
      bus: {
        id: trip.bus.id,
        name: trip.bus.name,
        registrationNumber: trip.bus.registrationNumber,
        busType: trip.bus.busType,
        isAc: trip.bus.isAc,
        amenities: trip.bus.amenities,
      },
      fares: {
        seater: trip.seaterFare.toNumber(),
        sleeperSingle: trip.sleeperSingleFare.toNumber(),
        sleeperDouble: trip.sleeperDoubleFare.toNumber(),
      },
      fromPrice: fares.length ? Math.min(...fares) : 0,
      totalSeats: trip.bus.seatLayout.totalSeats,
      availableSeats,
      driver: trip.driver ? { id: trip.driver.id, name: trip.driver.name, phone: trip.driver.phone } : null,
      conductor: trip.conductor ? { id: trip.conductor.id, name: trip.conductor.name, phone: trip.conductor.phone } : null,
      boardingPoints: trip.route.boardingPoints.map((p) => ({
        id: p.id,
        name: p.name,
        address: p.address,
        landmark: p.landmark,
        time: new Date(dep + p.offsetMinutes * 60_000),
      })),
      droppingPoints: trip.route.droppingPoints.map((p) => ({
        id: p.id,
        name: p.name,
        address: p.address,
        landmark: p.landmark,
        time: new Date(arr - p.offsetMinutes * 60_000),
      })),
    };
  }

  private async availabilityMap(tripIds: string[]): Promise<Map<string, number>> {
    if (!tripIds.length) return new Map();
    const groups = await this.prisma.tripSeat.groupBy({
      by: ['tripId'],
      where: { tripId: { in: tripIds }, ...availableSeatWhere(new Date()) },
      _count: { _all: true },
    });
    return new Map(groups.map((g) => [g.tripId, g._count._all]));
  }

  async search(q: SearchTripsQuery) {
    const [source, destination] = await Promise.all([
      this.prisma.city.findFirst({ where: { name: { equals: q.from.trim(), mode: 'insensitive' } } }),
      this.prisma.city.findFirst({ where: { name: { equals: q.to.trim(), mode: 'insensitive' } } }),
    ]);
    if (!source || !destination) throw new BadRequestException('Unknown source or destination city.');
    if (source.id === destination.id) throw new BadRequestException('Source and destination must be different.');

    const trips = await this.prisma.trip.findMany({
      where: {
        isActive: true,
        journeyDate: new Date(`${q.date}T00:00:00.000Z`),
        departureTime: { gt: new Date() },
        owner: { status: 'ACTIVE' },
        bus: { isActive: true, approvalStatus: 'APPROVED', ...(q.isAc !== undefined ? { isAc: q.isAc } : {}) },
        route: { isActive: true, sourceCityId: source.id, destinationCityId: destination.id },
      },
      include: tripInclude,
    });
    const avail = await this.availabilityMap(trips.map((t) => t.id));

    let results = trips.map((t) => this.toSummary(t, avail.get(t.id) ?? 0));
    if (q.busType) {
      results = results.filter((r) =>
        q.busType === 'SLEEPER' ? r.bus.busType !== 'SEATER' : r.bus.busType !== 'SLEEPER',
      );
    }
    if (q.slots?.length) {
      const [slots, tz] = await Promise.all([this.engine.get('platform.search_departure_slots'), this.clock.tz()]);
      const wanted = slots.filter((sl) => q.slots!.includes(sl.id as never));
      const unknown = q.slots.filter((id) => !slots.some((sl) => sl.id === id));
      if (unknown.length) throw new BadRequestException({ code: 'UNKNOWN_SLOT', message: `Unknown departure slot(s): ${unknown.join(', ')}.` });
      results = results.filter((r) => wanted.some((sl) => this.inSlot(BusinessClock.hour(r.departureTime, tz), sl)));
    }
    if (q.minPrice !== undefined) results = results.filter((r) => r.fromPrice >= q.minPrice!);
    if (q.maxPrice !== undefined) results = results.filter((r) => r.fromPrice <= q.maxPrice!);

    const sort = q.sort ?? TripSort.DEPARTURE;
    results.sort((a, b) =>
      sort === TripSort.PRICE
        ? a.fromPrice - b.fromPrice
        : sort === TripSort.DURATION
          ? a.durationMinutes - b.durationMinutes
          : a.departureTime.getTime() - b.departureTime.getTime(),
    );
    return results;
  }

  async getPublic(id: string) {
    const trip = await this.prisma.trip.findFirst({ where: { id, isActive: true }, include: tripInclude });
    if (!trip) throw new NotFoundException('Trip not found');
    const avail = await this.availabilityMap([id]);
    return this.toSummary(trip, avail.get(id) ?? 0);
  }

  // ───── Admin (owner-isolated) ─────
  async adminList(q: AdminTripsQuery, actor: AuthUser) {
    const ownerId = ownerFilter(actor);
    const where: Prisma.TripWhereInput = {
      ...(ownerId ? { ownerId } : {}),
      ...(q.date ? { journeyDate: new Date(`${q.date}T00:00:00.000Z`) } : {}),
      ...(q.routeId ? { routeId: q.routeId } : {}),
      ...(q.busId ? { busId: q.busId } : {}),
      ...(q.upcomingOnly ? { departureTime: { gt: new Date() } } : {}),
    };
    const page = q.page ?? 1;
    const pageSize = q.pageSize ?? 20;
    const [total, trips] = await Promise.all([
      this.prisma.trip.count({ where }),
      this.prisma.trip.findMany({
        where,
        include: tripInclude,
        orderBy: { departureTime: q.upcomingOnly ? 'asc' : 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    const avail = await this.availabilityMap(trips.map((t) => t.id));
    const booked = await this.prisma.tripSeat.groupBy({
      by: ['tripId'],
      where: { tripId: { in: trips.map((t) => t.id) }, status: 'BOOKED' },
      _count: { _all: true },
    });
    const bookedMap = new Map(booked.map((g) => [g.tripId, g._count._all]));
    return paginate(
      trips.map((t) => ({ ...this.toSummary(t, avail.get(t.id) ?? 0), ownerId: t.ownerId, bookedSeats: bookedMap.get(t.id) ?? 0 })),
      total,
      page,
      pageSize,
    );
  }

  async adminGet(id: string, actor: AuthUser) {
    const trip = await this.prisma.trip.findUnique({ where: { id }, include: tripInclude });
    if (!trip) throw new NotFoundException('Trip not found');
    assertOwnerAccess(actor, trip.ownerId);
    const avail = await this.availabilityMap([id]);
    return { ...this.toSummary(trip, avail.get(id) ?? 0), ownerId: trip.ownerId };
  }

  private parseTimes(departureIso: string, arrivalIso: string) {
    const departureTime = new Date(departureIso);
    const arrivalTime = new Date(arrivalIso);
    if (arrivalTime <= departureTime) throw new BadRequestException('Arrival time must be after departure time.');
    return { departureTime, arrivalTime };
  }

  private seatPrice(type: SeatType, fares: { seaterFare: number; sleeperSingleFare: number; sleeperDoubleFare: number }) {
    return type === SeatType.SEATER ? fares.seaterFare : type === SeatType.SLEEPER_SINGLE ? fares.sleeperSingleFare : fares.sleeperDoubleFare;
  }

  /** Same bus cannot run overlapping trips (plus the configured turnaround gap). */
  private async assertBusFree(busId: string, ownerId: string, dep: Date, arr: Date, ignoreTripId?: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    const gap = (await this.engine.get('fleet.min_turnaround_minutes', { ownerId, busId })) * 60_000;
    const clash = await db.trip.findFirst({
      where: {
        busId,
        isActive: true,
        ...(ignoreTripId ? { id: { not: ignoreTripId } } : {}),
        departureTime: { lt: new Date(arr.getTime() + gap) },
        arrivalTime: { gt: new Date(dep.getTime() - gap) },
      },
    });
    if (clash) throw new ConflictException({ code: 'BUS_CONFLICT', message: 'This bus is already scheduled on another trip during that time.' });
    // Resolved lazily (no module import) so trips never depend on fleet at compile time; skipped if fleet is absent.
    await this.moduleRef?.get(FleetService, { strict: false })?.assertBusAvailable(busId, dep, arr);
  }

  /**
   * The bus / crew checks above run before the write, so two simultaneous requests could both pass them. Writers therefore take
   * transaction-scoped advisory locks on the bus and the crew members (in a fixed order, so they cannot deadlock) and repeat the
   * checks inside the same transaction as the write: the second request sees the first one's trip and is refused.
   */
  private async lockAndRecheck(
    tx: Prisma.TransactionClient,
    t: { busId: string; ownerId: string; driverId?: string | null; conductorId?: string | null; dep: Date; arr: Date; ignoreTripId?: string },
  ) {
    const keys = [...new Set([`bus:${t.busId}`, ...(t.driverId ? [`driver:${t.driverId}`] : []), ...(t.conductorId ? [`conductor:${t.conductorId}`] : [])])].sort();
    for (const key of keys) await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`trip-scheduling:${key}`}, 0))`;
    await this.assertBusFree(t.busId, t.ownerId, t.dep, t.arr, t.ignoreTripId, tx);
    await this.assertCrewFree({ driverId: t.driverId, conductorId: t.conductorId }, t.ownerId, t.busId, t.dep, t.arr, t.ignoreTripId, tx);
  }

  /** Driver / conductor must belong to the owner, be active, and not be on another trip (plus configured rest time). */
  private async assertCrewFree(
    crew: { driverId?: string | null; conductorId?: string | null },
    ownerId: string, busId: string, dep: Date, arr: Date, ignoreTripId?: string, db: Prisma.TransactionClient | PrismaService = this.prisma,
  ) {
    const rest = (await this.engine.get('fleet.staff_rest_hours', { ownerId, busId })) * 3_600_000;
    for (const [kind, id] of [['driver', crew.driverId], ['conductor', crew.conductorId]] as const) {
      if (!id) continue;
      const person = kind === 'driver' ? await db.driver.findUnique({ where: { id } }) : await db.conductor.findUnique({ where: { id } });
      if (!person || !person.isActive) throw new BadRequestException(`Select an active ${kind}.`);
      if (person.ownerId !== ownerId) throw new BadRequestException({ code: 'CREW_OWNER_MISMATCH', message: `This ${kind} belongs to a different owner.` });
      const field = kind === 'driver' ? 'driverId' : 'conductorId';
      const clash = await db.trip.findFirst({
        where: {
          isActive: true,
          ...(ignoreTripId ? { id: { not: ignoreTripId } } : {}),
          OR: [{ [field]: id }, { assignments: { some: { [field]: id } } }],
          departureTime: { lt: new Date(arr.getTime() + rest) },
          arrivalTime: { gt: new Date(dep.getTime() - rest) },
        },
      });
      if (clash) throw new ConflictException({ code: 'CREW_CONFLICT', message: `This ${kind} is already assigned to another trip during that time.` });
    }
  }

  private async assertAgreement(ownerId: string, departure: Date) {
    if (!(await this.engine.get('fleet.require_active_agreement_for_trips', { ownerId }))) return;
    const active = await this.prisma.agreementVersion.findFirst({
      where: {
        status: 'ACTIVE',
        effectiveFrom: { lte: departure },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: departure } }],
        agreement: { ownerId, status: 'ACTIVE' },
      },
    });
    if (!active) throw new ConflictException({ code: 'NO_ACTIVE_AGREEMENT', message: 'This owner has no active commercial agreement covering the departure date.' });
  }

  /**
   * The route's stops must make sense for this departure / arrival: boarding points are reached after departure, dropping
   * points before arrival, and the last boarding point comes no later than the first dropping point.
   */
  async assertStopSequence(routeId: string, dep: Date, arr: Date) {
    const [boarding, dropping] = await Promise.all([
      this.prisma.boardingPoint.findMany({ where: { routeId, isActive: true } }),
      this.prisma.droppingPoint.findMany({ where: { routeId, isActive: true } }),
    ]);
    const bad = (message: string) => new BadRequestException({ code: 'INVALID_STOP_SEQUENCE', message });
    if (!boarding.length || !dropping.length) throw bad('This route needs at least one active boarding point and one active dropping point before trips can be scheduled.');
    const boardTimes = boarding.map((p) => ({ name: p.name, at: dep.getTime() + p.offsetMinutes * 60_000 }));
    const dropTimes = dropping.map((p) => ({ name: p.name, at: arr.getTime() - p.offsetMinutes * 60_000 }));
    const lateBoarding = boardTimes.find((b) => b.at >= arr.getTime());
    if (lateBoarding) throw bad(`Boarding point "${lateBoarding.name}" would be reached after the bus arrives; this trip is too short for the route's stops.`);
    const earlyDrop = dropTimes.find((d) => d.at <= dep.getTime());
    if (earlyDrop) throw bad(`Dropping point "${earlyDrop.name}" would be reached before the bus departs; this trip is too short for the route's stops.`);
    const lastBoarding = boardTimes.reduce((a, b) => (b.at > a.at ? b : a));
    const firstDrop = dropTimes.reduce((a, b) => (b.at < a.at ? b : a));
    if (lastBoarding.at > firstDrop.at) {
      throw bad(`Boarding point "${lastBoarding.name}" comes after dropping point "${firstDrop.name}" for this timing; check the stop offsets or the trip duration.`);
    }
  }

  /** Every rule a new trip must satisfy. Throws the first violation; writes nothing. */
  async prepare(dto: CreateTripDto, actor: AuthUser, skipBusClash?: (dep: Date, arr: Date) => void) {
    const { departureTime, arrivalTime } = this.parseTimes(dto.departureTime, dto.arrivalTime);
    const [bus, route] = await Promise.all([
      this.prisma.bus.findUnique({ where: { id: dto.busId }, include: { owner: true, seatLayout: { include: { seats: true } } } }),
      this.prisma.route.findUnique({ where: { id: dto.routeId } }),
    ]);
    if (!bus || !bus.isActive) throw new BadRequestException('Select an active bus.');
    assertOwnerAccess(actor, bus.ownerId);
    if (bus.approvalStatus !== 'APPROVED') throw new ConflictException({ code: 'BUS_NOT_APPROVED', message: 'This bus has not been approved by the platform, so trips cannot be scheduled on it yet.' });
    if (bus.owner.status !== 'ACTIVE') throw new ConflictException({ code: 'OWNER_NOT_ACTIVE', message: 'This owner is not active.' });
    if (!route || !route.isActive) throw new BadRequestException('Select an active route.');

    const types = new Set(bus.seatLayout.seats.map((s) => s.seatType));
    const fares = { seaterFare: dto.seaterFare, sleeperSingleFare: dto.sleeperSingleFare, sleeperDoubleFare: dto.sleeperDoubleFare };
    for (const t of types) {
      if (this.seatPrice(t, fares) <= 0) throw new BadRequestException(`Set a fare greater than zero for ${t.replace('_', ' ').toLowerCase()} seats.`);
    }
    await this.assertStopSequence(route.id, departureTime, arrivalTime);
    await this.assertAgreement(bus.ownerId, departureTime);
    skipBusClash?.(departureTime, arrivalTime);
    await this.assertBusFree(bus.id, bus.ownerId, departureTime, arrivalTime);
    await this.assertCrewFree(dto, bus.ownerId, bus.id, departureTime, arrivalTime);
    const tz = await this.clock.tz({ ownerId: bus.ownerId, routeId: route.id });
    return { bus, route, departureTime, arrivalTime, fares, tz };
  }

  async create(dto: CreateTripDto, actor: AuthUser, opts: { scheduleId?: string } = {}) {
    const p = await this.prepare(dto, actor);
    const trip = await this.prisma.$transaction(async (tx) => {
      await this.lockAndRecheck(tx, { busId: p.bus.id, ownerId: p.bus.ownerId, driverId: dto.driverId, conductorId: dto.conductorId, dep: p.departureTime, arr: p.arrivalTime });
      const created = await tx.trip.create({
        data: {
          ownerId: p.bus.ownerId,
          busId: p.bus.id,
          routeId: p.route.id,
          journeyDate: BusinessClock.journeyDate(p.departureTime, p.tz),
          departureTime: p.departureTime,
          arrivalTime: p.arrivalTime,
          ...p.fares,
          driverId: dto.driverId,
          conductorId: dto.conductorId,
          ...(opts.scheduleId ? { scheduleId: opts.scheduleId } : {}),
        },
      });
      await tx.tripSeat.createMany({
        data: p.bus.seatLayout.seats.map((s) => ({
          tripId: created.id,
          busSeatId: s.id,
          seatNumber: s.seatNumber,
          price: this.seatPrice(s.seatType, p.fares),
        })),
      });
      return created;
    });
    return this.adminGet(trip.id, actor);
  }

  async update(id: string, dto: UpdateTripDto, actor: AuthUser) {
    const trip = await this.prisma.trip.findUnique({
      where: { id },
      include: { bus: { include: { seatLayout: { include: { seats: true } } } } },
    });
    if (!trip) throw new NotFoundException('Trip not found');
    assertOwnerAccess(actor, trip.ownerId);

    const timesChanged = dto.departureTime !== undefined || dto.arrivalTime !== undefined;
    const departureTime = dto.departureTime ? new Date(dto.departureTime) : trip.departureTime;
    const arrivalTime = dto.arrivalTime ? new Date(dto.arrivalTime) : trip.arrivalTime;
    if (arrivalTime <= departureTime) throw new BadRequestException('Arrival time must be after departure time.');
    const crewChanged = dto.driverId !== undefined || dto.conductorId !== undefined;

    if (timesChanged) {
      const bookings = await this.prisma.booking.count({
        where: { tripId: id, status: { in: ['PENDING', 'CONFIRMED', 'CANCELLATION_REQUESTED'] } },
      });
      if (bookings > 0) throw new ConflictException('Timings cannot be changed once bookings exist for this trip.');
      await this.assertStopSequence(trip.routeId, departureTime, arrivalTime);
      await this.assertBusFree(trip.busId, trip.ownerId, departureTime, arrivalTime, id);
    }
    if (timesChanged || crewChanged) {
      await this.assertCrewFree(
        { driverId: dto.driverId === undefined ? trip.driverId : dto.driverId, conductorId: dto.conductorId === undefined ? trip.conductorId : dto.conductorId },
        trip.ownerId, trip.busId, departureTime, arrivalTime, id,
      );
    }
    if (dto.isActive === true && !trip.isActive) {
      const bus = await this.prisma.bus.findUnique({ where: { id: trip.busId }, select: { approvalStatus: true, isActive: true } });
      if (!bus || bus.approvalStatus !== 'APPROVED' || !bus.isActive) throw new ConflictException({ code: 'BUS_NOT_APPROVED', message: 'The bus of this trip is not approved and active, so the trip cannot be switched on.' });
    }
    if (dto.isActive === false) {
      const upcoming = await this.prisma.booking.count({
        where: { tripId: id, status: { in: ['CONFIRMED', 'CANCELLATION_REQUESTED'] } },
      });
      if (upcoming > 0) throw new ConflictException('Cancel the confirmed bookings before deactivating this trip.');
    }

    const fares = {
      seaterFare: dto.seaterFare ?? trip.seaterFare.toNumber(),
      sleeperSingleFare: dto.sleeperSingleFare ?? trip.sleeperSingleFare.toNumber(),
      sleeperDoubleFare: dto.sleeperDoubleFare ?? trip.sleeperDoubleFare.toNumber(),
    };
    const faresChanged = ['seaterFare', 'sleeperSingleFare', 'sleeperDoubleFare'].some((k) => (dto as any)[k] !== undefined);
    const tz = await this.clock.tz({ ownerId: trip.ownerId, routeId: trip.routeId });

    await this.prisma.$transaction(async (tx) => {
      // Re-check under lock whenever the change could create a clash (timing, crew, or re-activation).
      if (timesChanged || crewChanged || (dto.isActive === true && !trip.isActive)) {
        await this.lockAndRecheck(tx, {
          busId: trip.busId, ownerId: trip.ownerId, dep: departureTime, arr: arrivalTime, ignoreTripId: id,
          driverId: dto.driverId === undefined ? trip.driverId : dto.driverId, conductorId: dto.conductorId === undefined ? trip.conductorId : dto.conductorId,
        });
      }
      await tx.trip.update({
        where: { id },
        data: {
          ...(timesChanged ? { departureTime, arrivalTime, journeyDate: BusinessClock.journeyDate(departureTime, tz) } : {}),
          ...(faresChanged ? fares : {}),
          ...(dto.driverId !== undefined ? { driverId: dto.driverId } : {}),
          ...(dto.conductorId !== undefined ? { conductorId: dto.conductorId } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });
      if (faresChanged) {
        // Existing bookings keep their price; only unsold seats are repriced.
        for (const type of Object.values(SeatType)) {
          await tx.tripSeat.updateMany({
            where: { tripId: id, status: { in: ['AVAILABLE', 'BLOCKED'] }, busSeat: { seatType: type } },
            data: { price: this.seatPrice(type, fares) },
          });
        }
      }
    });
    return this.adminGet(id, actor);
  }

  /**
   * Moves a trip that already has bookings (used only when the platform approved a reschedule request). Bookings keep their
   * seats; the bus and crew must be free at the new time, exactly as for a new trip.
   */
  async applyReschedule(tripId: string, departureTime: Date, arrivalTime: Date) {
    const trip = await this.prisma.trip.findUnique({ where: { id: tripId } });
    if (!trip) throw new NotFoundException('Trip not found');
    if (arrivalTime <= departureTime) throw new BadRequestException('Arrival time must be after departure time.');
    await this.assertStopSequence(trip.routeId, departureTime, arrivalTime);
    await this.assertBusFree(trip.busId, trip.ownerId, departureTime, arrivalTime, tripId);
    await this.assertCrewFree({ driverId: trip.driverId, conductorId: trip.conductorId }, trip.ownerId, trip.busId, departureTime, arrivalTime, tripId);
    const tz = await this.clock.tz({ ownerId: trip.ownerId, routeId: trip.routeId });
    await this.prisma.$transaction(async (tx) => {
      await this.lockAndRecheck(tx, { busId: trip.busId, ownerId: trip.ownerId, driverId: trip.driverId, conductorId: trip.conductorId, dep: departureTime, arr: arrivalTime, ignoreTripId: tripId });
      await tx.trip.update({ where: { id: tripId }, data: { departureTime, arrivalTime, journeyDate: BusinessClock.journeyDate(departureTime, tz) } });
    });
  }
}

