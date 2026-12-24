export type BookingStatus = 'PENDING' | 'CONFIRMED' | 'CANCELLATION_REQUESTED' | 'CANCELLED' | 'COMPLETED' | 'EXPIRED' | 'FAILED';
export type PaymentStatus = 'SUCCESS' | 'FAILED' | 'CREATED' | 'REFUNDED' | 'NONE';
export type BusType = 'SEATER' | 'SLEEPER' | 'SEATER_SLEEPER';
export type Deck = 'LOWER' | 'UPPER';
export type SeatType = 'SEATER' | 'SLEEPER_SINGLE' | 'SLEEPER_DOUBLE';
export type SeatStatus = 'AVAILABLE' | 'LOCKED' | 'BOOKED' | 'BLOCKED' | 'RESERVED';

export const BOOKING_STATUSES: BookingStatus[] = ['PENDING', 'CONFIRMED', 'CANCELLATION_REQUESTED', 'CANCELLED', 'COMPLETED', 'EXPIRED', 'FAILED'];

export interface BookingListItem {
  id: string;
  pnr: string;
  status: BookingStatus;
  route: string;
  journeyDate: string;
  departureTime: string;
  passengers: string[];
  seats: string[];
  contactName: string;
  contactPhone: string;
  totalAmount: number;
  paymentStatus: PaymentStatus;
  createdAt: string;
  bookedAt: string;
}

export interface BookingDetail {
  id: string;
  pnr: string;
  status: BookingStatus;
  createdAt: string;
  confirmedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  lockExpiresAt: string | null;
  trip: {
    id: string;
    source: string;
    destination: string;
    journeyDate: string;
    departureTime: string;
    arrivalTime: string;
    bus: { name: string; registrationNumber: string; busType: BusType; isAc: boolean };
  };
  boardingPoint: { name: string; address: string; landmark: string | null; time: string };
  droppingPoint: { name: string; address: string; landmark: string | null; time: string };
  passengers: { id: string; name: string; age: number; gender: string; mobile: string; email: string; seatNumber: string; fare: number }[];
  contact: { name: string; phone: string; email: string };
  fare: { baseFare: number; discount: number; taxes: number; convenienceFee: number; totalAmount: number };
  payment: { status: PaymentStatus; provider: string; orderId: string; paymentId: string | null; amount: number; paidAt: string | null } | null;
  refund: { id: string; amount: number; status: string; processedAt: string | null; manual: boolean } | null;
  refundEstimatePercent: number | null;
}

export interface DashboardData {
  totalBookings: number;
  todayBookings: number;
  revenue: number;
  todayRevenue: number;
  occupancyPercent: number;
  pendingCancellations: number;
  upcomingTrips: { id: string; route: string; bus: string; departureTime: string; seatsBooked: number; totalSeats: number }[];
  recentBookings: BookingListItem[];
  revenueLast7Days: { date: string; bookings: number; revenue: number }[];
}

export interface Bus {
  id: string;
  registrationNumber: string;
  name: string;
  busType: BusType;
  isAc: boolean;
  amenities: string[];
  isActive: boolean;
  /** Platform approval of the bus; only APPROVED + active buses can run trips. */
  approvalStatus: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
  approvedAt: string | null;
  rejectionReason: string | null;
  operational: boolean;
  owner?: { id: string; name: string };
  totalSeats: number;
  totalBerths: number;
  seatLayout: { id: string; name: string };
  tripCount: number;
}

export interface SeatLayoutSummary {
  id: string;
  name: string;
  description: string | null;
  totalSeats: number;
  totalBerths: number;
  rows: number;
  columns: number;
}

export interface LayoutSeat {
  seatNumber: string;
  deck: Deck;
  seatType: SeatType;
  rowIndex: number;
  colIndex: number;
}

export interface SeatLayoutDetail extends SeatLayoutSummary {
  seats: LayoutSeat[];
}

export interface City {
  id: string;
  name: string;
  state: string;
  isActive: boolean;
}

export interface RoutePoint {
  id: string;
  name: string;
  address: string;
  landmark: string | null;
  offsetMinutes: number;
  isActive: boolean;
}

export interface RouteItem {
  id: string;
  source: { id: string; name: string };
  destination: { id: string; name: string };
  distanceKm: number;
  durationMinutes: number;
  isActive: boolean;
  boardingPoints: RoutePoint[];
  droppingPoints: RoutePoint[];
}

export interface Staff {
  id: string;
  name: string;
  phone: string;
  licenseNumber?: string;
  isActive: boolean;
}

export interface TripSummary {
  id: string;
  isActive: boolean;
  journeyDate: string;
  departureTime: string;
  arrivalTime: string;
  durationMinutes: number;
  route: { id: string; source: string; destination: string; distanceKm: number };
  bus: { id: string; name: string; registrationNumber: string; busType: BusType; isAc: boolean };
  fares: { seater: number; sleeperSingle: number; sleeperDouble: number };
  fromPrice: number;
  totalSeats: number;
  availableSeats: number;
  bookedSeats: number;
  driver: { id: string; name: string; phone: string } | null;
  conductor: { id: string; name: string; phone: string } | null;
}

export interface TripSeat {
  id: string;
  seatNumber: string;
  seatType: SeatType;
  deck: Deck;
  rowIndex: number;
  colIndex: number;
  price: number;
  status: SeatStatus;
  blockReason: string | null;
  reservedFor?: string | null;
  reservedUntil?: string | null;
  passenger: { name: string; gender: string; age: number; pnr: string } | null;
}

export interface SeatMapData {
  tripId: string;
  busName: string;
  route: { source: string; destination: string };
  departureTime: string;
  layout: { id: string; name: string; rows: number; columns: number };
  decks: { deck: Deck; seats: TripSeat[] }[];
  summary: { total: number; available: number; locked: number; booked: number; blocked: number; reserved: number };
}
