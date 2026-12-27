# IPBS Demo Payment Testing Guide

## Overview

This guide explains how to test the **mock payment feature** in the IPBS customer portal. The system is configured to support both real Razorpay payments and a mock payment gateway for testing and development purposes.

## Payment Gateway Configuration

### Available Payment Modes

1. **Mock Payment Gateway** (Development/Testing)
   - No real transactions
   - Simulates payment success/failure
   - Perfect for testing the booking flow
   - No external dependencies

2. **Razorpay Payment Gateway** (Production)
   - Real payment processing
   - Only enabled with valid credentials and `PAYMENTS_LIVE_ENABLED=true`

## Demo Customer Account Setup

### Creating a Customer Account

**On Deployed Instance (Render):**

1. Navigate to: `https://ipbs-customer-website.onrender.com/register`
2. Fill in the registration form:
   - **Name**: Manoj Azad (or your choice)
   - **Email**: manuazad6@gmail.com (or any unique email)
   - **Mobile**: 8109120338 (or any 10-digit number)
   - **Password**: SecurePass123 (must have letter + number, 8+ chars)
   - **Confirm Password**: SecurePass123

3. Click "Create account"

### Local Development (if using local setup)

Pre-seeded demo accounts available:

| Role | Email | Password |
|------|-------|----------|
| Customer | customer@ipbs.local | Customer@12345 |

## Complete Booking & Payment Flow

### Step 1: Search for Buses

1. Go to: `https://ipbs-customer-website.onrender.com`
2. Enter:
   - **From**: Indore
   - **To**: Pune
   - **Date**: 2026-12-28 (or any available date)
3. Click "Search buses"

### Step 2: Select Seats

1. Click "View Seats" on the available bus
2. Click on any available seat (shown in green)
   - Seats are "held" for 10 minutes once you proceed
   - You can select up to 6 seats

3. Click "Continue" to proceed to passenger details

### Step 3: Enter Passenger Details

1. Fill in passenger information:
   - Name
   - Age
   - Gender

2. Enter your contact information (auto-filled from registration)
3. Select refund preferences and consent options
4. Click "Continue" to proceed to payment

### Step 4: Mock Payment Demonstration

#### Getting to Payment Page

After entering passenger details, you'll see the payment confirmation page showing:
- **Journey details** (route, seats, timings)
- **Passenger summary** (names, ages, fares)
- **Payment summary** (total amount with taxes & fees)

#### Simulating Payment

Since the system is in **mock payment mode** (for testing):

1. Click the **"Pay ₹XX.XX"** button
2. A mock payment dialog appears showing:
   - Order ID (e.g., `order_mock_a1b2c3d4`)
   - Amount in rupees
   - Two buttons:
     - ✅ **"Pay successfully"** – Simulates successful payment
     - ❌ **"Simulate failure"** – Simulates payment decline

3. Click **"Pay successfully"** to complete the booking
   - System confirms the payment
   - Booking is marked as CONFIRMED
   - You receive a confirmation page with ticket details and PNR

#### Testing Failure Scenario

To test refund/cancellation flows:

1. After selecting seats and entering details, click **"Pay ₹XX.XX"**
2. Click **"Simulate failure"** in the mock payment dialog
3. Payment fails and you're returned to the payment page
4. You can retry before the seat hold expires (10 minutes)

## Mock Payment Implementation Details

### Backend Endpoints

#### Create Payment Order
```
POST /api/v1/payments/orders
Authorization: Bearer {access_token}
Body: { "bookingId": "booking-uuid" }

Response: {
  "orderId": "order_mock_abc123",
  "amount": 10000,  // in paise (100 rupees)
  "currency": "INR",
  "mode": "mock",
  "keyId": null
}
```

#### Complete Mock Payment
```
POST /api/v1/payments/mock/complete
Authorization: Bearer {access_token}
Body: { 
  "orderId": "order_mock_abc123", 
  "outcome": "success" | "failure"
}

Response: {
  "status": "CONFIRMED" | "FAILED",
  "bookingId": "booking-uuid",
  "pnr": "IPBS-XXXXX"
}
```

#### Payment Configuration
```
GET /api/v1/payments/config
No authentication required

Response: {
  "mode": "mock" | "razorpay",
  "keyId": null | "rzp_test_..." | "rzp_live_..."
}
```

### Mock Payment Gateway Features

**File**: `apps/api/src/integrations/adapters/mock-payment.gateway.ts`

- Generates mock order IDs: `order_mock_{random}`
- Creates mock payment IDs: `pay_mock_{random}`
- Implements HMAC-SHA256 signature verification
- Webhook event simulation support
- Cryptographically signed using server secrets (cannot be forged by clients)

