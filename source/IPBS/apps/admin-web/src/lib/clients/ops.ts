import { api, type Page } from '@/lib/api';

export type BusApprovalStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
export type DocumentReview = 'PENDING' | 'VERIFIED' | 'REJECTED';
export type TripChangeKind = 'CANCEL' | 'RESCHEDULE';
export type TripChangeStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export const busApi = {
  approve: (id: string) => api.post<unknown>(`/admin/buses/${id}/approve`, {}),
  reject: (id: string, reason: string) => api.post<unknown>(`/admin/buses/${id}/reject`, { reason }),
  resubmit: (id: string) => api.post<unknown>(`/admin/buses/${id}/resubmit`, {}),
  verifyDocument: (busId: string, id: string) => api.post<unknown>(`/admin/buses/${busId}/documents/${id}/verify`, {}),
  rejectDocument: (busId: string, id: string, reason: string) => api.post<unknown>(`/admin/buses/${busId}/documents/${id}/reject`, { reason }),
};

export interface TripChangeRequest {
  id: string;
  tripId: string;
  ownerId: string;
  ownerName: string;
  kind: TripChangeKind;
  status: TripChangeStatus;
  reason: string;
  newDepartureTime: string | null;
  newArrivalTime: string | null;
  requestedByUserId: string;
  decidedByUserId: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  activeBookings?: number;
  trip: { route: string; bus: string; departureTime: string; arrivalTime: string; isActive: boolean };
}

export interface CreateTripChange {
  kind: TripChangeKind;
  reason: string;
  newDepartureTime?: string;
  newArrivalTime?: string;
}

export const tripChangeApi = {
  create: (tripId: string, body: CreateTripChange) => api.post<TripChangeRequest>(`/admin/trips/${tripId}/change-requests`, body),
  list: (q: { page?: number; status?: TripChangeStatus | '' }, signal?: AbortSignal): Promise<Page<TripChangeRequest>> =>
    api.page<TripChangeRequest>('/admin/trip-change-requests', { page: q.page, pageSize: 15, status: q.status || undefined }, signal),
  approve: (id: string, note?: string) => api.post<TripChangeRequest>(`/admin/trip-change-requests/${id}/approve`, { note }),
  reject: (id: string, reason: string) => api.post<TripChangeRequest>(`/admin/trip-change-requests/${id}/reject`, { reason }),
};

export interface StaffRole { id: string; name: string; description: string | null; scope: 'PLATFORM' | 'OWNER'; permissions: string[] }
export const staffApi = { roles: (signal?: AbortSignal) => api.get<StaffRole[]>('/admin/staff-roles', undefined, signal) };

export const OFFLINE_SOURCES = ['WALK_IN', 'OFFLINE', 'AGENT', 'ADMIN'] as const;
export type OfflineSource = (typeof OFFLINE_SOURCES)[number];
export const OFFLINE_PAYMENT_METHODS = ['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'CREDIT', 'OTHER'] as const;
export type OfflinePaymentMethod = (typeof OFFLINE_PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<OfflinePaymentMethod, string> = { CASH: 'Cash', UPI: 'UPI', CARD: 'Card', BANK_TRANSFER: 'Bank transfer', CREDIT: 'On credit', OTHER: 'Other' };

export interface OfflineBookingBody {
  tripId: string;
  seatIds: string[];
  boardingPointId: string;
  droppingPointId: string;
  passengers: Array<{ seatId: string; name: string; age: number; gender: 'MALE' | 'FEMALE' | 'OTHER'; mobile?: string }>;
  contact: { name: string; phone: string; email?: string };
  source: OfflineSource;
  couponCode?: string;
  payment: { method: OfflinePaymentMethod; amount: number; reference?: string };
}

export interface FareQuote { baseFare: number; discount: number; taxes: number; convenienceFee: number; totalAmount: number; currency?: string; seatCount: number }

export interface TripPoints {
  id: string;
  boardingPoints: Array<{ id: string; name: string; time?: string }>;
  droppingPoints: Array<{ id: string; name: string; time?: string }>;
}

export const refundApi = {
  settleManual: (id: string, reference: string) => api.post<unknown>(`/admin/refunds/${id}/settle-manual`, { reference }),
};

export const sellApi = {
  quote: (tripId: string, seatIds: string[], couponCode?: string) => api.post<FareQuote>('/bookings/quote', { tripId, seatIds, couponCode: couponCode || undefined }),
  tripPoints: (tripId: string, signal?: AbortSignal) => api.get<TripPoints>(`/trips/${tripId}`, undefined, signal),
  create: (body: OfflineBookingBody) => api.post<{ id: string; pnr: string; status: string; amountPaid: number; balanceDue: number; fare: { totalAmount: number } }>('/admin/bookings', body),
  ticket: (bookingId: string, pnr: string) => api.download(`/bookings/${bookingId}/ticket`, `ticket-${pnr}.pdf`),
};

export interface Manifest {
  trip: { id: string; route: string; departureTime: string; arrivalTime: string; bus: { name: string; registrationNumber: string } };
  summary: { bookings: number; passengers: number; boarded: number; totalCollected: number; totalBalanceDue: number };
  rows: Array<{
    seatNumber: string; passengerName: string; age: number; gender: string; mobile: string | null; pnr: string; bookingStatus: string; source: string;
    boardingPoint: string; droppingPoint: string; fare: number; balanceDue: number; paymentStatus: string; boarded: boolean;
  }>;
}
export const manifestApi = { get: (tripId: string, signal?: AbortSignal) => api.get<Manifest>(`/admin/trips/${tripId}/manifest`, undefined, signal) };

export type ExpenseStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED';
export interface ExpenseCategory { id: string; code: string; name: string; kind: 'EXPENSE' | 'INCOME'; isActive: boolean }
export interface Expense {
  receiptCount?: number;
  id: string; ownerId: string; amount: number; currency: string; incurredOn: string; description: string | null; payee: string | null; status: ExpenseStatus; rejectionReason: string | null;
  category: { id: string; code: string; name: string; kind: string }; bus: { id: string; registrationNumber: string; name: string } | null;
}
export interface CreateExpense { categoryId: string; amount: number; incurredOn: string; busId?: string; description?: string; payee?: string; submit?: boolean; ownerId?: string }

export const expenseApi = {
  categories: (ownerId?: string, signal?: AbortSignal) => api.get<ExpenseCategory[]>('/admin/finance/expense-categories', { ownerId }, signal),
  list: (q: { page?: number; status?: string; busId?: string; ownerId?: string }, signal?: AbortSignal): Promise<Page<Expense>> =>
    api.page<Expense>('/admin/finance/expenses', { ...q, pageSize: 15 }, signal),
  create: (body: CreateExpense) => api.post<Expense>('/admin/finance/expenses', body),
  submit: (id: string) => api.post<Expense>(`/admin/finance/expenses/${id}/submit`, {}),
  approve: (id: string) => api.post<Expense>(`/admin/finance/expenses/${id}/approve`, {}),
  reject: (id: string, reason: string) => api.post<Expense>(`/admin/finance/expenses/${id}/reject`, { reason }),
  remove: (id: string) => api.delete<unknown>(`/admin/finance/expenses/${id}`),
};
