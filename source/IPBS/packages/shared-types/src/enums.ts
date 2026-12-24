export const Role = {
  CUSTOMER: 'CUSTOMER',
  ADMIN: 'ADMIN',
} as const;
export type Role = (typeof Role)[keyof typeof Role];

export const BusType = {
  SEATER: 'SEATER',
  SLEEPER: 'SLEEPER',
  SEATER_SLEEPER: 'SEATER_SLEEPER',
} as const;
export type BusType = (typeof BusType)[keyof typeof BusType];

export const SeatType = {
  SEATER: 'SEATER',
  SLEEPER_SINGLE: 'SLEEPER_SINGLE',
  SLEEPER_DOUBLE: 'SLEEPER_DOUBLE',
} as const;
export type SeatType = (typeof SeatType)[keyof typeof SeatType];

export const Deck = {
  LOWER: 'LOWER',
  UPPER: 'UPPER',
} as const;
export type Deck = (typeof Deck)[keyof typeof Deck];

/** Seat status as presented to clients for a specific trip. */
export const SeatStatus = {
  AVAILABLE: 'AVAILABLE',
  LOCKED: 'LOCKED',
  BOOKED: 'BOOKED',
  BLOCKED: 'BLOCKED',
} as const;
export type SeatStatus = (typeof SeatStatus)[keyof typeof SeatStatus];

export const BookingStatus = {
  PENDING: 'PENDING',
  CONFIRMED: 'CONFIRMED',
  CANCELLATION_REQUESTED: 'CANCELLATION_REQUESTED',
  CANCELLED: 'CANCELLED',
  COMPLETED: 'COMPLETED',
  EXPIRED: 'EXPIRED',
  FAILED: 'FAILED',
} as const;
export type BookingStatus = (typeof BookingStatus)[keyof typeof BookingStatus];

export const PaymentStatus = {
  CREATED: 'CREATED',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
  REFUNDED: 'REFUNDED',
} as const;
export type PaymentStatus = (typeof PaymentStatus)[keyof typeof PaymentStatus];

export const RefundStatus = {
  PENDING: 'PENDING',
  PROCESSED: 'PROCESSED',
  FAILED: 'FAILED',
} as const;
export type RefundStatus = (typeof RefundStatus)[keyof typeof RefundStatus];

export const Gender = {
  MALE: 'MALE',
  FEMALE: 'FEMALE',
  OTHER: 'OTHER',
} as const;
export type Gender = (typeof Gender)[keyof typeof Gender];

export const PaymentMode = {
  MOCK: 'mock',
  RAZORPAY: 'razorpay',
} as const;
export type PaymentMode = (typeof PaymentMode)[keyof typeof PaymentMode];
