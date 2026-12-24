import { NotificationChannel } from '@prisma/client';

export interface DefaultTemplate {
  code: string;
  channel: NotificationChannel;
  locale: string;
  subject: string | null;
  body: string;
}

/** Placeholders each template code can use (also shown to admins when editing). */
export const TEMPLATE_VARIABLES: Record<string, string[]> = {
  booking_confirmed: ['brand', 'pnr', 'customerName', 'route', 'departure', 'boardingPoint', 'seats', 'totalAmount', 'currency', 'supportEmail'],
  booking_cancelled: ['brand', 'pnr', 'customerName', 'route', 'departure', 'refundPercent', 'reason', 'supportEmail'],
  refund_processed: ['brand', 'pnr', 'customerName', 'refundAmount', 'currency', 'refundId', 'supportEmail'],
  boarding_reminder: ['brand', 'pnr', 'customerName', 'route', 'departure', 'boardingPoint', 'hours', 'supportEmail'],
  otp: ['brand', 'code', 'minutes'],
  password_reset: ['brand', 'link', 'minutes'],
  contact_enquiry: ['brand', 'name', 'email', 'message'],
};

const t = (code: string, channel: NotificationChannel, subject: string | null, body: string): DefaultTemplate => ({
  code,
  channel,
  locale: 'en',
  subject,
  body,
});

export const DEFAULT_TEMPLATES: DefaultTemplate[] = [
  t('booking_confirmed', 'IN_APP', 'Booking confirmed', 'Your booking {{pnr}} is confirmed. Have a pleasant journey!'),
  t('booking_confirmed', 'EMAIL', '{{brand}} booking confirmed – {{pnr}}', 'Hi {{customerName}},\n\nBooking {{pnr}} is confirmed.\nRoute: {{route}}\nDeparture: {{departure}}\nBoarding: {{boardingPoint}}\nSeats: {{seats}}\nTotal paid: {{currency}} {{totalAmount}}\n\nHave a pleasant journey!\n{{brand}}'),
  t('booking_confirmed', 'SMS', null, '{{brand}}: Booking {{pnr}} confirmed. {{route}} on {{departure}}. Seats {{seats}}.'),

  t('booking_cancelled', 'IN_APP', 'Booking cancelled', 'Your booking {{pnr}} has been cancelled.'),
  t('booking_cancelled', 'EMAIL', '{{brand}} booking cancelled – {{pnr}}', 'Hi {{customerName}},\n\nBooking {{pnr}} ({{route}}, {{departure}}) has been cancelled.\nRefund: {{refundPercent}}% of the eligible amount.\nReason: {{reason}}\n\nQuestions? Write to {{supportEmail}}.\n{{brand}}'),
  t('booking_cancelled', 'SMS', null, '{{brand}}: Booking {{pnr}} cancelled. Refund {{refundPercent}}%.'),

  t('refund_processed', 'IN_APP', 'Refund processed', 'A refund of {{currency}} {{refundAmount}} for booking {{pnr}} has been processed.'),
  t('refund_processed', 'EMAIL', '{{brand}} refund processed – {{pnr}}', 'Hi {{customerName}},\n\nWe have processed a refund of {{currency}} {{refundAmount}} for booking {{pnr}} (reference {{refundId}}).\n\n{{brand}}'),
  t('refund_processed', 'SMS', null, '{{brand}}: Refund of {{currency}} {{refundAmount}} processed for {{pnr}}.'),

  t('boarding_reminder', 'IN_APP', 'Boarding reminder', 'Your bus {{route}} departs {{departure}}. Board at {{boardingPoint}}. PNR {{pnr}}.'),
  t('boarding_reminder', 'EMAIL', '{{brand}} boarding reminder – {{pnr}}', 'Hi {{customerName}},\n\nYour journey {{route}} departs on {{departure}}.\nBoarding point: {{boardingPoint}}\nPNR: {{pnr}}\n\nPlease arrive 15 minutes early.\n{{brand}}'),
  t('boarding_reminder', 'SMS', null, '{{brand}}: {{route}} departs {{departure}}. Board at {{boardingPoint}}. PNR {{pnr}}.'),

  t('otp', 'IN_APP', 'Your verification code', 'Your {{brand}} OTP is {{code}}. Valid for {{minutes}} minutes.'),
  t('otp', 'EMAIL', '{{brand}} verification code', 'Your {{brand}} OTP is {{code}}. Valid for {{minutes}} minutes. Do not share it with anyone.'),
  t('otp', 'SMS', null, 'Your {{brand}} OTP is {{code}}. Valid for {{minutes}} minutes.'),

  t('password_reset', 'IN_APP', 'Password reset requested', 'A password reset was requested for your {{brand}} account.'),
  t('password_reset', 'EMAIL', 'Reset your {{brand}} password', 'Use this link within {{minutes}} minutes to reset your password: {{link}}\n\nIf you did not ask for this, ignore this message.'),
  t('password_reset', 'SMS', null, '{{brand}}: reset your password within {{minutes}} min: {{link}}'),

  t('contact_enquiry', 'IN_APP', 'Contact enquiry from {{name}}', '{{message}}'),
  t('contact_enquiry', 'EMAIL', 'Enquiry from {{name}} <{{email}}>', '{{message}}'),
  t('contact_enquiry', 'SMS', null, '{{brand}} enquiry from {{name}}: {{message}}'),
];