**Security Details**:
- Order signatures derived from: `HMAC-SHA256(orderId|paymentId, serverSecret)`
- Webhook signatures use dedicated server secret
- Timing-safe comparison to prevent timing attacks
- Signatures impossible to forge without server's JWT secrets

## Testing Checklist

### ✅ Successful Booking Flow
- [ ] Register new customer account
- [ ] Search available buses (Indore → Pune)
- [ ] Select 1-6 seats
- [ ] Enter passenger information
- [ ] Review booking summary
- [ ] Click "Pay"
- [ ] See mock payment dialog
- [ ] Click "Pay successfully"
- [ ] Receive booking confirmation
- [ ] Get PNR and ticket details
- [ ] Email confirmation (simulated in dev)

### ✅ Payment Decline Scenario
- [ ] Reach payment page
- [ ] Click "Pay"
- [ ] Click "Simulate failure"
- [ ] See error message
- [ ] Confirm you can retry (seats still held)

### ✅ Seat Hold Expiration
- [ ] Select seats and proceed
- [ ] Wait 10+ minutes without completing payment
- [ ] Try to pay
- [ ] See "Seat hold expired" message
- [ ] Confirm option to restart booking

### ✅ Multiple Passengers
- [ ] Book with 3-6 passengers
- [ ] Verify fare calculation
- [ ] Confirm payment for total amount
- [ ] Check all passengers on ticket

## Admin Dashboard Payment Monitoring

**URL**: `https://ipbs-admin-dashboard.onrender.com/admin/payments`

After successful bookings, you can view:
- Payment records
- Order IDs and status
- Amount and currency
- Payment gateway responses
- Webhook events (for mock)
- Refund requests

**Admin login** (if admin account exists):
- Email: `admin@ipbs.local` (seeded in development)
- Password: `Admin@12345` (seeded in development)

## Troubleshooting

### "Incorrect email or password"
- Ensure the account was created successfully (check for "account exists" message)
- Try registering with a different email address
- Verify there are no leading/trailing spaces in email

### "Sign in to continue" button disabled on seat selection
- You must complete registration first
- Try logging out and logging back in
- Clear browser cache/cookies

### Mock payment dialog not appearing
- Ensure the payment gateway is configured for mock mode
- Check browser console for errors
- Verify the payment order was created successfully

### "Seats are held for 10 minutes" warning
- Payment must be completed within 10 minutes of seat selection
- If expired, you'll need to restart the booking process

## Production Deployment Considerations

When deploying to production:

1. **Switch to Razorpay Gateway**
   - Set `PAYMENTS_LIVE_ENABLED=true` only for production
   - Use live Razorpay keys (`rzp_live_...`)
   - Ensure PCI compliance for sensitive data

2. **Environment Variables Required**
   ```
   RAZORPAY_KEY_ID=rzp_live_... (never test keys)
   RAZORPAY_KEY_SECRET=... (keep in secrets manager)
   PAYMENTS_LIVE_ENABLED=true
   ```

3. **Webhook Configuration**
   - Register webhook URL with Razorpay: `/api/v1/payments/webhook/razorpay`
   - Verify webhook signatures in `PaymentWebhooksService`
   - Handle retries for failed webhook processing

4. **Payment Encryption**
   - Ensure `DATA_ENCRYPTION_KEY` is set
   - Rotate keys regularly
   - Use secure credential storage

## Useful Links

- **Customer Website**: https://ipbs-customer-website.onrender.com
- **Admin Dashboard**: https://ipbs-admin-dashboard.onrender.com/admin
- **API Docs**: https://ipbs-api.onrender.com/api/docs (if available)
- **Payment Guide**: See `docs/PAYMENTS_AND_SETTLEMENTS.md`

## Development Setup (Local)

If running locally:

```bash
# Install dependencies
npm install

# Start development servers
npm run dev:all

# Access apps:
# - Customer: http://localhost:5173
# - Admin: http://localhost:5174/admin
# - API: http://localhost:3000/api/v1

# Seed demo data (runs automatically in dev)
npm run db:seed
```

## Security Notes

🔒 **For Testing Only**
- Never use real credit card information
- Mock payment mode is completely safe (no actual charges)
- Demo accounts in this guide are for testing purposes
- Never commit real payment credentials to version control

🔐 **Production Safety**
- Real Razorpay keys are required for production
- PCI compliance must be verified
- Payment data is encrypted using `DATA_ENCRYPTION_KEY`
- Webhook signatures are cryptographically verified
- Never enable `PAYMENTS_LIVE_ENABLED` without full security audit

---

**Last Updated**: Dec 2026
**Version**: 1.0
**Status**: Demo/Testing Guide
