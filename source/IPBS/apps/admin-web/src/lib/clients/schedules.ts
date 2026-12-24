import { api, type Page } from '@/lib/api';

export type ScheduleKind = 'ONCE' | 'DAILY' | 'WEEKLY' | 'CUSTOM';
export type ScheduleStatus = 'ACTIVE' | 'PAUSED' | 'CANCELLED';

export interface Schedule {
  id: string; ownerId: string; busId: string; routeId: string; name: string; kind: ScheduleKind; status: ScheduleStatus;
  startDate: string | null; endDate: string | null; daysOfWeek: number[]; customDates: string[]; departureTime: string; durationMinutes: number; timezone: string;
  fares: { seater: number; sleeperSingle: number; sleeperDouble: number }; generatedThrough: string | null;
  bus?: string; route?: string; tripCount?: number;
}

export interface DateOutcome { date: string; departureTime: string | null; status: 'CREATED' | 'WOULD_CREATE' | 'SKIPPED_EXISTS' | 'CONFLICT' | 'INVALID'; code?: string; message?: string; tripId?: string }
export interface RunSummary { created: number; wouldCreate: number; skipped: number; conflicts: number; invalid: number }
export interface RunResult { dryRun: boolean; summary: RunSummary; results: DateOutcome[]; schedule?: Schedule; through?: string; horizon?: { from: string; through: string } }

export interface ScheduleInput {
  name: string; busId: string; routeId: string; kind: ScheduleKind; startDate?: string; endDate?: string; daysOfWeek?: number[]; customDates?: string[];
  departureTime: string; durationMinutes?: number; seaterFare: number; sleeperSingleFare: number; sleeperDoubleFare: number; driverId?: string; conductorId?: string;
  dryRun?: boolean; generate?: boolean;
}

export const scheduleApi = {
  list: (q: { page?: number; includeCancelled?: boolean }, signal?: AbortSignal): Promise<Page<Schedule>> => api.page<Schedule>('/admin/trip-schedules', { ...q, pageSize: 20 }, signal),
  create: (body: ScheduleInput) => api.post<RunResult>('/admin/trip-schedules', body),
  generate: (id: string, body: { through?: string; dryRun?: boolean }) => api.post<RunResult>(`/admin/trip-schedules/${id}/generate`, body),
  pause: (id: string) => api.post<Schedule>(`/admin/trip-schedules/${id}/pause`, {}),
  resume: (id: string) => api.post<Schedule>(`/admin/trip-schedules/${id}/resume`, {}),
  cancel: (id: string, reason: string, cancelFutureTrips: boolean) => api.post<{ switchedOffTrips: number; tripsWithBookings: string[] }>(`/admin/trip-schedules/${id}/cancel`, { reason, cancelFutureTrips }),
  duplicate: (tripId: string, dates: string[], dryRun: boolean) => api.post<RunResult>(`/admin/trips/${tripId}/duplicate`, { dates, dryRun }),
  cancelTrip: (tripId: string, reason: string) => api.post<{ cancelledBookings: number }>(`/admin/trips/${tripId}/cancel`, { reason }),
};
