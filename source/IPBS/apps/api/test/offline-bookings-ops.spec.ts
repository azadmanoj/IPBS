import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { ConfigEngine } from '../src/platform/config/config.engine';
import { Api, boot, createTrip, createUser, Fixture, futureDeparture, Harness, holdAndBook, mintToken, pay, resetAndSeed, SeatNo, TestUser } from './helpers/harness';

describe('Offline bookings – modifications, ticket verification, manifest', () => {
  let h: Harness;
  let api: Api;
  let fx: Fixture;
  let engine: ConfigEngine;

  beforeAll(async () => {
    h = await boot();
    api = new Api(h.baseUrl);
    engine = h.app.get(ConfigEngine);
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    (engine as any).cache.clear();
  });

  const setGlobal = async (key: string, value: unknown) => {
    expect((await h.prisma.platformConfiguration.updateMany({ where: { key, scopeType: 'GLOBAL' }, data: { value: value as never } })).count).toBe(1);
    (engine as any).cache.clear();
  };
  const patch = (path: string, token: string | undefined, body: object) => api.call('patch', path, { token, body });

  const createStaff = async (prisma: PrismaClient, ownerId: string | null, roleName: string, email: string): Promise<TestUser> => {
    const role = await prisma.role.findUniqueOrThrow({ where: { name: roleName } });
    const user = await prisma.user.create({
      data: { name: email.split('@')[0], email, passwordHash: await bcrypt.hash('Passw0rd1', 4), roleId: role.id, ...(ownerId ? { ownerStaff: { create: { ownerId, roleId: role.id } } } : {}) },
    });
    return { id: user.id, name: user.name, email, password: 'Passw0rd1', token: mintToken(user, roleName) };
  };

  /** An owner with a bus + trip, a BUS_OWNER (has reports.export), an OPERATIONS_MANAGER and a CONDUCTOR. */
  const createOwner = async (code: string) => {
    const owner = await h.prisma.busOwner.create({ data: { code, type: 'BUSINESS', legalName: `${code} Travels`, displayName: `${code} Travels`, status: 'ACTIVE', verificationStatus: 'VERIFIED' } });
    const bus = await h.prisma.bus.create({
      data: { approvalStatus: 'APPROVED', ownerId: owner.id, registrationNumber: `MP09${code}01`, name: `${code} Coach`, busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id },
    });
    const trip = await createTrip(h.prisma, { busId: bus.id, routeId: fx.route.id, departureTime: futureDeparture(4, 9) });
    const lower = code.toLowerCase();
    return {
      owner,
      trip,
      seats: Object.fromEntries(trip.seats.map((s) => [s.seatNumber, s.id])) as Record<SeatNo, string>,
      boss: await createStaff(h.prisma, owner.id, 'BUS_OWNER', `boss-${lower}@test.dev`),
      ops: await createStaff(h.prisma, owner.id, 'OPERATIONS_MANAGER', `ops-${lower}@test.dev`),
      conductor: await createStaff(h.prisma, owner.id, 'CONDUCTOR', `cond-${lower}@test.dev`),
    };
  };
  type World = Awaited<ReturnType<typeof createOwner>>;

  const sell = async (w: World, token: string, seatNos: SeatNo[], extra: Record<string, unknown> = {}) => {
    const res = await api.post('/admin/bookings', token, {
      tripId: w.trip.id,
      seatIds: seatNos.map((n) => w.seats[n]),
      boardingPointId: fx.boarding[0].id,
      droppingPointId: fx.dropping[0].id,
      passengers: seatNos.map((_, i) => ({ name: `Passenger ${String.fromCharCode(65 + i)}`, age: 30 + i, gender: 'MALE' })),
      contact: { name: 'Walk In Person', phone: '9876511111', email: 'walkin@example.test' },
      source: 'OFFLINE',
      payment: { method: 'CASH', amount: seatNos.length === 1 ? 860 : 1700 },
      ...extra,
    });
    expect(res.status).toBe(201);
    return res.body.data as { id: string; pnr: string; passengers: Array<{ id: string; seatNumber: string; fare: number }> };
  };

  describe('modifications', () => {
    it('customer edits passenger details only; seats/fares untouched; before/after audited; others cannot', async () => {
      const bk = await holdAndBook(api, fx, fx.customer, ['L1', 'L2']);
      await pay(api, fx.customer, bk.id);
      const before = await h.prisma.passenger.findMany({ where: { bookingId: bk.id }, orderBy: { seatNumber: 'asc' } });

      const res = await patch(`/bookings/${bk.id}/passengers`, fx.customer.token, {
        passengers: [{ passengerId: before[0].id, name: 'Renamed Person', age: 41, gender: 'FEMALE', mobile: '9123456789', email: 'NEW@Example.test' }],
        reason: 'typo',
      });
      expect(res.status).toBe(200);
      expect(res.body.data.passengers[0]).toMatchObject({ name: 'Renamed Person', age: 41, gender: 'FEMALE', mobile: '9123456789', email: 'new@example.test', seatNumber: 'L1', fare: 800 });
      expect(res.body.data.fare.totalAmount).toBe(bk.fare.totalAmount);

      const after = await h.prisma.passenger.findMany({ where: { bookingId: bk.id }, orderBy: { seatNumber: 'asc' } });
      expect(after[0].tripSeatId).toBe(before[0].tripSeatId);
      expect(after[1].name).toBe(before[1].name);
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: 'BOOKING_PASSENGERS_MODIFIED', entityId: bk.id } });
      expect(audit.actorUserId).toBe(fx.customer.id);
      expect(audit.reason).toBe('typo');
      expect(audit.before).toEqual({ passengers: [{ passengerId: before[0].id, name: before[0].name, age: before[0].age, gender: before[0].gender, mobile: before[0].mobile, email: before[0].email }] });
      expect((audit.after as any).passengers[0]).toMatchObject({ name: 'Renamed Person', age: 41 });

      const stranger = await createUser(h.prisma);
      expect((await patch(`/bookings/${bk.id}/passengers`, stranger.token, { passengers: [{ passengerId: before[0].id, name: 'Hacker Man' }] })).status).toBe(404);
      expect((await patch(`/bookings/${bk.id}/passengers`, undefined, { passengers: [{ passengerId: before[0].id, name: 'Hacker Man' }] })).status).toBe(401);
    });

    it('validates input: seat/fare fields, empty changes, unknown passengers and age limits', async () => {
      const bk = await holdAndBook(api, fx, fx.customer, ['L1']);
      await pay(api, fx.customer, bk.id);
      const pid = (await h.prisma.passenger.findFirstOrThrow({ where: { bookingId: bk.id } })).id;
      const call = (b: object) => patch(`/bookings/${bk.id}/passengers`, fx.customer.token, b);
      expect((await call({ passengers: [{ passengerId: pid, seatNumber: 'L2' }] })).status).toBe(400);
      expect((await call({ passengers: [{ passengerId: pid, fare: 1 }] })).status).toBe(400);
      expect((await call({ passengers: [{ passengerId: pid }] })).status).toBe(400);
      expect((await call({ passengers: [{ passengerId: fx.customer.id, name: 'Some Name' }] })).body.error.code).toBe('UNKNOWN_PASSENGER');
      expect((await call({ passengers: [{ passengerId: pid, age: 0 }] })).body.error.code).toBe('INVALID_AGE');
      expect((await call({ passengers: [{ passengerId: pid, age: 111 }] })).body.error.code).toBe('INVALID_AGE');
      expect(await h.prisma.auditLog.count({ where: { action: 'BOOKING_PASSENGERS_MODIFIED' } })).toBe(0);
    });

    it('honours booking.allow_modifications, the cutoff window and the booking status', async () => {
      const bk = await holdAndBook(api, fx, fx.customer, ['L1']);
      const pid = (await h.prisma.passenger.findFirstOrThrow({ where: { bookingId: bk.id } })).id;
      const change = () => patch(`/bookings/${bk.id}/passengers`, fx.customer.token, { passengers: [{ passengerId: pid, name: 'Later Name' }] });

      const pending = await change();
      expect(pending.status).toBe(409);
      expect(pending.body.error.code).toBe('BOOKING_NOT_MODIFIABLE');
      await pay(api, fx.customer, bk.id);
      expect((await change()).status).toBe(200);

      await setGlobal('booking.allow_modifications', false);
      const off = await change();
      expect(off.status).toBe(403);
      expect(off.body.error.code).toBe('MODIFICATIONS_DISABLED');
      await setGlobal('booking.allow_modifications', true);

      // Departure in 2 hours with a 6 hour cutoff → blocked; with a 1 hour cutoff → allowed.
      await h.prisma.trip.update({ where: { id: fx.trip.id }, data: { departureTime: new Date(Date.now() + 2 * 3_600_000), arrivalTime: new Date(Date.now() + 12 * 3_600_000) } });
      const late = await change();
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('MODIFICATION_CUTOFF');
      await setGlobal('booking.modification_cutoff_hours', 1);
      expect((await change()).status).toBe(200);

      await h.prisma.booking.update({ where: { id: bk.id }, data: { status: 'CANCELLED' } });
      expect((await change()).body.error.code).toBe('BOOKING_NOT_MODIFIABLE');
    });

    it('staff edit passengers/contact (bookings.manage) within their own owner; audited; others refused', async () => {
      const a = await createOwner('MODA');
      const b = await createOwner('MODB');
      const bk = await sell(a, a.boss.token, ['L1']);
      const pid = bk.passengers[0].id;

      const res = await patch(`/admin/bookings/${bk.id}/passengers`, a.ops.token, { passengers: [{ passengerId: pid, name: 'Corrected Name' }] });
      expect(res.status).toBe(200);
      expect(res.body.data.passengers[0].name).toBe('Corrected Name');
      const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: 'BOOKING_PASSENGERS_MODIFIED', entityId: bk.id } });
      expect(audit).toMatchObject({ actorUserId: a.ops.id, ownerId: a.owner.id });

      const contact = await patch(`/admin/bookings/${bk.id}/contact`, a.ops.token, { name: 'New Contact', phone: '9000000001', email: 'New@Example.test' });
      expect(contact.status).toBe(200);
      expect(contact.body.data.contact).toEqual({ name: 'New Contact', phone: '9000000001', email: 'new@example.test' });
      const caudit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: 'BOOKING_CONTACT_MODIFIED', entityId: bk.id } });
      expect(caudit.before).toMatchObject({ name: 'Walk In Person', phone: '9876511111' });
      expect(caudit.after).toMatchObject({ name: 'New Contact', phone: '9000000001' });
      expect((await patch(`/admin/bookings/${bk.id}/contact`, a.ops.token, {})).status).toBe(400);

      for (const token of [b.boss.token, b.ops.token]) {
        expect((await patch(`/admin/bookings/${bk.id}/passengers`, token, { passengers: [{ passengerId: pid, name: 'Hacker Man' }] })).status).toBe(403);
        expect((await patch(`/admin/bookings/${bk.id}/contact`, token, { name: 'Hacker Man' })).status).toBe(403);
      }
      expect((await patch(`/admin/bookings/${bk.id}/contact`, a.conductor.token, { name: 'Cond Man' })).status).toBe(403);
      expect((await patch(`/admin/bookings/${bk.id}/contact`, fx.customer.token, { name: 'Cust Man' })).status).toBe(403);
      expect((await patch(`/admin/bookings/${bk.id}/passengers`, fx.admin.token, { passengers: [{ passengerId: pid, name: 'Admin Fixed' }] })).status).toBe(200);
      expect((await h.prisma.passenger.findUniqueOrThrow({ where: { id: pid } })).name).toBe('Admin Fixed');
    });

    it('the customer matched to an offline sale can edit it from their account', async () => {
      const a = await createOwner('MODC');
      const bk = await sell(a, a.boss.token, ['L3'], { contact: { name: 'Test Customer', phone: '9876543210' } });
      const res = await patch(`/bookings/${bk.id}/passengers`, fx.customer.token, { passengers: [{ passengerId: bk.passengers[0].id, age: 52 }] });
      expect(res.status).toBe(200);
      expect(res.body.data.passengers[0].age).toBe(52);
    });
  });

  describe('ticket verification (conductor)', () => {
    it('verifies a confirmed ticket, records boarding once and stays idempotent (also under concurrency)', async () => {
      const a = await createOwner('VERA');
      const bk = await sell(a, a.ops.token, ['L1', 'L2']);
      const first = await api.post('/admin/bookings/verify-ticket', a.conductor.token, { pnr: bk.pnr.toLowerCase() });
      expect(first.status).toBe(200);
      expect(first.body.data).toMatchObject({ valid: true, alreadyBoarded: false, pnr: bk.pnr, status: 'CONFIRMED', source: 'OFFLINE', boardingPoint: 'Vijay Nagar' });
      expect(first.body.data.passengers.map((p: { seatNumber: string }) => p.seatNumber)).toEqual(['L1', 'L2']);
      expect(first.body.data.payment).toMatchObject({ totalAmount: 1700, amountPaid: 1700, balanceDue: 0, status: 'PAID' });

      const again = await api.post('/admin/bookings/verify-ticket', a.conductor.token, { pnr: bk.pnr });
      expect(again.body.data).toMatchObject({ alreadyBoarded: true });
      expect(again.body.data.boardedAt).toBe(first.body.data.boardedAt);

      const fresh = await sell(a, a.ops.token, ['L3']);
      const burst = await Promise.all(Array.from({ length: 6 }, () => api.post('/admin/bookings/verify-ticket', a.conductor.token, { pnr: fresh.pnr })));
      expect(burst.every((r) => r.status === 200)).toBe(true);
      expect(burst.filter((r) => r.body.data.alreadyBoarded === false)).toHaveLength(1);
      expect(await h.prisma.auditLog.count({ where: { action: 'TICKET_BOARDED', entityId: fresh.id } })).toBe(1);
    });

    it('rejects other owners, customers, unknown PNRs, non-confirmed tickets and finished journeys', async () => {
      const a = await createOwner('VERB');
      const b = await createOwner('VERC');
      const bk = await sell(a, a.ops.token, ['L1']);
      const verify = (token: string | undefined, pnr: string) => api.post('/admin/bookings/verify-ticket', token, { pnr });

      expect((await verify(b.conductor.token, bk.pnr)).status).toBe(404);
      expect((await verify(fx.customer.token, bk.pnr)).status).toBe(403);
      expect((await verify(undefined, bk.pnr)).status).toBe(401);
      expect((await verify(a.conductor.token, 'IPNOPE000')).status).toBe(404);
      expect((await api.post('/admin/bookings/verify-ticket', a.conductor.token, {})).status).toBe(400);
      expect(await h.prisma.auditLog.count({ where: { action: 'TICKET_BOARDED' } })).toBe(0);

      expect((await verify(fx.admin.token, bk.pnr)).status).toBe(200);

      await h.prisma.trip.update({ where: { id: a.trip.id }, data: { departureTime: new Date(Date.now() - 12 * 3_600_000), arrivalTime: new Date(Date.now() - 3_600_000) } });
      const ended = await verify(a.conductor.token, bk.pnr);
      expect(ended.status).toBe(409);
      expect(ended.body.error.code).toBe('TRIP_COMPLETED');

      await h.prisma.booking.update({ where: { id: bk.id }, data: { status: 'CANCELLED' } });
      const cancelled = await verify(a.conductor.token, bk.pnr);
      expect(cancelled.status).toBe(409);
      expect(cancelled.body.error.code).toBe('TICKET_NOT_VALID');
    });
  });

  describe('trip manifest', () => {
    it('lists passengers per seat with payment status, balance, points and boarded flag; owner-isolated', async () => {
      await setGlobal('booking.allow_partial_payment', true);
      const a = await createOwner('MANA');
      const b = await createOwner('MANB');
      const partial = await sell(a, a.boss.token, ['L2'], { payment: { method: 'CASH', amount: 500 } });
      const full = await sell(a, a.boss.token, ['D1', 'L1'], { payment: { method: 'UPI', amount: 2435 }, contact: { name: 'Group Lead', phone: '9876522222' } });
      const cancelled = await sell(a, a.boss.token, ['L3']);
      await h.prisma.booking.update({ where: { id: cancelled.id }, data: { status: 'CANCELLED' } });
      expect((await api.post('/admin/bookings/verify-ticket', a.conductor.token, { pnr: partial.pnr })).status).toBe(200);

      const res = await api.get(`/admin/trips/${a.trip.id}/manifest`, a.ops.token);
      expect(res.status).toBe(200);
      const m = res.body.data;
      expect(m.rows.map((r: { seatNumber: string }) => r.seatNumber)).toEqual(['D1', 'L1', 'L2']);
      expect(m.rows.find((r: { seatNumber: string }) => r.seatNumber === 'L2')).toMatchObject({
        pnr: partial.pnr, paymentStatus: 'PARTIAL', bookingTotal: 860, amountPaid: 500, balanceDue: 360, boarded: true, boardingPoint: 'Vijay Nagar', droppingPoint: 'Swargate', source: 'OFFLINE',
      });
      expect(m.rows.find((r: { seatNumber: string }) => r.seatNumber === 'D1')).toMatchObject({ pnr: full.pnr, paymentStatus: 'PAID', balanceDue: 0, boarded: false });
      expect(m.summary).toMatchObject({ bookings: 2, passengers: 3, boarded: 1, totalCollected: 2935, totalBalanceDue: 360 });

      expect((await api.get(`/admin/trips/${a.trip.id}/manifest`, a.conductor.token)).status).toBe(200);
      expect((await api.get(`/admin/trips/${a.trip.id}/manifest`, b.boss.token)).status).toBe(403);
      expect((await api.get(`/admin/trips/${a.trip.id}/manifest`, fx.customer.token)).status).toBe(403);
      expect((await api.get(`/admin/trips/${a.trip.id}/manifest`, fx.admin.token)).status).toBe(200);
    });

    it('CSV export needs reports.export', async () => {
      const a = await createOwner('CSVA');
      const bk = await sell(a, a.boss.token, ['L1']);
      const csvPath = `/admin/trips/${a.trip.id}/manifest`;

      for (const denied of [a.ops.token, a.conductor.token]) {
        expect((await api.get(csvPath, denied, { format: 'csv' })).status).toBe(403);
      }
      const other = await createOwner('CSVB');
      expect((await api.get(csvPath, other.boss.token, { format: 'csv' })).status).toBe(403);

      const ok = await api.get(csvPath, a.boss.token, { format: 'csv' });
      expect(ok.status).toBe(200);
      expect(ok.headers['content-type']).toContain('text/csv');
      expect(ok.headers['content-disposition']).toContain('attachment');
      const lines = ok.text.split('\n');
      expect(lines[0]).toBe('seatNumber,passengerName,age,gender,mobile,pnr,bookingStatus,source,boardingPoint,droppingPoint,fare,bookingTotal,amountPaid,balanceDue,paymentStatus,boarded,boardedAt');
      expect(lines[1]).toContain(bk.pnr);
      expect(lines[1]).toContain('PAID');
    });
  });
});
