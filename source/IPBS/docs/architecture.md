# IPBS Architecture Notes

## Seat inventory and booking concurrency (design)

- `TripSeat` is the single source of truth for a seat on a trip: `AVAILABLE | LOCKED | BOOKED | BLOCKED`.
- **Locking** (Phase 4): inside a transaction, `UPDATE "TripSeat" SET status='LOCKED', lockExpiresAt=…, bookingId=… WHERE id IN (…) AND (status='AVAILABLE' OR (status='LOCKED' AND lockExpiresAt < now()))`. The affected row count must equal the number of requested seats, otherwise the transaction rolls back (409). Row-level locks from the conditional `UPDATE` make concurrent requests for the same seat serialise; exactly one wins.
- A `LOCKED` row past `lockExpiresAt` is treated as available everywhere and is swept by a scheduled job (`@nestjs/schedule`).
- **Pricing** is always recomputed server-side from `TripSeat.price`, tax and fee settings – never from client input.
- **Payments**: backend creates the Razorpay order, verifies the HMAC signature, and confirms the booking idempotently (`Payment.providerPaymentId` is unique; confirmation is a conditional state transition `PENDING → CONFIRMED`).
- `Booking.idempotencyKey` (unique per user) makes "create booking" retries safe.

## Data model highlights

- UUID primary keys, `createdAt/updatedAt` on every model, FK relations, indexes on hot lookups (trip search, seat status, booking status/expiry).
- `SeatLayout` + `BusSeat` describe configurable layouts (decks, grid position, single/double berths); the UI renders from the API, never from hard-coded arrays. Trips snapshot per-seat prices into `TripSeat.price`.
- `Role` is a table (CUSTOMER, ADMIN) used for RBAC.
- Trips store `journeyDate` (date) and full `departureTime/arrivalTime` timestamps. Seed times are IST.
- Boarding/dropping point `offsetMinutes`: minutes after departure (boarding) / before arrival (dropping).

## Auth (design)

Short-lived access JWT + rotating refresh token (hashed in `RefreshToken`). `OtpCode` table and `OTP_PROVIDER` setting keep OTP login ready for an SMS provider.

## Integrations

Razorpay (real or `PAYMENT_MODE=mock`), Google Maps (optional key), FCM (future; `Notification` table + `User.fcmToken` already in place).
