# IPBS Render Deployment Fix Guide

## Problem Identified

**Error**: "Something went wrong. Please try again later" (500 error on payment page)

**Root Cause**: The API and customer-web are not running as separate services on the Render deployment. The customer website (React app) is intercepting all requests including API calls and returning HTML instead of JSON responses.

### Evidence
- `GET /api/v1/payments/config` returns React app HTML (status 200)
- `GET /api/v1/health/ready` returns React app HTML
- Expected: JSON responses from the NestJS API
- Actually got: HTML from the React app (Vite/SPA)

## Solution: Proper Multi-Service Deployment

The `render.yaml` has been updated to deploy three separate services:

### 1. **IPBS API** (Backend)
- **Service Name**: `ipbs-api`
- **Port**: 3000
- **Runtime**: Node.js
- **Build**: `npm ci && npm run db:generate && npm run build`
- **Start**: `npm start -w @ipbs/api`
- **Health Check**: `/api/v1/health/ready`
- **URL**: `https://ipbs-api.onrender.com`

**Environment Variables**:
```yaml
NODE_ENV: production
DATABASE_URL: (from database connection)
JWT_ACCESS_SECRET: (auto-generated)
JWT_REFRESH_SECRET: (auto-generated)
DATA_ENCRYPTION_KEY: (auto-generated)
CORS_ORIGINS: https://ipbs-customer-website.onrender.com,https://ipbs-admin-dashboard.onrender.com
WEB_BASE_URL: https://ipbs-customer-website.onrender.com
API_PORT: 3000
```

### 2. **Customer Website** (Frontend)
- **Service Name**: `ipbs-customer-website`
- **Port**: 3000
- **Runtime**: Node.js (with `serve`)
- **Build**: `npm ci && npm run build -w @ipbs/customer-web`
- **Start**: `npx serve -s apps/customer-web/dist -l 3000`
- **URL**: `https://ipbs-customer-website.onrender.com`

**Features**:
- React 19 + Vite SPA
- Bus search, seat selection, booking
- Customer authentication
- Payment integration

### 3. **Admin Dashboard** (Frontend)
- **Service Name**: `ipbs-admin-dashboard`
- **Port**: 3000
- **Runtime**: Node.js (with `serve`)
- **Build**: `npm ci && npm run build -w @ipbs/admin-web`
- **Start**: `npx serve -s apps/admin-web/dist -l 3000`
- **URL**: `https://ipbs-admin-dashboard.onrender.com`

**Features**:
- Admin panel for owners and platform staff
- Payment and refund management
- Pricing configuration
- Financial reports
- Bus and trip management

### 4. **PostgreSQL Database**
- **Name**: `ipbs-db`
- **Plan**: Free tier
- **Auto-provisioned** with connection string to all services

## Deployment Steps

### On Render.com Dashboard:

1. **Create Three Web Services**:
   - Push code to your GitHub repository
   - Connect the IPBS repository to Render
   - Create three separate web services using the updated `render.yaml`

2. **Service Configuration** (Auto-imported from render.yaml):
   - Each service has its own build and start commands
   - Environment variables are auto-configured
   - Database connections are managed automatically

3. **Domain Routing**:
   - API: Use the auto-assigned Render domain for `ipbs-api`
   - Customer: Use the auto-assigned Render domain for `ipbs-customer-website`
   - Admin: Use the auto-assigned Render domain for `ipbs-admin-dashboard`

   Or configure custom domains:
   ```
   https://api.yourdomain.com → ipbs-api
   https://www.yourdomain.com → ipbs-customer-website  
   https://admin.yourdomain.com → ipbs-admin-dashboard
   ```

## API Endpoints After Fix

Once deployed, the following endpoints will be available:

