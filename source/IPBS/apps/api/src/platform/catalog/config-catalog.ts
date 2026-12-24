import { z } from 'zod';
import { UPLOAD_HARD_CEILING_MB } from '../../common/uploads/upload-limits';

export type ConfigScopeName = 'GLOBAL' | 'OWNER' | 'ROUTE' | 'BUS' | 'TRIP';

export const CONFIG_CATEGORIES = [
  'business', 'financial', 'commission', 'registration', 'booking', 'cancellation', 'seat_lock', 'pricing', 'tax',
  'payment', 'settlement', 'fleet', 'staff_permissions', 'notification', 'route', 'customer', 'security', 'platform',
] as const;
export type ConfigCategory = (typeof CONFIG_CATEGORIES)[number];

export interface ConfigDefinition<S extends z.ZodTypeAny = z.ZodTypeAny> {
  category: ConfigCategory;
  description: string;
  schema: S;
  /** Initial GLOBAL value written on first start. Editable afterwards in the Super Admin UI. */
  seedDefault: z.infer<S>;
  /** Scopes at which the key may be overridden (precedence Trip > Bus > Route > Owner > Global). */
  scopes: ConfigScopeName[];
  /** Changes need approval by a second authorised user (maker-checker). */
  sensitive?: boolean;
  /** Owners may set this key for their own owner/buses/trips. */
  ownerEditable?: boolean;
  unit?: string;
}

const def = <S extends z.ZodTypeAny>(d: ConfigDefinition<S>) => d;

const ALL: ConfigScopeName[] = ['GLOBAL', 'OWNER', 'ROUTE', 'BUS', 'TRIP'];
const GLOBAL_OWNER: ConfigScopeName[] = ['GLOBAL', 'OWNER'];
const G: ConfigScopeName[] = ['GLOBAL'];

