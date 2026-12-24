import { ForbiddenException } from '@nestjs/common';
import { AuthUser } from './decorators';

/**
 * Passenger data is personal data: only staff who need it see it. `passengers.view` unlocks names, phone numbers and
 * e-mail addresses (and manifests / tickets); without it the same screens still work but show masked values.
 * `bookings.view_all` decides whether a user sees every booking of their scope or only the bookings they created themselves.
 */
export const canSeePassengers = (u: AuthUser) => u.permissions.includes('passengers.view');
export const seesAllBookings = (u: AuthUser) => u.permissions.includes('bookings.view_all');

export function assertPassengerAccess(u: AuthUser) {
  if (!canSeePassengers(u)) throw new ForbiddenException({ code: 'PASSENGER_DATA_RESTRICTED', message: 'Your role does not include access to passenger details.' });
}

export const maskName = (n: string | null | undefined) => (n ? `${n.trim().charAt(0).toUpperCase()}•••` : n ?? null);
export const maskPhone = (p: string | null | undefined) => (p ? `${'X'.repeat(Math.max(0, p.length - 4))}${p.slice(-4)}` : p ?? null);
export const maskEmail = (e: string | null | undefined) => {
  if (!e) return e ?? null;
  const [local, domain] = e.split('@');
  return `${local.charAt(0)}•••@${domain ?? ''}`;
};

/** Masks the passenger / contact fields of a booking DTO (shape produced by BookingsService.toDto) unless the user may see them. */
export function redactBookingDto<T extends { passengers?: Array<Record<string, unknown>>; contact?: { name?: string; phone?: string; email?: string } }>(dto: T, u: AuthUser): T {
  if (canSeePassengers(u)) return dto;
  return {
    ...dto,
    ...(dto.passengers ? { passengers: dto.passengers.map((p) => ({ ...p, name: maskName(p.name as string), mobile: maskPhone(p.mobile as string), email: maskEmail(p.email as string) })) } : {}),
    ...(dto.contact ? { contact: { name: maskName(dto.contact.name), phone: maskPhone(dto.contact.phone), email: maskEmail(dto.contact.email) } } : {}),
  };
}
