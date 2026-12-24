import { Fixture, Harness, TestUser, boot, futureDeparture, resetAndSeed } from './helpers/harness';
import { makeFinanceKit } from './commission.helpers';
import { pdf } from './owners.helpers';

/** Phase 3 – owner fleet and trip workflows: bus approval, document review, overlap prevention, cancellation / reschedule requests. */
describe('Owner fleet & trips (Phase 3)', () => {
  let h: Harness;
  let fx: Fixture;
  let f: ReturnType<typeof makeFinanceKit>;
  let admin: TestUser;
  let approver: TestUser;
  let ownerA: Awaited<ReturnType<ReturnType<typeof makeFinanceKit>['ownerWithTrip']>>;
  let ownerUser: TestUser;

  beforeAll(async () => {
    h = await boot();
  });
  afterAll(() => h.close());
  beforeEach(async () => {
    fx = await resetAndSeed(h.prisma);
    f = makeFinanceKit(h, fx);
    f.k.engine().invalidateAll();
    ({ admin, approver } = await f.k.baseUsers(fx));
    ownerA = await f.ownerWithTrip('P3A');
    ownerUser = await f.k.staff('BUS_OWNER', 'owner-p3a@test.ipbs.dev', ownerA.owner.id);
    await f.seedAgreement(ownerA.owner.id, [{ rate: 10 }]);
  });

  const api = () => f.k.api;
  const patch = (path: string, token: string, body: object) => api().call('patch', path, { token, body });
  const newBus = (token: string, reg: string, extra: Record<string, unknown> = {}) =>
    api().post('/admin/buses', token, { registrationNumber: reg, name: `Bus ${reg}`, busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id, ...extra });
  const tripBody = (busId: string, dep: Date, hours = 8) => ({
    busId, routeId: fx.route.id, departureTime: dep.toISOString(), arrivalTime: new Date(dep.getTime() + hours * 3_600_000).toISOString(),
    seaterFare: 0, sleeperSingleFare: 800, sleeperDoubleFare: 1500,
  });

  describe('bus registration and approval', () => {
    it('an owner-registered bus starts PENDING_APPROVAL, is bound to the owner, and cannot run trips or be activated', async () => {
      // A forged ownerId is refused outright rather than silently ignored.
      expect((await newBus(ownerUser.token, 'MP09P3N000', { ownerId: fx.admin.id })).status).toBe(403);
      const res = await newBus(ownerUser.token, 'MP09P3N001');
      expect(res.status).toBe(201);
      expect(res.body.data).toMatchObject({ approvalStatus: 'PENDING_APPROVAL', operational: false, owner: { id: ownerA.owner.id } });
      const busId = res.body.data.id as string;

      const trip = await api().post('/admin/trips', ownerUser.token, tripBody(busId, futureDeparture(10, 9)));
      expect(trip.status).toBe(409);
      expect(trip.body.error.code).toBe('BUS_NOT_APPROVED');

      const act = await patch(`/admin/buses/${busId}`, ownerUser.token, { isActive: true });
      expect(act.status).toBe(409);
      expect(act.body.error.code).toBe('BUS_NOT_APPROVED');
    });

    it('a platform user holding buses.approve creates already-approved buses', async () => {
      const res = await newBus(admin.token, 'MP09P3N002', { ownerId: ownerA.owner.id });
      expect(res.status).toBe(201);
      expect(res.body.data.approvalStatus).toBe('APPROVED');
    });

    it('owners cannot approve or reject; the platform approves, then trips can be scheduled', async () => {
      const busId = (await newBus(ownerUser.token, 'MP09P3N003')).body.data.id as string;
      expect((await api().post(`/admin/buses/${busId}/approve`, ownerUser.token, {})).status).toBe(403);
      expect((await api().post(`/admin/buses/${busId}/reject`, ownerUser.token, { reason: 'nope nope' })).status).toBe(403);

      const ok = await api().post(`/admin/buses/${busId}/approve`, admin.token, {});
      expect(ok.status).toBe(200);
      expect(ok.body.data).toMatchObject({ approvalStatus: 'APPROVED', operational: true });
      const trip = await api().post('/admin/trips', ownerUser.token, tripBody(busId, futureDeparture(10, 9)));
      expect(trip.status).toBe(201);
      expect(await h.prisma.auditLog.count({ where: { action: 'BUS_APPROVED', entityId: busId } })).toBe(1);
    });

    it('refuses self-approval of a bus the approver created themselves', async () => {
      const bus = await h.prisma.bus.create({
        data: { ownerId: ownerA.owner.id, registrationNumber: 'MP09P3SELF', name: 'Self', busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id, createdByUserId: admin.id },
      });
      const res = await api().post(`/admin/buses/${bus.id}/approve`, admin.token, {});
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');
      expect((await api().post(`/admin/buses/${bus.id}/approve`, approver.token, {})).status).toBe(200);
    });

    it('rejection needs a reason, keeps the bus out of service, and a resubmission can be approved again', async () => {
      const busId = (await newBus(ownerUser.token, 'MP09P3N004')).body.data.id as string;
      expect((await api().post(`/admin/buses/${busId}/reject`, admin.token, {})).status).toBe(400);
      const rej = await api().post(`/admin/buses/${busId}/reject`, admin.token, { reason: 'RC copy unreadable' });
      expect(rej.status).toBe(200);
      expect(rej.body.data).toMatchObject({ approvalStatus: 'REJECTED', rejectionReason: 'RC copy unreadable', operational: false });
      expect((await api().post('/admin/trips', ownerUser.token, tripBody(busId, futureDeparture(10, 9)))).status).toBe(400);

      expect((await api().post(`/admin/buses/${busId}/resubmit`, ownerUser.token, {})).body.data.approvalStatus).toBe('PENDING_APPROVAL');
      expect((await api().post(`/admin/buses/${busId}/approve`, admin.token, {})).body.data.approvalStatus).toBe('APPROVED');
    });

    it('an approved bus’s type and AC flag are locked for owners; the name stays editable', async () => {
      const locked = await patch(`/admin/buses/${ownerA.bus.id}`, ownerUser.token, { isAc: false });
      expect(locked.status).toBe(403);
      expect(locked.body.error.code).toBe('BUS_DETAILS_LOCKED');
      expect((await patch(`/admin/buses/${ownerA.bus.id}`, ownerUser.token, { name: 'Renamed Coach' })).status).toBe(200);
      expect((await patch(`/admin/buses/${ownerA.bus.id}`, admin.token, { isAc: false })).status).toBe(200);
    });

    it('unapproved buses never appear in public trip search', async () => {
      const bus = await h.prisma.bus.create({ data: { ownerId: ownerA.owner.id, registrationNumber: 'MP09P3HID', name: 'Hidden', busType: 'SLEEPER', isAc: true, seatLayoutId: fx.layout.id } });
      const { createTrip } = await import('./helpers/harness');
      const trip = await createTrip(h.prisma, { busId: bus.id, routeId: fx.route.id, departureTime: futureDeparture(6, 11) });
      const date = trip.departureTime.toISOString().slice(0, 10);
      const res = await api().get('/trips/search', undefined, { from: 'Indore', to: 'Pune', date });
      expect(res.status).toBe(200);
      const ids = (res.body.data.items ?? res.body.data).map((t: { id: string }) => t.id);
      expect(ids).not.toContain(trip.id);
    });
  });

  describe('bus documents', () => {
    const upload = (token: string, busId: string) =>
      api().call('post', `/admin/buses/${busId}/documents`, { token }).field('type', 'REGISTRATION').field('number', 'RC-1').field('expiresOn', '2030-01-01').attach('file', pdf(), { filename: 'rc.pdf', contentType: 'application/pdf' });

    it('uploads start PENDING; only the platform verifies or rejects; an owner edit resets review', async () => {
      const up = await upload(ownerUser.token, ownerA.bus.id);
      expect(up.status).toBe(201);
      expect(up.body.data.status).toBe('PENDING');
      const id = up.body.data.id as string;

      expect((await api().post(`/admin/buses/${ownerA.bus.id}/documents/${id}/verify`, ownerUser.token, {})).status).toBe(403);
      const v = await api().post(`/admin/buses/${ownerA.bus.id}/documents/${id}/verify`, admin.token, {});
      expect(v.status).toBe(200);
      expect(v.body.data.status).toBe('VERIFIED');

      expect((await patch(`/admin/buses/${ownerA.bus.id}/documents/${id}`, ownerUser.token, { expiresOn: '2031-01-01' })).body.data.status).toBe('PENDING');
      expect((await api().post(`/admin/buses/${ownerA.bus.id}/documents/${id}/reject`, admin.token, {})).status).toBe(400);
      const r = await api().post(`/admin/buses/${ownerA.bus.id}/documents/${id}/reject`, admin.token, { reason: 'Expired scan' });
      expect(r.body.data).toMatchObject({ status: 'REJECTED', rejectionReason: 'Expired scan' });
    });
  });

  describe('trip scheduling', () => {
    it('refuses a second trip that overlaps the same bus, and accepts one after the turnaround', async () => {
      const dep = futureDeparture(12, 9);
      expect((await api().post('/admin/trips', ownerUser.token, tripBody(ownerA.bus.id, dep))).status).toBe(201);
      const clash = await api().post('/admin/trips', ownerUser.token, tripBody(ownerA.bus.id, new Date(dep.getTime() + 2 * 3_600_000)));
      expect(clash.status).toBe(409);
      const later = await api().post('/admin/trips', ownerUser.token, tripBody(ownerA.bus.id, new Date(dep.getTime() + 30 * 3_600_000)));
      expect(later.status).toBe(201);
    });
  });

  describe('trip change requests', () => {
    const request = (token: string, tripId: string, body: object) => api().post(`/admin/trips/${tripId}/change-requests`, token, body);

    it('an owner cannot cancel a trip with bookings directly, but can ask; the request is owner-scoped and de-duplicated', async () => {
      const customer = fx.customer;
      await f.bookAndPay(ownerA.fx2, customer, ['L1']);
      const direct = await patch(`/admin/trips/${ownerA.trip.id}`, ownerUser.token, { isActive: false });
      expect(direct.status).toBeGreaterThanOrEqual(400);

      const created = await request(ownerUser.token, ownerA.trip.id, { kind: 'CANCEL', reason: 'Bus breakdown, no replacement' });
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({ status: 'PENDING', kind: 'CANCEL', ownerId: ownerA.owner.id });
      const dup = await request(ownerUser.token, ownerA.trip.id, { kind: 'CANCEL', reason: 'Bus breakdown again' });
      expect(dup.status).toBe(409);
      expect(dup.body.error.code).toBe('REQUEST_PENDING');

      const mine = await api().get('/admin/trip-change-requests', ownerUser.token);
      expect(mine.body.data).toHaveLength(1);
      expect(mine.body.data[0].activeBookings).toBe(1);
    });

    it('approval needs the permission and an independent approver; approving a cancellation cancels and fully refunds every active booking', async () => {
      const { booking } = await f.bookAndPay(ownerA.fx2, fx.customer, ['L1']);
      const id = (await request(ownerUser.token, ownerA.trip.id, { kind: 'CANCEL', reason: 'Driver unavailable' })).body.data.id as string;

      expect((await api().post(`/admin/trip-change-requests/${id}/approve`, ownerUser.token, {})).status).toBe(403);
      const ok = await api().post(`/admin/trip-change-requests/${id}/approve`, admin.token, {});
      expect(ok.status).toBe(200);
      expect(ok.body.data).toMatchObject({ status: 'APPROVED', decidedByUserId: admin.id });

      const b = await h.prisma.booking.findUniqueOrThrow({ where: { id: booking.id } });
      expect(b.status).toBe('CANCELLED');
      const refund = await h.prisma.refund.findFirstOrThrow({ where: { bookingId: booking.id } });
      expect(Number(refund.amount)).toBeGreaterThan(0);
      expect((await h.prisma.trip.findUniqueOrThrow({ where: { id: ownerA.trip.id } })).isActive).toBe(false);
      expect((await api().post(`/admin/trip-change-requests/${id}/approve`, approver.token, {})).status).toBe(409);
      expect(await h.prisma.auditLog.count({ where: { action: 'TRIP_CHANGE_APPROVED', entityId: id } })).toBe(1);
    });

    it('cancelling a trip with counter-paid bookings leaves a pending manual refund that staff settle once, which then posts the ledger reversal', async () => {
      const sale = await api().post('/admin/bookings', ownerUser.token, {
        tripId: ownerA.trip.id, seatIds: [ownerA.fx2.seats.L1], boardingPointId: fx.boarding[0].id, droppingPointId: fx.dropping[0].id,
        passengers: [{ name: 'Counter Customer', age: 40, gender: 'MALE' }], contact: { name: 'Counter Customer', phone: '9876500077' }, source: 'WALK_IN', payment: { method: 'CASH', amount: 860 },
      });
      expect(sale.status).toBe(201);
      const bookingId = sale.body.data.id as string;
      await f.waitCollection(bookingId);

      const id = (await request(ownerUser.token, ownerA.trip.id, { kind: 'CANCEL', reason: 'Bus unavailable today' })).body.data.id as string;
      expect((await api().post(`/admin/trip-change-requests/${id}/approve`, admin.token, {})).status).toBe(200);
      const refund = await h.prisma.refund.findFirstOrThrow({ where: { bookingId } });
      expect(refund.status).toBe('PENDING');
      expect(Number(refund.amount)).toBe(860);

      const detail = await api().get(`/admin/bookings/${bookingId}`, admin.token);
      expect(detail.body.data.refund).toMatchObject({ id: refund.id, status: 'PENDING', manual: true });

      expect((await api().post(`/admin/refunds/${refund.id}/settle-manual`, ownerUser.token, { reference: 'R' })).status).toBe(400); // too short a reference
      expect((await api().post(`/admin/refunds/${refund.id}/settle-manual`, ownerUser.token, { reference: 'Cash receipt 114' })).status).toBe(200);
      expect((await h.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe('PROCESSED');
      expect((await api().post(`/admin/refunds/${refund.id}/settle-manual`, ownerUser.token, { reference: 'Cash receipt 114' })).body.error.code).toBe('REFUND_NOT_PENDING');
      const posting = await f.waitRefund(refund.id);
      expect(posting.status).toBe('POSTED');
      expect(await h.prisma.auditLog.count({ where: { action: 'REFUND_MANUALLY_SETTLED', entityId: refund.id } })).toBe(1);
    });

    it('gateway refunds cannot be settled by hand, and another owner cannot settle a refund', async () => {
      const { booking } = await f.bookAndPay(ownerA.fx2, fx.customer, ['L1']);
      await api().post(`/admin/bookings/${booking.id}/cancel`, admin.token, { reason: 'test cancel' });
      const refund = await h.prisma.refund.findFirstOrThrow({ where: { bookingId: booking.id } });
      const gateway = await api().post(`/admin/refunds/${refund.id}/settle-manual`, admin.token, { reference: 'Cash receipt 1' });
      expect(gateway.status).toBe(409);
      expect(gateway.body.error.code).toBe('NOT_MANUAL_REFUND');
      const other = await f.ownerWithTrip('P3OTHER');
      const intruder = await f.k.staff('BUS_OWNER', 'owner-other@test.ipbs.dev', other.owner.id);
      expect([403, 404]).toContain((await api().post(`/admin/refunds/${refund.id}/settle-manual`, intruder.token, { reference: 'Cash receipt 1' })).status);
    });

    it('a request raised by a platform user cannot be approved by the same user', async () => {
      const id = (await request(admin.token, ownerA.trip.id, { kind: 'CANCEL', reason: 'Route closed by authority' })).body.data.id as string;
      const self = await api().post(`/admin/trip-change-requests/${id}/approve`, admin.token, {});
      expect(self.status).toBe(403);
      expect(self.body.error.code).toBe('SELF_APPROVAL_FORBIDDEN');
      expect((await h.prisma.trip.findUniqueOrThrow({ where: { id: ownerA.trip.id } })).isActive).toBe(true);
    });

    it('a reschedule moves the trip, and is refused if it would overlap another trip of the bus', async () => {
      const dep = futureDeparture(20, 9);
      const other = (await api().post('/admin/trips', ownerUser.token, tripBody(ownerA.bus.id, dep))).body.data.id as string;
      expect(other).toBeDefined();

      const bad = (await request(ownerUser.token, ownerA.trip.id, { kind: 'RESCHEDULE', reason: 'Move to avoid festival', newDepartureTime: new Date(dep.getTime() + 3_600_000).toISOString(), newArrivalTime: new Date(dep.getTime() + 9 * 3_600_000).toISOString() })).body.data.id as string;
      const clash = await api().post(`/admin/trip-change-requests/${bad}/approve`, admin.token, {});
      expect(clash.status).toBe(409);
      expect((await h.prisma.tripChangeRequest.findUniqueOrThrow({ where: { id: bad } })).status).toBe('PENDING');
      expect((await api().post(`/admin/trip-change-requests/${bad}/reject`, admin.token, {})).status).toBe(400);
      expect((await api().post(`/admin/trip-change-requests/${bad}/reject`, admin.token, { reason: 'Clashes with another trip' })).body.data.status).toBe('REJECTED');

      const newDep = new Date(dep.getTime() + 60 * 3_600_000);
      const good = (await request(ownerUser.token, ownerA.trip.id, { kind: 'RESCHEDULE', reason: 'Move a few days later', newDepartureTime: newDep.toISOString(), newArrivalTime: new Date(newDep.getTime() + 8 * 3_600_000).toISOString() })).body.data.id as string;
      expect((await api().post(`/admin/trip-change-requests/${good}/approve`, admin.token, {})).status).toBe(200);
      expect((await h.prisma.trip.findUniqueOrThrow({ where: { id: ownerA.trip.id } })).departureTime.toISOString()).toBe(newDep.toISOString());
    });

    it('validates reschedule input and refuses departed or already-cancelled trips', async () => {
      expect((await request(ownerUser.token, ownerA.trip.id, { kind: 'RESCHEDULE', reason: 'No times given' })).status).toBe(400);
      expect((await request(ownerUser.token, ownerA.trip.id, { kind: 'RESCHEDULE', reason: 'Times in the past', newDepartureTime: '2020-01-01T10:00:00Z', newArrivalTime: '2020-01-01T18:00:00Z' })).status).toBe(400);
      expect((await request(ownerUser.token, ownerA.trip.id, { kind: 'CANCEL', reason: 'x' })).status).toBe(400);
      await h.prisma.trip.update({ where: { id: ownerA.trip.id }, data: { isActive: false } });
      expect((await request(ownerUser.token, ownerA.trip.id, { kind: 'CANCEL', reason: 'Already gone trip' })).body.error.code).toBe('TRIP_NOT_ACTIVE');
    });
  });
});