const money = z.number().min(0);
const percent = z.number().min(0).max(100);
const frequency = z.enum(['DAILY', 'WEEKLY', 'FORTNIGHTLY', 'MONTHLY', 'QUARTERLY']);
const bookingSource = z.enum(['ONLINE', 'ADMIN', 'OFFLINE', 'WALK_IN', 'AGENT']);
const paymentMethod = z.enum(['ONLINE', 'CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'CREDIT', 'OTHER']);
const channel = z.enum(['IN_APP', 'EMAIL', 'SMS', 'PUSH']);

export const CATALOG = {
  // ── 1. Business ──
  'business.display_name': def({ category: 'business', description: 'Brand / operator name shown to customers', schema: z.string().min(1).max(80), seedDefault: 'IPBS', scopes: GLOBAL_OWNER, ownerEditable: true }),
  'business.support_email': def({ category: 'business', description: 'Support e-mail address', schema: z.string().email(), seedDefault: 'support@ipbs.example', scopes: GLOBAL_OWNER, ownerEditable: true }),
  'business.support_phone': def({ category: 'business', description: 'Support phone number', schema: z.string().min(5).max(20), seedDefault: '+91 731 000 0000', scopes: GLOBAL_OWNER, ownerEditable: true }),

  // ── 2. Financial ──
  'financial.currency': def({ category: 'financial', description: 'ISO currency code used for fares, payments and ledgers', schema: z.string().length(3).regex(/^[A-Z]{3}$/), seedDefault: 'INR', scopes: GLOBAL_OWNER, sensitive: true }),
  'financial.supported_currencies': def({ category: 'financial', description: 'Currencies the platform may be configured with', schema: z.array(z.string().length(3)).min(1), seedDefault: ['INR'], scopes: G, sensitive: true }),
  'financial.fiscal_year_start_month': def({ category: 'financial', description: 'First month of the financial year (1-12)', schema: z.number().int().min(1).max(12), seedDefault: 4, scopes: G }),

  // ── 3. Commission ──

  // ── 4. Registration & subscription ──
  'registration.required_document_types': def({ category: 'registration', description: 'Document types an owner must upload before verification', schema: z.array(z.string().min(2)), seedDefault: ['IDENTITY_PROOF', 'BANK_PROOF'], scopes: G, sensitive: true }),
  'registration.require_verification_before_activation': def({ category: 'registration', description: 'Owners must be verified before they can be activated', schema: z.boolean(), seedDefault: true, scopes: G, sensitive: true }),
  'registration.document_types': def({ category: 'registration', description: 'Document types an owner may upload', schema: z.array(z.string().min(2)).min(1), seedDefault: ['IDENTITY_PROOF', 'ADDRESS_PROOF', 'BUSINESS_REGISTRATION', 'TAX_REGISTRATION', 'BANK_PROOF', 'OTHER'], scopes: G }),
  'registration.required_profile_fields': def({ category: 'registration', description: 'Owner profile fields that must be filled in before onboarding can be submitted for approval', schema: z.array(z.enum(['contactPerson', 'email', 'phone', 'addressLine', 'city', 'state', 'postalCode', 'operatingLocations', 'pan', 'gstin', 'registrationNumber'])), seedDefault: ['contactPerson', 'email', 'phone', 'addressLine', 'city', 'state', 'pan'], scopes: G, sensitive: true }),
  'registration.require_bank_account_before_approval': def({ category: 'registration', description: 'An owner needs at least one bank account on file before onboarding can be submitted for approval', schema: z.boolean(), seedDefault: true, scopes: G, sensitive: true }),
  'agreements.allow_backdating': def({ category: 'commission', description: 'Allow an agreement version to take effect on a date before today (leave OFF: financial records already posted are never re-priced)', schema: z.boolean(), seedDefault: false, scopes: G, sensitive: true }),
  'agreements.document_types': def({ category: 'commission', description: 'Document types that can be attached to commercial agreements', schema: z.array(z.string().min(2).max(40)).min(1), seedDefault: ['SIGNED_AGREEMENT', 'ANNEXURE', 'OTHER'], scopes: G }),
  'commission.require_owner_acceptance': def({ category: 'commission', description: 'A new agreement version needs the owner\'s acceptance before it can be approved', schema: z.boolean(), seedDefault: false, scopes: G, sensitive: true }),

  // ── 5. Booking ──
  'booking.max_seats_per_booking': def({ category: 'booking', description: 'Maximum seats in a single booking', schema: z.number().int().min(1).max(40), seedDefault: 6, scopes: ALL, ownerEditable: true }),
  'booking.reporting_minutes_before_boarding': def({ category: 'booking', description: 'Passengers are asked to reach the boarding point this many minutes before the boarding time (shown on tickets)', schema: z.number().int().min(0).max(240), seedDefault: 15, scopes: GLOBAL_OWNER, ownerEditable: true, unit: 'minutes' }),
  'booking.min_departure_buffer_minutes': def({ category: 'booking', description: 'Stop sales this many minutes before departure', schema: z.number().int().min(0).max(1440), seedDefault: 0, scopes: ALL, ownerEditable: true, unit: 'minutes' }),
  'booking.advance_booking_days': def({ category: 'booking', description: 'How far ahead (days) trips can be booked', schema: z.number().int().min(1).max(730), seedDefault: 90, scopes: ALL, ownerEditable: true, unit: 'days' }),
  'booking.allowed_sources': def({ category: 'booking', description: 'Booking channels that are enabled', schema: z.array(bookingSource).min(1), seedDefault: ['ONLINE', 'ADMIN', 'OFFLINE', 'WALK_IN', 'AGENT'], scopes: ALL, ownerEditable: true }),
  'booking.allow_partial_payment': def({ category: 'booking', description: 'Allow bookings to be confirmed with a partial payment', schema: z.boolean(), seedDefault: false, scopes: ALL, ownerEditable: true }),
  'booking.partial_payment_min_percent': def({ category: 'booking', description: 'Minimum share of the fare that must be paid to confirm a partially paid booking', schema: percent, seedDefault: 50, scopes: ALL, ownerEditable: true, unit: '%' }),
  'booking.allow_modifications': def({ category: 'booking', description: 'Allow passenger detail modifications after confirmation', schema: z.boolean(), seedDefault: true, scopes: ALL, ownerEditable: true }),
  'booking.modification_cutoff_hours': def({ category: 'booking', description: 'Modifications are blocked this many hours before departure', schema: z.number().min(0).max(720), seedDefault: 6, scopes: ALL, ownerEditable: true, unit: 'hours' }),

  // ── 6. Cancellation & refunds ──
  'cancellation.allow_customer_request': def({ category: 'cancellation', description: 'Customers may request cancellation of confirmed bookings', schema: z.boolean(), seedDefault: true, scopes: ALL, ownerEditable: true }),
  'cancellation.refund_slabs': def({
    category: 'cancellation',
    description: 'Refund percentage by hours remaining before departure (highest matching minHours applies)',
    schema: z.array(z.object({ minHoursBeforeDeparture: z.number().min(0), refundPercent: percent })).min(1),
    seedDefault: [
      { minHoursBeforeDeparture: 24, refundPercent: 90 },
      { minHoursBeforeDeparture: 12, refundPercent: 50 },
      { minHoursBeforeDeparture: 0, refundPercent: 0 },
    ],
    scopes: ALL, sensitive: true, ownerEditable: true,
  }),
  'cancellation.cutoff_hours_before_departure': def({ category: 'cancellation', description: 'No customer cancellation requests within this many hours of departure', schema: z.number().min(0).max(720), seedDefault: 0, scopes: ALL, ownerEditable: true, unit: 'hours' }),
  'cancellation.convenience_fee_refundable': def({ category: 'cancellation', description: 'Whether the convenience fee is included in refundable amounts', schema: z.boolean(), seedDefault: true, scopes: ALL, sensitive: true }),

  // ── 7. Seat lock ──
  'seat_lock.minutes': def({ category: 'seat_lock', description: 'How long selected seats stay locked for a customer', schema: z.number().int().min(1).max(240), seedDefault: 10, scopes: ALL, ownerEditable: true, unit: 'minutes' }),
  'seat_lock.payment_window_minutes': def({ category: 'seat_lock', description: 'Time allowed to pay after the booking is created', schema: z.number().int().min(1).max(240), seedDefault: 10, scopes: ALL, ownerEditable: true, unit: 'minutes' }),

  // ── 8. Pricing ──
  'pricing.convenience_fee': def({
    category: 'pricing', description: 'Convenience fee charged to the customer',
    schema: z.object({ mode: z.enum(['NONE', 'FIXED', 'PERCENT']), value: money, perSeat: z.boolean().default(false) }),
    seedDefault: { mode: 'FIXED', value: 20, perSeat: false }, scopes: GLOBAL_OWNER, sensitive: true,
  }),
  'pricing.fare_rounding_step': def({ category: 'pricing', description: 'Round computed fares to this step (0.01 = no rounding)', schema: z.number().min(0.01).max(100), seedDefault: 0.01, scopes: G }),
  'pricing.max_discount_percent': def({ category: 'pricing', description: 'Cap on the total discount any combination of rules/coupons may give on a fare', schema: percent, seedDefault: 90, scopes: G, sensitive: true, unit: '%' }),
  'pricing.min_fare': def({ category: 'pricing', description: 'Lowest fare allowed per seat after pricing rules', schema: money, seedDefault: 0, scopes: ALL }),
  'pricing.owners_can_manage_rules': def({ category: 'pricing', description: 'Owners may create and edit pricing rules for their own trips (platform rules still apply)', schema: z.boolean(), seedDefault: false, scopes: GLOBAL_OWNER, sensitive: true }),

  // ── 9. Tax ──
  'tax.rules': def({
    category: 'tax', description: 'Taxes applied to fares and fees',
    schema: z.array(z.object({ code: z.string().min(1).max(20), name: z.string().min(1), percent, appliesTo: z.enum(['FARE', 'FEE', 'FARE_AND_FEE']) })),
    seedDefault: [{ code: 'GST', name: 'GST', percent: 5, appliesTo: 'FARE' }], scopes: GLOBAL_OWNER, sensitive: true,
  }),

  // ── 10. Payment ──
  'payment.enabled_methods': def({ category: 'payment', description: 'Payment methods that can be recorded or offered', schema: z.array(paymentMethod).min(1), seedDefault: ['ONLINE', 'CASH', 'UPI', 'CARD', 'BANK_TRANSFER'], scopes: GLOBAL_OWNER, ownerEditable: true }),
  'payment.gateway_fee': def({ category: 'payment', description: 'Estimated gateway charge used for accounting (percent of amount + fixed)', schema: z.object({ percent, fixed: money }), seedDefault: { percent: 2, fixed: 0 }, scopes: G, sensitive: true }),

  'payment.recheck_after_minutes': def({ category: 'payment', description: 'A payment still waiting for its gateway confirmation is re-checked with the gateway after this many minutes', schema: z.number().int().min(1).max(1440), seedDefault: 10, scopes: G, sensitive: true, unit: 'minutes' }),
  'payment.recheck_window_hours': def({ category: 'payment', description: 'Pending payments are re-checked for this long after they were created (late confirmations); older ones are flagged for reconciliation', schema: z.number().int().min(1).max(720), seedDefault: 72, scopes: G, sensitive: true, unit: 'hours' }),
  'payment.refund_pending_alert_hours': def({ category: 'payment', description: 'A gateway refund still pending after this many hours is flagged as a reconciliation exception', schema: z.number().int().min(1).max(720), seedDefault: 48, scopes: G, sensitive: true, unit: 'hours' }),

  // ── 11. Settlement ──
  'settlement.frequency': def({ category: 'settlement', description: 'How often owner settlements are generated', schema: frequency, seedDefault: 'WEEKLY', scopes: GLOBAL_OWNER, sensitive: true }),
  'settlement.hold_days': def({ category: 'settlement', description: 'Days earnings are held before becoming eligible for settlement', schema: z.number().int().min(0).max(120), seedDefault: 2, scopes: GLOBAL_OWNER, sensitive: true, unit: 'days' }),
  'settlement.minimum_payout': def({ category: 'settlement', description: 'Minimum net amount for a settlement to be paid out', schema: money, seedDefault: 0, scopes: GLOBAL_OWNER, sensitive: true }),
  'settlement.approval_required': def({ category: 'settlement', description: 'Settlements need approval before payout', schema: z.boolean(), seedDefault: true, scopes: G, sensitive: true }),
  'settlement.payout_methods': def({ category: 'settlement', description: 'Ways a settlement can be paid out (recorded with the payout)', schema: z.array(z.string().min(2).max(30)).min(1), seedDefault: ['BANK_TRANSFER', 'NEFT', 'RTGS', 'IMPS', 'UPI'], scopes: G, sensitive: true }),
  'finance.direct_adjustments_enabled': def({ category: 'financial', description: 'Allow a single finance user to post an owner adjustment directly (otherwise adjustments need an independent approver)', schema: z.boolean(), seedDefault: false, scopes: G, sensitive: true }),
  'finance.expense_receipts_required': def({ category: 'financial', description: 'Expenses need an attached receipt before they can be submitted for approval', schema: z.boolean(), seedDefault: false, scopes: GLOBAL_OWNER, sensitive: true }),
  'finance.expense_receipt_threshold': def({ category: 'financial', description: 'When receipts are required: only for expenses of at least this amount (0 = every expense)', schema: money, seedDefault: 0, scopes: GLOBAL_OWNER, sensitive: true }),
  'finance.expense_receipt_max_files': def({ category: 'financial', description: 'Maximum receipt files attached to one expense', schema: z.number().int().min(1).max(20), seedDefault: 5, scopes: G }),

  // ── 12. Fleet ──
  'fleet.require_active_agreement_for_trips': def({ category: 'fleet', description: 'Trips can only be scheduled for owners with an active commercial agreement', schema: z.boolean(), seedDefault: true, scopes: G, sensitive: true }),
  'fleet.document_expiry_alert_days': def({ category: 'fleet', description: 'Alert this many days before a vehicle document expires', schema: z.number().int().min(1).max(365), seedDefault: 30, scopes: GLOBAL_OWNER, ownerEditable: true, unit: 'days' }),
  'fleet.maintenance_alert_days': def({ category: 'fleet', description: 'Alert this many days before maintenance is due', schema: z.number().int().min(1).max(120), seedDefault: 7, scopes: GLOBAL_OWNER, ownerEditable: true, unit: 'days' }),
  'fleet.min_turnaround_minutes': def({ category: 'fleet', description: 'Minimum gap between two trips of the same bus', schema: z.number().int().min(0).max(1440), seedDefault: 0, scopes: GLOBAL_OWNER, ownerEditable: true, unit: 'minutes' }),
  'fleet.schedule_max_horizon_days': def({ category: 'fleet', description: 'How many days ahead a recurring schedule may generate trips in one run', schema: z.number().int().min(1).max(366), seedDefault: 60, scopes: GLOBAL_OWNER, ownerEditable: true, unit: 'days' }),
  'fleet.schedule_max_trips_per_run': def({ category: 'fleet', description: 'Maximum number of trips one schedule run or duplication may create', schema: z.number().int().min(1).max(500), seedDefault: 100, scopes: GLOBAL_OWNER, ownerEditable: true }),
  'fleet.staff_rest_hours': def({ category: 'fleet', description: 'Minimum rest between two assignments of the same driver/conductor', schema: z.number().min(0).max(48), seedDefault: 0, scopes: GLOBAL_OWNER, ownerEditable: true, unit: 'hours' }),

  // ── 13. Staff permissions ──
  'staff.owner_assignable_roles': def({ category: 'staff_permissions', description: 'Roles an owner may assign to its own staff users', schema: z.array(z.string()), seedDefault: ['OPERATIONS_MANAGER', 'ACCOUNTANT', 'CONDUCTOR', 'BOOKING_AGENT'], scopes: G, sensitive: true }),

  // ── 14. Notification ──
  'notification.enabled_channels': def({ category: 'notification', description: 'Channels used for customer notifications', schema: z.array(channel).min(1), seedDefault: ['IN_APP', 'EMAIL', 'SMS'], scopes: GLOBAL_OWNER, ownerEditable: true }),
  'notification.boarding_reminder_hours': def({ category: 'notification', description: 'Send boarding reminders this many hours before departure (0 = off)', schema: z.number().min(0).max(72), seedDefault: 6, scopes: GLOBAL_OWNER, ownerEditable: true, unit: 'hours' }),

  // ── 15. Route ──
  'route.booking_enabled': def({ category: 'route', description: 'Whether bookings are open for this route', schema: z.boolean(), seedDefault: true, scopes: ['GLOBAL', 'ROUTE'] }),

  // ── 16. Customer ──
  'customer.passenger_age_min': def({ category: 'customer', description: 'Minimum passenger age', schema: z.number().int().min(0).max(120), seedDefault: 1, scopes: ALL, unit: 'years' }),
  'customer.passenger_age_max': def({ category: 'customer', description: 'Maximum passenger age', schema: z.number().int().min(1).max(130), seedDefault: 110, scopes: ALL, unit: 'years' }),

  // ── 17. Security ──
  'security.access_token_minutes': def({ category: 'security', description: 'Access token lifetime', schema: z.number().int().min(1).max(1440), seedDefault: 15, scopes: G, sensitive: true, unit: 'minutes' }),
  'security.refresh_token_days': def({ category: 'security', description: 'Refresh token lifetime', schema: z.number().int().min(1).max(365), seedDefault: 7, scopes: G, sensitive: true, unit: 'days' }),
  'security.otp_ttl_minutes': def({ category: 'security', description: 'One-time password validity', schema: z.number().int().min(1).max(60), seedDefault: 5, scopes: G, unit: 'minutes' }),
  'security.otp_max_attempts': def({ category: 'security', description: 'Wrong OTP attempts allowed', schema: z.number().int().min(1).max(20), seedDefault: 5, scopes: G }),
  'security.password_reset_ttl_minutes': def({ category: 'security', description: 'Password reset link validity', schema: z.number().int().min(5).max(1440), seedDefault: 30, scopes: G, unit: 'minutes' }),
  'security.allow_self_approval': def({ category: 'security', description: 'Allow the person who proposed a sensitive change (configuration, pricing rule, expense, settlement) to approve it themselves. Keep OFF: an independent approver is then required', schema: z.boolean(), seedDefault: false, scopes: G, sensitive: true }),

  // ── 18. Platform ──
  'platform.upload_max_mb': def({ category: 'platform', description: 'Largest accepted file upload (vehicle and owner documents). The server enforces a fixed ceiling above which it cannot be raised', schema: z.number().min(0.1).max(UPLOAD_HARD_CEILING_MB), seedDefault: 5, scopes: G, unit: 'MB' }),
  'platform.upload_allowed_types': def({ category: 'platform', description: 'File types accepted for document uploads (content is verified, not just the extension)', schema: z.array(z.enum(['application/pdf', 'image/jpeg', 'image/png'])).min(1), seedDefault: ['application/pdf', 'image/jpeg', 'image/png'], scopes: G }),
  'platform.timezone': def({ category: 'platform', description: 'IANA timezone used for business dates and reports', schema: z.string().min(3), seedDefault: 'Asia/Kolkata', scopes: GLOBAL_OWNER, sensitive: true }),
  'platform.locale': def({ category: 'platform', description: 'Default locale for formatting', schema: z.string().min(2), seedDefault: 'en-IN', scopes: GLOBAL_OWNER }),
  'platform.supported_languages': def({ category: 'platform', description: 'Languages offered in customer interfaces', schema: z.array(z.string().min(2)).min(1), seedDefault: ['en'], scopes: G }),
  'platform.search_departure_slots': def({
    category: 'platform', description: 'Departure-time filter buckets shown in search (hours 0-24, wrap-around allowed)',
    schema: z.array(z.object({ id: z.string().min(1), label: z.string().min(1), fromHour: z.number().min(0).max(24), toHour: z.number().min(0).max(24) })).min(1),
    seedDefault: [
      { id: 'MORNING', label: 'Morning', fromHour: 5, toHour: 12 },
      { id: 'AFTERNOON', label: 'Afternoon', fromHour: 12, toHour: 17 },
      { id: 'EVENING', label: 'Evening', fromHour: 17, toHour: 21 },
      { id: 'NIGHT', label: 'Night', fromHour: 21, toHour: 5 },
    ],
    scopes: G,
  }),
  'platform.audit_retention_days': def({ category: 'platform', description: 'Audit log retention (compliance policy; purge is a manual/archival process)', schema: z.number().int().min(30), seedDefault: 2555, scopes: G, unit: 'days' }),
} as const;

export type ConfigKey = keyof typeof CATALOG;
export type ConfigValue<K extends ConfigKey> = z.infer<(typeof CATALOG)[K]['schema']>;

export const isConfigKey = (k: string): k is ConfigKey => k in CATALOG;
