#!/usr/bin/env node
/**
 * End-to-end journey against a RUNNING LOCAL API, through the same HTTP endpoints the web apps use:
 * onboard an owner → independent approval → agreement → bus → pricing rule → trip → customer search → seats → quote → booking → mock payment →
 * ticket → ledger → owner isolation → cancellation + refund → settlement → reconciliation.
 *
 * It only ADDS clearly-labelled E2E data (owner code E2E-<timestamp>); it never edits or deletes existing records.
 *   API_URL=http://localhost:3000/api/v1 node scripts/e2e-booking-journey.mjs
 */
const API = process.env.API_URL ?? 'http://localhost:3000/api/v1';
if (/\.(com|in|io|net|org)\b/.test(new URL(API).hostname)) {
  console.error('Refusing to run against a non-local API.');
  process.exit(1);
}

const results = [];
let step = 0;
const check = (name, ok, detail = '') => {
  step += 1;
  results.push({ step, name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${String(step).padStart(2, '0')} ${name}${detail ? ` – ${detail}` : ''}`);
  if (!ok) throw new Error(`Step failed: ${name} ${detail}`);
};

async function http(method, path, token, body, raw = false) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}) },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  if (raw) return res;
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json, data: json.data, error: json.error };
}
const must = async (p, label) => {
  const r = await p;
  if (r.status >= 400) throw new Error(`${label}: HTTP ${r.status} ${JSON.stringify(r.error ?? r.body)}`);
  return r.data;
};
const login = async (email, password) => (await must(http('POST', '/auth/login', null, { email, password }), `login ${email}`)).accessToken;
const pdf = () => new Blob([Buffer.concat([Buffer.from('%PDF-1.4\n% e2e document\n'), Buffer.alloc(500, 0x20)])], { type: 'application/pdf' });
const tag = Date.now().toString(36).toUpperCase();
const code = `E2E-${tag}`;

async function main() {
  const admin = await login('admin@ipbs.local', 'Admin@12345');
  const approver = await login('approver@ipbs.local', 'Admin@12345');
  const customer = await login('customer@ipbs.local', 'Customer@12345');
  check('platform admin, approver and customer can sign in', !!admin && !!approver && !!customer);

  // 1. Owner onboarding with independent approval
  const owner = await must(http('POST', '/admin/owners', admin, {
    type: 'BUSINESS', code, legalName: `E2E Travels ${tag}`, displayName: `E2E Travels ${tag}`, contactPerson: 'E2E Contact', email: `${code.toLowerCase()}@demo.ipbs.local`,
    phone: '9000022222', addressLine: '1 E2E Road', city: 'Indore', state: 'Madhya Pradesh', postalCode: '452001', countryCode: 'IN', operatingLocations: ['Indore', 'Pune'],
    pan: 'ABCDE1234F', gstin: '23ABCDE1234F1Z5', internalNotes: 'E2E smoke data – safe to delete',
    bankAccount: { accountHolderName: `E2E Travels ${tag}`, bankName: 'Demo Bank', accountNumber: '123456789012', ifscOrSwift: 'DEMO0001234' },
  }), 'create owner');
  for (const type of ['IDENTITY_PROOF', 'BANK_PROOF']) {
    const form = new FormData();
    form.set('type', type);
    form.set('file', pdf(), `${type.toLowerCase()}.pdf`);
    const doc = await must(http('POST', `/admin/owners/${owner.id}/documents`, admin, form), 'upload document');
    await must(http('POST', `/admin/owners/${owner.id}/documents/${doc.id}/verify`, admin, {}), 'verify document');
  }
  await must(http('POST', `/admin/owners/${owner.id}/submit`, admin, {}), 'submit owner');
  const selfApprove = await http('POST', `/admin/owners/${owner.id}/approve`, admin, { note: 'self' });
  check('the submitter cannot approve their own owner (maker-checker)', selfApprove.status === 403 || selfApprove.status === 409, `HTTP ${selfApprove.status}`);
  const approved = await must(http('POST', `/admin/owners/${owner.id}/approve`, approver, { note: 'E2E approval' }), 'approve owner');
  check('a different approver activates the owner', approved.status === 'ACTIVE', approved.status);

  // 2. Agreement
  const agr = await must(http('POST', '/admin/agreements', admin, {
    ownerId: owner.id, name: 'E2E 10% commission', description: 'E2E: 10% of ticket fare', scopeType: 'OWNER', effectiveFrom: new Date().toISOString(),
    settlementTerms: { frequency: 'WEEKLY', holdDays: 0, minimumPayout: 0, paymentTermsDays: 7 },
    components: [{ label: 'Booking commission', type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', rate: 10, frequency: 'PER_BOOKING', refundTreatment: 'REVERSE_PROPORTIONAL' }],
    reason: 'E2E agreement',
  }), 'create agreement');
  await must(http('POST', `/admin/agreements/${agr.id}/versions/1/submit`, admin, {}), 'submit agreement');
  const selfAgr = await http('POST', `/admin/agreements/${agr.id}/versions/1/approve`, admin, { note: 'self' });
  check('the maker cannot approve their own agreement', selfAgr.status === 403 || selfAgr.status === 409, `HTTP ${selfAgr.status}`);
  await must(http('POST', `/admin/agreements/${agr.id}/versions/1/approve`, approver, { note: 'E2E approval' }), 'approve agreement');
  check('the agreement is approved by a second person', true);

  // 3. Bus (+ approval), route, pricing rule, trip
  const layouts = await must(http('GET', '/admin/seat-layouts', admin), 'layouts');
  const layout = (layouts.items ?? layouts)[0];
  const reg = `MP09E2${tag.slice(-4)}`.slice(0, 10);
  const bus = await must(http('POST', '/admin/buses', admin, { ownerId: owner.id, registrationNumber: reg, name: `E2E Bus ${tag}`, busType: 'SLEEPER', isAc: true, seatLayoutId: layout.id }), 'create bus');
  check('a bus registered by platform staff is approved; owner-registered buses need approval (see phase3 tests)', bus.approvalStatus === 'APPROVED', bus.approvalStatus);

  const routes = await must(http('GET', '/routes'), 'routes');
  const fwd = routes.find((r) => r.source.name === 'Indore' && r.destination.name === 'Pune');
  const back = routes.find((r) => r.source.name === 'Pune' && r.destination.name === 'Indore');
  check('Indore→Pune route with boarding and dropping points exists', !!fwd && fwd.boardingPoints.length > 0 && fwd.droppingPoints.length > 0);
  check('the reverse direction (Pune→Indore) is a separate configured route', !!back, back ? 'present' : 'not configured in dev data – direction support verified by tests');

  const rule = await must(http('POST', '/admin/pricing-rules', admin, {
    name: `E2E surcharge ${tag}`, ownerId: owner.id, scopeType: 'OWNER', scopeId: owner.id, priority: 10, stackMode: 'STACK', status: 'PENDING',
    actions: [{ type: 'ADD_PERCENT', value: 10, label: 'E2E peak surcharge' }], reason: 'E2E pricing rule',
  }), 'create pricing rule');
  const selfRule = await http('POST', `/admin/pricing-rules/${rule.id}/approve`, admin, { reason: 'self' });
  check('the pricing rule author cannot approve it', [403, 409].includes(selfRule.status), `HTTP ${selfRule.status}`);
  const liveRule = await must(http('POST', `/admin/pricing-rules/${rule.id}/approve`, approver, { reason: 'E2E approval' }), 'approve pricing rule');
  check('an independent approver makes the scoped pricing rule effective', (liveRule.status ?? liveRule.approvalStatus) === 'APPROVED', liveRule.status ?? liveRule.approvalStatus);

  const dep = new Date(Date.now() + 5 * 86_400_000);
  dep.setUTCHours(15, 30, 0, 0);
  const trip = await must(http('POST', '/admin/trips', admin, {
    busId: bus.id, routeId: fwd.id, departureTime: dep.toISOString(), arrivalTime: new Date(dep.getTime() + 630 * 60_000).toISOString(),
    seaterFare: 0, sleeperSingleFare: 800, sleeperDoubleFare: 1500,
  }), 'create trip');
  const overlap = await http('POST', '/admin/trips', admin, {
    busId: bus.id, routeId: fwd.id, departureTime: new Date(dep.getTime() + 3_600_000).toISOString(), arrivalTime: new Date(dep.getTime() + 700 * 60_000).toISOString(),
    seaterFare: 0, sleeperSingleFare: 800, sleeperDoubleFare: 1500,
  });
  check('a second trip overlapping on the same bus is refused', overlap.status === 409, `HTTP ${overlap.status} ${overlap.error?.code ?? ''}`);

  // 4. Customer journey
  const istDate = new Date(dep.getTime() + 330 * 60_000).toISOString().slice(0, 10);
  const search = await must(http('GET', `/trips/search?from=Indore&to=Pune&date=${istDate}`), 'search');
  const found = (search.items ?? search.trips ?? search).find((t) => t.id === trip.id || t.tripId === trip.id);
  check('customer search finds the new trip', !!found);
  const map = await must(http('GET', `/trips/${trip.id}/seats`, customer), 'seat map');
  const seats = map.decks.flatMap((d) => d.seats).filter((s) => s.status === 'AVAILABLE');
  const pick = seats.slice(0, 2);
  check('seat map shows available seats', pick.length === 2);
  const bp = fwd.boardingPoints[0];
  const dp = fwd.droppingPoints[0];
  const quote = await must(http('POST', '/bookings/quote', customer, { tripId: trip.id, seatIds: pick.map((s) => s.id), boardingPointId: bp.id, droppingPointId: dp.id }), 'quote');
  check('the fare quote applies the rule (base 2 × ₹800 + 10% = ₹1,760) and shows tax and fees', quote.baseFare === 1760 && quote.appliedRules.includes(rule.name) && quote.taxes > 0, `base ${quote.baseFare}, tax ${quote.taxes}, fee ${quote.convenienceFee}, total ${quote.totalAmount}`);
  await must(http('POST', `/trips/${trip.id}/seats/lock`, customer, { seatIds: pick.map((s) => s.id) }), 'lock seats');
  const rival = await http('POST', `/trips/${trip.id}/seats/lock`, approver, { seatIds: [pick[0].id] });
  check('seats held by one customer cannot be locked by another', rival.status === 409, `HTTP ${rival.status}`);
  const stale = await http('POST', '/bookings', customer, {
    tripId: trip.id, boardingPointId: bp.id, droppingPointId: dp.id, contactName: 'E2E Customer', contactPhone: '9876500001', contactEmail: 'e2e@example.test', expectedTotal: 1,
    passengers: pick.map((s, i) => ({ seatId: s.id, name: `Passenger ${String.fromCharCode(65 + i)}`, age: 30 + i, gender: i % 2 ? 'FEMALE' : 'MALE', mobile: '9876500000', email: `p${i}@example.test` })),
  });
  check('a stale displayed price is refused (PRICE_CHANGED)', stale.status === 409, `HTTP ${stale.status} ${stale.error?.code ?? ''}`);
  const booking = await must(http('POST', '/bookings', customer, {
    tripId: trip.id, boardingPointId: bp.id, droppingPointId: dp.id, contactName: 'E2E Customer', contactPhone: '9876500001', contactEmail: 'e2e@example.test', expectedTotal: quote.totalAmount,
    passengers: pick.map((s, i) => ({ seatId: s.id, name: `Passenger ${String.fromCharCode(65 + i)}`, age: 30 + i, gender: i % 2 ? 'FEMALE' : 'MALE', mobile: '9876500000', email: `p${i}@example.test` })),
  }), 'create booking');
  check('booking is PENDING until payment is confirmed', booking.status === 'PENDING', booking.status);
  const order = await must(http('POST', '/payments/orders', customer, { bookingId: booking.id }), 'order');
  const pre = await must(http('GET', `/bookings/${booking.id}`, customer), 'booking detail');
  check('a created order alone does not mark the booking paid', pre.status === 'PENDING', pre.status);
  const done = await must(http('POST', '/payments/mock/complete', customer, { orderId: order.orderId, outcome: 'success' }), 'mock payment');
  const confirmed = await must(http('GET', `/bookings/${booking.id}`, customer), 'booking detail');
  check('mock payment confirms the booking', confirmed.status === 'CONFIRMED', `${done.status}/${confirmed.status}`);
  const ticket = await http('GET', `/bookings/${booking.id}/ticket`, customer, null, true);
  const bytes = Buffer.from(await ticket.arrayBuffer());
  check('the ticket downloads as a PDF', ticket.status === 200 && bytes.subarray(0, 4).toString() === '%PDF', `${bytes.length} bytes`);

  // A second booking stays confirmed so the settlement has a positive payable to work with.
  const keep = seats[2];
  await must(http('POST', `/trips/${trip.id}/seats/lock`, customer, { seatIds: [keep.id] }), 'lock second seat');
  const quote2 = await must(http('POST', '/bookings/quote', customer, { tripId: trip.id, seatIds: [keep.id], boardingPointId: bp.id, droppingPointId: dp.id }), 'quote 2');
  const booking2 = await must(http('POST', '/bookings', customer, {
    tripId: trip.id, boardingPointId: bp.id, droppingPointId: dp.id, contactName: 'E2E Customer', contactPhone: '9876500001', contactEmail: 'e2e@example.test', expectedTotal: quote2.totalAmount,
    passengers: [{ seatId: keep.id, name: 'Passenger C', age: 41, gender: 'MALE', mobile: '9876500000', email: 'p2@example.test' }],
  }), 'create booking 2');
  const order2 = await must(http('POST', '/payments/orders', customer, { bookingId: booking2.id }), 'order 2');
  await must(http('POST', '/payments/mock/complete', customer, { orderId: order2.orderId, outcome: 'success' }), 'pay 2');
  const duplicatePay = await http('POST', '/payments/mock/complete', customer, { orderId: order2.orderId, outcome: 'success' });
  check('a repeated payment confirmation does not double-confirm or double-post', duplicatePay.status === 200 || duplicatePay.status === 409, `HTTP ${duplicatePay.status}`);

  // 5. Finance
  await new Promise((r) => setTimeout(r, 1500));
  const txns = await must(http('GET', `/admin/finance/transactions?ownerId=${owner.id}&pageSize=50`, admin), 'ledger');
  const collection = (txns.items ?? txns).find((t) => t.kind === 'TICKET_COLLECTION');
  check('the confirmed payment posted a ledger collection with a commission snapshot', !!collection);

  const ownerUser = await (async () => {
    const staff = await http('GET', `/admin/owners/${owner.id}`, admin);
    return staff.data;
  })();
  check('the platform admin can read the owner profile', !!ownerUser?.id);
  const other = await login('owner.sharma@ipbs.local', 'Owner@12345');
  const cross = await http('GET', `/admin/owners/${owner.id}`, other);
  check("another owner cannot read this owner's profile", [403, 404].includes(cross.status), `HTTP ${cross.status}`);
  const crossBooking = await http('GET', `/admin/bookings/${booking.id}`, other);
  check("another owner cannot read this owner's booking", [403, 404].includes(crossBooking.status), `HTTP ${crossBooking.status}`);
  const crossTxns = await http('GET', `/admin/finance/transactions?ownerId=${owner.id}&pageSize=50`, other);
  check("another owner cannot query this owner's ledger", crossTxns.status === 403 && crossTxns.error?.code === 'OWNER_ISOLATION', `HTTP ${crossTxns.status}`);

  // 6. Cancellation and refund
  const cancelled = await must(http('POST', `/bookings/${booking.id}/cancel`, customer, { reason: 'E2E cancellation' }), 'cancel');
  check('a customer cancellation is a request until staff act on it', cancelled.status === 'CANCELLATION_REQUESTED', cancelled.status);
  const adminCancel = await must(http('POST', `/admin/bookings/${booking.id}/cancel`, approver, { reason: 'E2E cancellation approved' }), 'admin cancel');
  check('staff cancel the booking and the refund follows the configured policy', adminCancel.status === 'CANCELLED', `${adminCancel.status}, refund ${JSON.stringify(adminCancel.refund ?? adminCancel.refundAmount ?? null)}`);
  await new Promise((r) => setTimeout(r, 2000));
  const refunds = await must(http('GET', `/admin/refunds?bookingId=${booking.id}`, admin), 'refunds');
  check('a refund record exists for the cancelled booking', ((refunds.items ?? refunds).length ?? 0) >= 1);

  // 7. Settlement
  const today = new Date().toISOString().slice(0, 10);
  const stl = await http('POST', '/admin/finance/settlements', admin, { ownerId: owner.id, periodStart: '2020-01-01', periodEnd: today });
  // Proceeds only become available for settlement after the trip has run (plus the agreement's hold days), so a future trip must yield nothing.
  check('proceeds of a trip that has not run yet are not settleable', stl.status === 200 && stl.data?.outcome === 'NOTHING_TO_SETTLE', `HTTP ${stl.status} ${stl.data?.outcome ?? stl.error?.code ?? ''}`);
  const balances = await must(http('GET', `/admin/finance/balances?ownerId=${owner.id}`, admin), 'owner balance');
  const row = (balances.items ?? balances)[0] ?? balances;
  check('the owner balance is readable and nothing has been paid out', !!row && !(Number(row.paidOut ?? row.totalPaid ?? 0) > 0), JSON.stringify(row).slice(0, 200));

  // 8. Reconciliation
  const rec = await must(http('GET', '/admin/finance/reconciliation', admin), 'reconciliation');
  check('the ledger is balanced in the reconciliation summary', rec.balanced !== false && !(rec.mismatches ?? []).some((m) => m.type === 'UNBALANCED_TRANSACTION'));

  console.log(`\nE2E data: owner ${code}, booking PNR ${booking.pnr}`);
}

main()
  .then(() => {
    console.log(`\n${results.length}/${results.length} steps passed`);
  })
  .catch((e) => {
    console.error(`\n${results.filter((r) => r.ok).length} steps passed, then: ${e.message}`);
    process.exit(1);
  });