### Payment Endpoints
```
GET  /api/v1/payments/config
     → Returns payment mode (mock/razorpay) and configuration

POST /api/v1/payments/orders
     Authorization: Bearer {token}
     Body: { "bookingId": "uuid" }
     → Creates payment order

POST /api/v1/payments/verify
     Authorization: Bearer {token}
     Body: { "razorpayOrderId", "razorpayPaymentId", "razorpaySignature" }
     → Verifies payment signature

POST /api/v1/payments/mock/complete
     Authorization: Bearer {token}
     Body: { "orderId": "order_...", "outcome": "success" | "failure" }
     → Completes mock payment (for testing)
```

### Authentication Endpoints
```
POST /api/v1/auth/register
POST /api/v1/auth/login
POST /api/v1/auth/refresh
POST /api/v1/auth/logout
```

### Booking Endpoints
```
GET  /api/v1/trips?from={}&to={}&date={}
GET  /api/v1/trips/{tripId}
GET  /api/v1/trips/{tripId}/seats
POST /api/v1/bookings
GET  /api/v1/bookings/{bookingId}
POST /api/v1/bookings/{bookingId}/confirm
```

## Testing the Fix

After deployment:

### 1. Test API Health
```bash
curl https://ipbs-api.onrender.com/api/v1/health/ready
# Should return JSON, not HTML
```

### 2. Test Payment Config
```bash
curl https://ipbs-api.onrender.com/api/v1/payments/config
# Should return: { "mode": "mock", "keyId": null }
```

### 3. Test Customer Website
- Navigate to `https://ipbs-customer-website.onrender.com`
- Search for buses
- Select seats
- Enter passenger details
- **Payment page should load** without 500 error
- Mock payment dialog should appear
- Complete payment with success/failure

### 4. Test Admin Dashboard
- Navigate to `https://ipbs-admin-dashboard.onrender.com/admin`
- Login (if seed data exists)
- View payment records
- Verify booking confirmations

## Troubleshooting

### "Still getting 500 errors after deployment"
1. Check Render service logs for each service
2. Verify environment variables are set correctly
3. Ensure database migrations ran successfully:
   - Check API service logs for `Prisma migration completed`
4. Restart all services

### "API returns HTML instead of JSON"
1. Verify API service is running (not customer-web service responding)
2. Check `healthCheckPath: /api/v1/health/ready` is passing
3. Ensure CORS_ORIGINS includes the customer website domain

### "Customer website can't reach API"
1. Verify API_BASE_URL is correctly configured in customer-web
2. Check CORS_ORIGINS on API service includes customer domain
3. Verify API service is accessible from internet

### "Payment page shows 500 error"
1. Check API logs for specific error
2. Verify booking record exists in database
3. Ensure JWT tokens are properly signed
4. Check payment gateway configuration

## Security Considerations

✅ **Properly Configured**:
- API runs on separate service (port 3000)
- Customer website runs on separate service (port 3000)
- Database connections are secure (from managed service)
- Environment variables stored securely in Render
- CORS properly configured to allow cross-origin requests

🔐 **Future Improvements**:
- Use custom domains for all services
- Enable HTTPS (Render provides free SSL)
- Rotate JWT secrets regularly
- Monitor API logs for suspicious activity
- Set up rate limiting per IP

## Deployment Checklist

- [ ] Update `render.yaml` with three services (done ✅)
- [ ] Push changes to GitHub
- [ ] Delete existing services on Render
- [ ] Re-connect repository to Render
- [ ] Create services from updated `render.yaml`
- [ ] Wait for all three services to deploy successfully
- [ ] Test API endpoints with curl
- [ ] Test customer website booking flow
- [ ] Verify payment functionality
- [ ] Test admin dashboard access
- [ ] Monitor logs for errors

## Support & Documentation

- **Render Docs**: https://render.com/docs/
- **Prisma Docs**: https://www.prisma.io/docs/
- **NestJS Docs**: https://docs.nestjs.com/
- **React Docs**: https://react.dev/
- **Vite Docs**: https://vitejs.dev/

---

**Updated**: Dec 27, 2026
**Status**: Ready for Render Deployment
**Version**: 2.0

For questions or issues, check the deployment logs on Render dashboard under each service.
