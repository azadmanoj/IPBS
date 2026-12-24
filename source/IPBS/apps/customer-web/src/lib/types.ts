/** Types mirroring the IPBS REST API responses used by the customer website. */
export interface City {
  id: string;
  name: string;
  state: string;
}

export interface Point {
  id: string;
  name: string;
  address: string;
  landmark: string | null;
  time: string;
}

export interface TripSummary {
  id: string;
  journeyDate: string;
  departureTime: string;
  arrivalTime: string;
  durationMinutes: number;
  route: { id: string; source: string; destination: string; distanceKm: number };
  bus: { id: string; name: string; registrationNumber: string; busType: 'SEATER' | 'SLEEPER' | 'SEATER_SLEEPER'; isAc: boolean; amenities: string[] };
  fromPrice: number;
  totalSeats: number;
  availableSeats: number;
  boardingPoints: Point[];
  droppingPoints: Point[];
}

export type SeatStatus = 'AVAILABLE' | 'LOCKED' | 'BOOKED' | 'BLOCKED';
export type SeatType = 'SEATER' | 'SLEEPER_SINGLE' | 'SLEEPER_DOUBLE';

export interface Seat {
  id: string;
  seatNumber: string;
  seatType: SeatType;
  deck: 'LOWER' | 'UPPER';
  rowIndex: number;
  colIndex: number;
  price: number;
  status: SeatStatus;
  heldByMe: boolean;
  lockExpiresAt?: string;
}

export interface SeatMap {
  tripId: string;
  busName: string;
  route: { source: string; destination: string };
  departureTime: string;
  layout: { id: string; name: string; rows: number; columns: number };
  lockMinutes: number;
  decks: Array<{ deck: 'LOWER' | 'UPPER'; seats: Seat[] }>;
  summary: { total: number; available: number; locked: number; booked: number; blocked: number };
}

export interface FareBreakdown {
  baseFare: number;
  discount: number;
  taxes: number;
  /** Per-tax lines as priced for the booking; absent for quotes and bookings without a price snapshot. */
  taxBreakdown?: Array<{ code: string; name: string; percent: number; amount: number }> | null;
  convenienceFee: number;
  totalAmount: number;
  couponCode?: string | null;
  seatCount?: number;
}

export type BookingStatus = 'PENDING' | 'CONFIRMED' | 'CANCELLATION_REQUESTED' | 'CANCELLED' | 'COMPLETED' | 'EXPIRED' | 'FAILED';

export interface Booking {
  id: string;
  pnr: string;
  status: BookingStatus;
  createdAt: string;
  confirmedAt: string | null;
  cancelledAt: string | null;
  cancellationReason: string | null;
  lockExpiresAt: string;
  trip: {
    id: string;
    source: string;
    destination: string;
    journeyDate: string;
    departureTime: string;
    arrivalTime: string;
    bus: { name: string; registrationNumber: string; busType: string; isAc: boolean };
  };
  boardingPoint: Omit<Point, 'id'>;
  droppingPoint: Omit<Point, 'id'>;
  passengers: Array<{ id: string; name: string; age: number; gender: string; mobile: string; email: string; seatNumber: string; fare: number }>;
  contact: { name: string; phone: string; email: string };
  fare: FareBreakdown;
  payment: { status: string; provider: string; orderId: string; paymentId: string | null; amount: number; paidAt: string | null } | null;
  refund: { amount: number; status: string; processedAt: string | null } | null;
  canRequestCancellation: boolean;
  refundEstimatePercent: number | null;
  verifyUrl: string | null;
  qrCode: string | null;
}

export interface PaymentOrder {
  mode: 'mock' | 'razorpay';
  bookingId: string;
  orderId: string;
  amount: number;
  currency: string;
  keyId: string | null;
  pnr: string;
  expiresAt: string;
}

export interface RouteInfo {
  id: string;
  source: { id: string; name: string };
  destination: { id: string; name: string };
  distanceKm: number;
  durationMinutes: number;
}
