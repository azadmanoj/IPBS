/**
 * Idempotent development seed. Creates DEMO data only – refuses to run in production.
 * Run with: npm run db:seed
 *
 * Fleet note: IPBS starts with one sleeper coach; a small demo fleet is seeded so that filters,
 * sorting and occupancy reports can be exercised locally. Delete extra buses in the admin panel if unwanted.
 */
import { BusType, Deck, PrismaClient, SeatType } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Load the repo-root .env when not already provided (npm workspaces run from packages/prisma).
const rootEnv = path.resolve(__dirname, '../../../.env');
if (!process.env.DATABASE_URL && existsSync(rootEnv)) {
  for (const line of readFileSync(rootEnv, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to seed demo data in production.');
}

const prisma = new PrismaClient();

const IST_OFFSET_MIN = 330;
const DAYS_BACK = 7;
const DAYS_AHEAD = 30;
const TAX_PERCENT = Number(process.env.TAX_PERCENT ?? 5);
const CONVENIENCE_FEE = Number(process.env.CONVENIENCE_FEE ?? 20);
const BCRYPT_ROUNDS = 10;

const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? 'Admin@12345';
const customerPassword = process.env.SEED_CUSTOMER_PASSWORD ?? 'Customer@12345';

// Deterministic pseudo-random so re-seeding a fresh DB yields the same demo data.
let rngState = 20261222;
const rand = () => {
  rngState = (rngState * 1664525 + 1013904223) % 4294967296;
  return rngState / 4294967296;
};
const randInt = (min: number, max: number) => Math.floor(rand() * (max - min + 1)) + min;
const pick = <T>(arr: T[]): T => arr[randInt(0, arr.length - 1)];
const shuffle = <T>(arr: T[]): T[] => {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = randInt(0, i);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};

interface SeatSpec {
  seatNumber: string;
  deck: Deck;
  seatType: SeatType;
  rowIndex: number;
  colIndex: number;
}

/** 2+1 sleeper: per deck 5 rows × (2 single berths | aisle | 1 double berth). */
function sleeperLayout(): SeatSpec[] {
  const seats: SeatSpec[] = [];
  for (const [deck, prefix] of [[Deck.LOWER, 'L'], [Deck.UPPER, 'U']] as const) {
    let n = 1;
    for (let row = 0; row < 5; row++) {
      for (const col of [0, 1, 3]) {
        seats.push({
          seatNumber: `${prefix}${n++}`,
          deck,
          seatType: col === 3 ? SeatType.SLEEPER_DOUBLE : SeatType.SLEEPER_SINGLE,
          rowIndex: row,
          colIndex: col,
        });
      }
    }
  }
  return seats;
}

/** 2+2 seater, 10 rows, single deck. */
function seaterLayout(): SeatSpec[] {
  const seats: SeatSpec[] = [];
  const letters = ['A', 'B', undefined, 'C', 'D'];
  for (let row = 0; row < 10; row++) {
    letters.forEach((letter, col) => {
      if (!letter) return;
      seats.push({ seatNumber: `${row + 1}${letter}`, deck: Deck.LOWER, seatType: SeatType.SEATER, rowIndex: row, colIndex: col });
    });
  }
  return seats;
}

const istDateTime = (y: number, m: number, d: number, h: number, min: number) =>
  new Date(Date.UTC(y, m, d, h, min) - IST_OFFSET_MIN * 60_000);

async function seedUsers() {
  const roles = Object.fromEntries(
    await Promise.all(
      (['SUPER_ADMIN', 'CUSTOMER'] as const).map(async (name) => [
        name,
        await prisma.role.upsert({
          where: { name },
          update: {},
          create: { name, description: name === 'SUPER_ADMIN' ? 'Platform super administrator' : 'Bus customer', isSystem: true },
        }),
      ]),
    ),
  );
  const adminHash = await bcrypt.hash(adminPassword, BCRYPT_ROUNDS);
  const customerHash = await bcrypt.hash(customerPassword, BCRYPT_ROUNDS);

  await prisma.user.upsert({
    where: { email: 'admin@ipbs.local' },
    update: {},
    create: { name: 'IPBS Admin (demo)', email: 'admin@ipbs.local', phone: '9000000001', passwordHash: adminHash, roleId: roles.SUPER_ADMIN.id },
  });
  // Sensitive changes need an independent approver (security.allow_self_approval is off by default), so local
  // development gets a second Super Admin to approve what the first one proposes.
  await prisma.user.upsert({
    where: { email: 'approver@ipbs.local' },
    update: {},
    create: { name: 'IPBS Approver (demo)', email: 'approver@ipbs.local', phone: '9000000003', passwordHash: adminHash, roleId: roles.SUPER_ADMIN.id },
  });
  const demo = await prisma.user.upsert({
    where: { email: 'customer@ipbs.local' },
    update: {},
    create: { name: 'Demo Customer', email: 'customer@ipbs.local', phone: '9000000002', passwordHash: customerHash, roleId: roles.CUSTOMER.id },
  });

  const others = [
    ['Aarav Sharma', 'aarav.demo@ipbs.local', '9811100001'],
    ['Priya Deshmukh', 'priya.demo@ipbs.local', '9811100002'],
    ['Rohan Verma', 'rohan.demo@ipbs.local', '9811100003'],
    ['Sneha Patil', 'sneha.demo@ipbs.local', '9811100004'],
    ['Vikram Joshi', 'vikram.demo@ipbs.local', '9811100005'],
    ['Ananya Iyer', 'ananya.demo@ipbs.local', '9811100006'],
  ];
  const customers = [demo];
  for (const [name, email, phone] of others) {
    customers.push(
      await prisma.user.upsert({
        where: { email },
        update: {},
        create: { name, email, phone, passwordHash: customerHash, roleId: roles.CUSTOMER.id },
      }),
    );
  }
  return customers;
}

async function seedNetwork() {
  const indore = await prisma.city.upsert({ where: { name: 'Indore' }, update: {}, create: { name: 'Indore', state: 'Madhya Pradesh' } });
  const pune = await prisma.city.upsert({ where: { name: 'Pune' }, update: {}, create: { name: 'Pune', state: 'Maharashtra' } });

  type P = [string, string, string, number];
  const makeRoute = async (sourceCityId: string, destinationCityId: string, boarding: P[], dropping: P[]) => {
    const route = await prisma.route.upsert({
      where: { sourceCityId_destinationCityId: { sourceCityId, destinationCityId } },
      update: {},
      create: { sourceCityId, destinationCityId, distanceKm: 595, durationMinutes: 630 },
    });
    if ((await prisma.boardingPoint.count({ where: { routeId: route.id } })) === 0) {
      await prisma.boardingPoint.createMany({
        data: boarding.map(([name, address, landmark, offsetMinutes]) => ({ routeId: route.id, name, address, landmark, offsetMinutes })),
      });
    }
    if ((await prisma.droppingPoint.count({ where: { routeId: route.id } })) === 0) {
      await prisma.droppingPoint.createMany({
        data: dropping.map(([name, address, landmark, offsetMinutes]) => ({ routeId: route.id, name, address, landmark, offsetMinutes })),
      });
    }
    return route;
  };

  const indoreStops: P[] = [
    ['Vijay Nagar Square', 'Scheme 54, Vijay Nagar, Indore', 'Near C21 Mall', 0],
    ['Bhawarkuan Square', 'Bhawarkuan Main Road, Indore', 'Near Bhawarkuan Chauraha', 25],
    ['Rajwada', 'Rajwada Chowk, Indore', 'Opposite Rajwada Palace', 45],
  ];
  const puneStops: P[] = [
    ['Swargate', 'Swargate Bus Stand, Pune', 'Near Swargate Metro', 0],
    ['Shivajinagar', 'Shivajinagar, Pune', 'Near Shivajinagar Station', 30],
    ['Wakad', 'Wakad Bridge, Pune', 'Near Wakad Chowk', 60],
  ];
  // Dropping offsets are minutes BEFORE arrival (0 = last stop).
  const puneDrops: P[] = [
    ['Wakad', 'Wakad Bridge, Pune', 'Near Wakad Chowk', 60],
    ['Shivajinagar', 'Shivajinagar, Pune', 'Near Shivajinagar Station', 30],
    ['Swargate', 'Swargate Bus Stand, Pune', 'Near Swargate Metro', 0],
  ];
  const indoreDrops: P[] = [
    ['Rajwada', 'Rajwada Chowk, Indore', 'Opposite Rajwada Palace', 45],
    ['Bhawarkuan Square', 'Bhawarkuan Main Road, Indore', 'Near Bhawarkuan Chauraha', 25],
    ['Vijay Nagar Square', 'Scheme 54, Vijay Nagar, Indore', 'Near C21 Mall', 0],
  ];

  return {
    indoreToPune: await makeRoute(indore.id, pune.id, indoreStops, puneDrops),
    puneToIndore: await makeRoute(pune.id, indore.id, puneStops, indoreDrops),
  };
}

async function ensureLayout(name: string, description: string, specs: SeatSpec[], rows: number, columns: number) {
  const layout = await prisma.seatLayout.upsert({
    where: { name },
    update: {},
    create: {
      name,
      description,
      totalSeats: specs.length,
      totalBerths: specs.reduce((sum, s) => sum + (s.seatType === SeatType.SLEEPER_DOUBLE ? 2 : 1), 0),
      rows,
      columns,
    },
  });
  if ((await prisma.busSeat.count({ where: { layoutId: layout.id } })) === 0) {
    await prisma.busSeat.createMany({ data: specs.map((s) => ({ ...s, layoutId: layout.id })) });
  }
  return layout;
}

async function platformOwner() {
  return prisma.busOwner.upsert({
    where: { code: 'IPBS-PLATFORM' },
    update: {},
    create: { code: 'IPBS-PLATFORM', type: 'BUSINESS', legalName: 'IPBS Platform Fleet', displayName: 'IPBS Platform Fleet', status: 'ACTIVE', verificationStatus: 'VERIFIED', isPlatformOwned: true, onboardedAt: new Date() },
  });
}

async function seedFleet() {
  const owner = await platformOwner();
  const sleeper = await ensureLayout('IPBS 2+1 Sleeper (30 berths)', 'Two decks; each deck has 5 rows of two single berths and one double berth.', sleeperLayout(), 5, 4);
  const seater = await ensureLayout('IPBS 2+2 Seater (40 seats)', 'Single deck, 10 rows of 2+2 seats.', seaterLayout(), 10, 5);

  const defs = [
    { reg: 'MP09-IP-0001', name: 'IPBS Sleeper Coach 01', type: BusType.SLEEPER, ac: true, layout: sleeper.id, amenities: ['AC', 'Charging point', 'Reading light', 'Blanket', 'Water bottle', 'Live tracking'] },
    { reg: 'MP09-IP-0002', name: 'IPBS Night Sleeper 02', type: BusType.SLEEPER, ac: true, layout: sleeper.id, amenities: ['AC', 'Charging point', 'Reading light', 'Blanket', 'Water bottle'] },
    { reg: 'MP09-IP-0003', name: 'IPBS Night Sleeper 03', type: BusType.SLEEPER, ac: true, layout: sleeper.id, amenities: ['AC', 'Charging point', 'Reading light', 'Blanket', 'Water bottle'] },
    { reg: 'MP09-IP-0004', name: 'IPBS Seater Express 04', type: BusType.SEATER, ac: false, layout: seater.id, amenities: ['Charging point', 'Water bottle', 'Live tracking'] },
    { reg: 'MP09-IP-0005', name: 'IPBS Seater Express 05', type: BusType.SEATER, ac: false, layout: seater.id, amenities: ['Charging point', 'Water bottle', 'Live tracking'] },
  ];
  const buses = [];
  for (const d of defs) {
    buses.push(
      await prisma.bus.upsert({
        where: { registrationNumber: d.reg },
        update: {},
        create: { ownerId: owner.id, registrationNumber: d.reg, name: d.name, busType: d.type, isAc: d.ac, seatLayoutId: d.layout, amenities: d.amenities },
      }),
    );
  }

  const driverDefs = [
    ['Ramesh Yadav', '9000000011', 'MP09-20150001234'],
    ['Sunil Pawar', '9000000013', 'MH12-20140005678'],
    ['Imran Khan', '9000000014', 'MP09-20180009012'],
  ];
  const conductorDefs = [
    ['Mahesh Kulkarni', '9000000012'],
    ['Deepak Chauhan', '9000000015'],
    ['Rahul Jadhav', '9000000016'],
  ];
  const drivers = [];
  for (const [name, phone, licenseNumber] of driverDefs) {
    drivers.push(await prisma.driver.upsert({ where: { licenseNumber }, update: {}, create: { ownerId: owner.id, name, phone, licenseNumber } }));
  }
  const conductors = [];
  for (const [name, phone] of conductorDefs) {
    conductors.push(await prisma.conductor.upsert({ where: { phone }, update: {}, create: { ownerId: owner.id, name, phone } }));
  }
  return { buses, drivers, conductors };
}

type Routes = Awaited<ReturnType<typeof seedNetwork>>;
type Fleet = Awaited<ReturnType<typeof seedFleet>>;

/**
 * Physically consistent demo timetable (a bus is never in two places):
 *  - Coach 01 runs Indore→Pune in the morning and Pune→Indore in the evening, every day.
 *  - Twin night coaches (02/03) and twin day seaters (04/05) swap directions on alternate days.
 */
function timetableFor(dayNumber: number, routes: Routes, fleet: Fleet) {
  const parity = dayNumber % 2;
  const [b1, b2, b3, b4, b5] = fleet.buses;
  const out = [
    { bus: b1, route: routes.indoreToPune, h: 6, m: 0, mins: 630, fares: [0, 1100, 1900] },
    { bus: b1, route: routes.puneToIndore, h: 19, m: 0, mins: 630, fares: [0, 1100, 1900] },
    { bus: parity === 0 ? b2 : b3, route: routes.indoreToPune, h: 21, m: 0, mins: 600, fares: [0, 1250, 2100] },
    { bus: parity === 0 ? b3 : b2, route: routes.puneToIndore, h: 21, m: 0, mins: 600, fares: [0, 1250, 2100] },
    { bus: parity === 0 ? b4 : b5, route: routes.indoreToPune, h: 13, m: 0, mins: 600, fares: [650, 0, 0] },
    { bus: parity === 0 ? b5 : b4, route: routes.puneToIndore, h: 13, m: 0, mins: 600, fares: [650, 0, 0] },
  ];
  return out;
}

async function seedTrips(routes: Routes, fleet: Fleet) {
  const seatsByLayout = new Map<string, Awaited<ReturnType<typeof prisma.busSeat.findMany>>>();
  const nowIst = new Date(Date.now() + IST_OFFSET_MIN * 60_000);
  let created = 0;

  for (let d = -DAYS_BACK; d < DAYS_AHEAD; d++) {
    const day = new Date(Date.UTC(nowIst.getUTCFullYear(), nowIst.getUTCMonth(), nowIst.getUTCDate() + d));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth();
    const dd = day.getUTCDate();
    const dayNumber = Math.floor(day.getTime() / 86_400_000);
    const staffIdx = dayNumber % fleet.drivers.length;

    for (const s of timetableFor(dayNumber, routes, fleet)) {
      const departureTime = istDateTime(y, m, dd, s.h, s.m);
      const arrivalTime = new Date(departureTime.getTime() + s.mins * 60_000);
      if (await prisma.trip.findUnique({ where: { busId_departureTime: { busId: s.bus.id, departureTime } } })) continue;

      if (!seatsByLayout.has(s.bus.seatLayoutId)) {
        seatsByLayout.set(s.bus.seatLayoutId, await prisma.busSeat.findMany({ where: { layoutId: s.bus.seatLayoutId } }));
      }
      const busSeats = seatsByLayout.get(s.bus.seatLayoutId)!;
      const [seaterFare, singleFare, doubleFare] = s.fares;
      const priceOf = (t: SeatType) => (t === SeatType.SEATER ? seaterFare : t === SeatType.SLEEPER_SINGLE ? singleFare : doubleFare);

      await prisma.$transaction(async (tx) => {
        const trip = await tx.trip.create({
          data: {
            ownerId: s.bus.ownerId,
            busId: s.bus.id,
            routeId: s.route.id,
            journeyDate: new Date(Date.UTC(y, m, dd)),
            departureTime,
            arrivalTime,
            seaterFare,
            sleeperSingleFare: singleFare,
            sleeperDoubleFare: doubleFare,
            driverId: fleet.drivers[staffIdx].id,
            conductorId: fleet.conductors[staffIdx].id,
          },
        });
        await tx.tripSeat.createMany({
          data: busSeats.map((seat) => ({ tripId: trip.id, busSeatId: seat.id, seatNumber: seat.seatNumber, price: priceOf(seat.seatType) })),
        });
      });
      created++;
    }
  }
  return created;
}

const FIRST = ['Aarav', 'Vivaan', 'Aditya', 'Arjun', 'Rohit', 'Karan', 'Nikhil', 'Siddharth', 'Amit', 'Rahul', 'Priya', 'Ananya', 'Sneha', 'Kavya', 'Neha', 'Pooja', 'Riya', 'Meera', 'Isha', 'Shruti'];
const LAST = ['Sharma', 'Verma', 'Patil', 'Deshmukh', 'Joshi', 'Kulkarni', 'Gupta', 'Jain', 'Mehta', 'Pawar', 'Chauhan', 'Iyer', 'Nair', 'Singh', 'Rathore'];
const FEMALE = new Set(['Priya', 'Ananya', 'Sneha', 'Kavya', 'Neha', 'Pooja', 'Riya', 'Meera', 'Isha', 'Shruti']);

const PNR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const usedPnrs = new Set<string>();
const makePnr = () => {
  let pnr: string;
  do {
    pnr = 'IP' + Array.from({ length: 8 }, () => PNR_ALPHABET[randInt(0, PNR_ALPHABET.length - 1)]).join('');
  } while (usedPnrs.has(pnr));
  usedPnrs.add(pnr);
  return pnr;
};

type Customer = Awaited<ReturnType<typeof seedUsers>>[number];

/** Creates a confirmed demo booking directly (bypassing the API) with a mock SUCCESS payment. */
async function createDemoBooking(
  trip: { id: string; ownerId: string; routeId: string; departureTime: Date; arrivalTime: Date },
  tripSeats: Array<{ id: string; seatNumber: string; price: { toNumber(): number } }>,
  customer: Customer,
  boardingPointId: string,
  droppingPointId: string,
  opts: { status?: 'CONFIRMED' | 'CANCELLED' | 'CANCELLATION_REQUESTED'; passengerNames?: string[] } = {},
) {
  const now = new Date();
  const status = opts.status ?? 'CONFIRMED';
  const base = Math.round(tripSeats.reduce((s, t) => s + t.price.toNumber() * 100, 0));
  const taxes = Math.round((base * TAX_PERCENT) / 100);
  const fee = CONVENIENCE_FEE * 100;
  const total = base + taxes + fee;

  const latestConfirm = Math.min(now.getTime() - 60_000, trip.departureTime.getTime() - 3_600_000);
  const earliestConfirm = Math.min(latestConfirm - 60_000, trip.departureTime.getTime() - 10 * 86_400_000);
  const confirmedAt = new Date(earliestConfirm + rand() * (latestConfirm - earliestConfirm));
  const pnr = makePnr();
  const firstName = pick(FIRST);

  const booking = await prisma.booking.create({
    data: {
      pnr,
      ownerId: trip.ownerId,
      amountPaid: status === 'CANCELLED' ? 0 : total / 100,
      userId: customer.id,
      tripId: trip.id,
      boardingPointId,
      droppingPointId,
      status: status === 'CONFIRMED' && trip.arrivalTime < now ? 'COMPLETED' : status,
      baseFare: base / 100,
      taxes: taxes / 100,
      convenienceFee: fee / 100,
      totalAmount: total / 100,
      contactName: customer.name,
      contactPhone: customer.phone ?? '9000000002',
      contactEmail: customer.email,
      lockExpiresAt: new Date(confirmedAt.getTime() + 10 * 60_000),
      confirmedAt,
      createdAt: new Date(confirmedAt.getTime() - 3 * 60_000),
      cancelledAt: status === 'CANCELLED' ? new Date(confirmedAt.getTime() + 3_600_000) : null,
      cancellationReason: status === 'CANCELLED' ? 'Change of plans (demo)' : status === 'CANCELLATION_REQUESTED' ? 'Unable to travel (demo)' : null,
      passengers: {
        create: tripSeats.map((seat, i) => {
          const first = opts.passengerNames?.[i]?.split(' ')[0] ?? (i === 0 ? firstName : pick(FIRST));
          const last = opts.passengerNames?.[i]?.split(' ').slice(1).join(' ') || pick(LAST);
          return {
            tripSeatId: seat.id,
            seatNumber: seat.seatNumber,
            name: `${first} ${last}`,
            age: randInt(19, 58),
            gender: FEMALE.has(first) ? 'FEMALE' : 'MALE',
            mobile: customer.phone ?? '9000000002',
            email: customer.email,
            fare: seat.price.toNumber(),
          };
        }),
      },
    },
  });

  const payment = await prisma.payment.create({
    data: {
      bookingId: booking.id,
      provider: 'mock',
      providerOrderId: `order_mock_${pnr.toLowerCase()}`,
      providerPaymentId: `pay_mock_${pnr.toLowerCase()}`,
      amount: total / 100,
      status: status === 'CANCELLED' ? 'REFUNDED' : 'SUCCESS',
      paidAt: confirmedAt,
      createdAt: confirmedAt,
    },
  });
  if (status === 'CANCELLED') {
    await prisma.refund.create({
      data: { paymentId: payment.id, bookingId: booking.id, amount: Math.round(total * 0.9) / 100, status: 'PROCESSED', providerRefundId: `rfnd_mock_${pnr.toLowerCase()}`, reason: 'Customer cancellation (demo)', processedAt: new Date(confirmedAt.getTime() + 7_200_000) },
    });
  } else {
    await prisma.tripSeat.updateMany({ where: { id: { in: tripSeats.map((s) => s.id) } }, data: { status: 'BOOKED', bookingId: booking.id } });
  }
  return booking;
}

async function seedDemoBookings(customers: Customer[]) {
  if ((await prisma.booking.count()) > 0) return 0;

  const now = new Date();
  const trips = await prisma.trip.findMany({
    where: { departureTime: { gte: new Date(now.getTime() - DAYS_BACK * 86_400_000), lte: new Date(now.getTime() + 8 * 86_400_000) } },
    include: { seats: { orderBy: { seatNumber: 'asc' } }, route: { include: { boardingPoints: true, droppingPoints: true } } },
    orderBy: { departureTime: 'asc' },
  });

  let count = 0;
  for (const trip of trips) {
    const isPast = trip.departureTime < now;
    const occupancy = isPast ? 0.45 + rand() * 0.4 : 0.15 + rand() * 0.35;
    const target = Math.floor(trip.seats.length * occupancy);
    const pool = shuffle(trip.seats);
    let used = 0;
    while (used < target) {
      const size = Math.min(randInt(1, 3), target - used);
      const chosen = pool.slice(used, used + size);
      used += size;
      const customer = pick(customers.slice(1)); // keep the demo customer's bookings explicit below
      const status = rand() < 0.07 ? 'CANCELLED' : rand() < 0.03 && !isPast ? 'CANCELLATION_REQUESTED' : 'CONFIRMED';
      await createDemoBooking(trip, chosen, customer, pick(trip.route.boardingPoints).id, pick(trip.route.droppingPoints).id, { status });
      count++;
    }
  }

  // Explicit bookings for the demo customer: upcoming, completed and cancelled.
  const demo = customers[0];
  const byTime = (cond: (t: (typeof trips)[number]) => boolean) => trips.find((t) => cond(t) && t.seats.some((s) => !s.bookingId));
  const free = async (tripId: string, n: number) =>
    prisma.tripSeat.findMany({ where: { tripId, status: 'AVAILABLE' }, orderBy: { seatNumber: 'asc' }, take: n });

  const upcoming = byTime((t) => t.departureTime.getTime() > now.getTime() + 2 * 86_400_000);
  const completed = byTime((t) => t.arrivalTime < now && t.departureTime > new Date(now.getTime() - 5 * 86_400_000));
  const cancelled = byTime((t) => t.departureTime.getTime() > now.getTime() + 4 * 86_400_000 && t.id !== upcoming?.id);

  for (const [trip, n, status] of [
    [upcoming, 2, 'CONFIRMED'],
    [completed, 1, 'CONFIRMED'],
    [cancelled, 1, 'CANCELLED'],
  ] as const) {
    if (!trip) continue;
    const seats = await free(trip.id, n);
    if (seats.length < n) continue;
    await createDemoBooking(trip, seats, demo, trip.route.boardingPoints[0].id, trip.route.droppingPoints[0].id, {
      status,
      passengerNames: ['Demo Customer', 'Asha Customer'],
    });
    count++;
  }
  return count;
}

async function seedCoupons() {
  await prisma.coupon.upsert({
    where: { code: 'WELCOME10' },
    update: {},
    create: { code: 'WELCOME10', description: '10% off (demo coupon)', discountType: 'PERCENT', value: 10, maxDiscount: 200, minAmount: 500 },
  });
  await prisma.coupon.upsert({
    where: { code: 'FLAT100' },
    update: {},
    create: { code: 'FLAT100', description: '₹100 off on bookings above ₹1500 (demo coupon)', discountType: 'FLAT', value: 100, minAmount: 1500 },
  });
}

async function main() {
  const customers = await seedUsers();
  const routes = await seedNetwork();
  const fleet = await seedFleet();
  const trips = await seedTrips(routes, fleet);
  await seedCoupons();
  const bookings = await seedDemoBookings(customers);
  console.log(`Seed complete. New trips: ${trips}, demo bookings: ${bookings}`);
  console.log('Demo accounts (local development only):');
  console.log('  admin    → admin@ipbs.local');
  console.log('  approver → approver@ipbs.local (second Super Admin for maker-checker approvals)');
  console.log('  customer → customer@ipbs.local');
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
