# Creating an Admin User in IPBS

This guide explains how to create an admin user account in the IPBS (Indore Pune Bus Service) platform.

## Prerequisites

- Node.js 22.x installed
- Database connection configured (via `.env` file)
- Project dependencies installed (`npm install`)
- Database migrations applied

## Step 1: Set Up Your Database

### Option A: Local PostgreSQL (Recommended for Development)

If you have PostgreSQL running locally:

1. Create a `.env` file from the example:
   ```bash
   cp .env.example .env
   ```

2. Update the `.env` file with your database credentials:
   ```env
   POSTGRES_USER=ipbs
   POSTGRES_PASSWORD=your_password
   POSTGRES_DB=ipbs
   DATABASE_URL=postgresql://ipbs:your_password@localhost:5432/ipbs?schema=public
   ```

3. Create the database and run migrations:
   ```bash
   npm run db:migrate
   ```

### Option B: Embedded PostgreSQL (Requires Docker)

For quick local development without installing PostgreSQL:

```bash
# Start embedded PostgreSQL
npm run db:local

# In another terminal, run migrations
npm run db:migrate
```

This creates a temporary PostgreSQL container.

## Step 2: Create the Admin User

Once your database is set up and migrations are complete, create an admin account:

### Method 1: Using the Root NPM Script (Recommended)

From the project root directory, run:

```bash
npm run create-admin -- --name "John Doe" --email "admin@example.com" --phone "9876543210" --password "SecurePassword123!"
```

### Method 2: Using the Prisma Package Script

```bash
npm run create-admin -w @ipbs/prisma -- --name "John Doe" --email "admin@example.com" --phone "9876543210" --password "SecurePassword123!"
```

## Command Line Options

| Option | Required | Description | Example |
|--------|----------|-------------|---------|
| `--name` | ✓ Yes | Full name of the admin user | `"John Doe"` |
| `--email` | ✓ Yes | Unique email address | `"admin@example.com"` |
| `--phone` | ✗ No | Phone number (must be unique if provided) | `"9876543210"` |
| `--password` | ✓ Yes | Password (minimum 8 characters, should be strong) | `"SecurePassword123!"` |

## Examples

### Create an admin with all details:
```bash
npm run create-admin -- \
  --name "IPBS Administrator" \
  --email "admin@ipbs.local" \
  --phone "9876543210" \
  --password "MySecurePass@2024"
```

### Create an admin without phone number:
```bash
npm run create-admin -- \
  --name "John Admin" \
  --email "john.admin@example.com" \
  --password "SecurePassword@123"
```

### Create multiple admins:
```bash
npm run create-admin -- --name "Admin One" --email "admin1@ipbs.local" --password "Pass@12345"
npm run create-admin -- --name "Admin Two" --email "admin2@ipbs.local" --password "Pass@67890"
```

## Output

When successful, the script will display:

```
✅ Admin user created successfully!

User Details:
  ID:    550e8400-e29b-41d4-a716-446655440000
  Name:  John Doe
  Email: admin@example.com
  Phone: 9876543210
  Role:  SUPER_ADMIN
  Active: true
```

## Validation Rules

The script enforces the following validation rules:

- **Name**: Required, will be trimmed of leading/trailing whitespace
- **Email**: Required, must be valid email format, must be unique in the database
- **Phone**: Optional, but if provided, must be unique in the database
- **Password**: 
  - Required
  - Minimum 8 characters
  - Recommend using a strong password with uppercase, lowercase, numbers, and special characters
  
## Error Handling

If an error occurs, the script will display an error message:

### Common Error Scenarios

| Error | Cause | Solution |
|-------|-------|----------|
| `DATABASE_URL environment variable is not configured` | `.env` file not set up | Follow Step 1 to configure your database |
| `Error: --name is required` | Name not provided | Add `--name "Name"` |
| `Error: --email is required and must be valid` | Email missing or invalid | Add valid `--email` |
| `Error: --password is required` | Password not provided | Add `--password "password"` |
| `Error: Password must be at least 8 characters` | Password too short | Use longer password |
| `Error: An account with email already exists` | Email already in use | Use different email |
| `Error: An account with phone already exists` | Phone already in use | Use different phone or remove `--phone` |

## Logging In

After creating the admin user, you can log in to the admin panel using:

- **Email**: The email you provided
- **Password**: The password you provided
- **URL**: Navigate to the admin panel (default: `http://localhost:5174` for local development)

Admin users have:
- Full platform access
- Super Admin role
- Ability to manage all users, bookings, and system settings
- Access to the admin dashboard

## Demo Users

The database seed also creates demo users (when running `npm run db:seed`):

| Email | Password | Role |
|-------|----------|------|
| `admin@ipbs.local` | `Admin@12345` | SUPER_ADMIN |
| `approver@ipbs.local` | `Admin@12345` | SUPER_ADMIN |
| `customer@ipbs.local` | `Customer@12345` | CUSTOMER |

**Note**: These demo credentials are only for development. Change them in production.

## Database Management

### Reset the Database (Clears all data)

If you need to start fresh:

```bash
npm run db:reset
```

This will:
1. Delete all data
2. Run all migrations
3. Seed demo data (including demo admin users)

After reset, use `npm run create-admin` to add your own admin user.

### View Database with Prisma Studio

Inspect the database directly:

```bash
npm run -w @ipbs/prisma studio
```

This opens a visual database browser at `http://localhost:5555`.

## Security Considerations

1. **Strong Passwords**: Always use strong, unique passwords for admin accounts
   - Minimum 8 characters
   - Mix of uppercase, lowercase, numbers, and special characters
   - Example: `MyAdm!nP@ss2024`

2. **Different Users**: Create separate admin accounts for different admins
   - Don't share credentials
   - Each admin should have their own account for audit trail

3. **Email Protection**: Use company email addresses for admin accounts
   - Avoid personal email addresses
   - Ensure access is controlled and secure

4. **Phone Verification**: If using phone numbers, ensure they're kept confidential
   - Only add if necessary for recovery
   - Verify before adding

5. **Environment Variables**: Never commit credentials to version control
   - `.env` file should be in `.gitignore`
   - Use `.env.example` as template

6. **Production Deployment**: Follow security hardening guide
   - See [docs/DEPLOYMENT_GUIDE.md](./docs/DEPLOYMENT_GUIDE.md) for details
   - Use environment secrets management (AWS Secrets Manager, etc.)

## Troubleshooting

### Script not found error
```
Error: command sh -c tsx prisma/create-admin.ts not found
```

Make sure you're running the command from the project root:
```bash
cd /path/to/IPBS
npm run create-admin -- ...
```

### Database connection error
```
Error: Error creating admin user: Error: connect ECONNREFUSED 127.0.0.1:5432
```

Ensure:
1. PostgreSQL is running
2. `.env` has correct `DATABASE_URL`
3. Database credentials are correct

Test connection:
```bash
# Check if PostgreSQL is accessible
psql "$DATABASE_URL"
```

### Password validation error
Ensure your password:
- Is at least 8 characters long
- Contains no unescaped special characters (or is properly quoted)
- Is passed as a single string

For shell safety, always quote the password:
```bash
npm run create-admin -- --password "My P@ss123!"
```

### Migrations not applied
If you get a database schema error:

```bash
# Run pending migrations
npm run db:migrate

# View migration status
npm run -w @ipbs/prisma -- prisma migrate status
```

### Role not found error
If you see "SUPER_ADMIN role not found":

1. Ensure migrations are applied: `npm run db:migrate`
2. The script automatically creates the role, so this shouldn't happen
3. Check database connection and try again

## Support

For more information about the IPBS project, see:
- [README.md](./README.md) - Project overview
- [DEVELOPMENT_PROGRESS.md](./DEVELOPMENT_PROGRESS.md) - Development status
- [.env.example](./.env.example) - Environment configuration example
- [docs/](./docs/) - Additional documentation

## Workflow Summary

**Quick Start for Development:**

```bash
# 1. Setup database (one time)
cp .env.example .env
# Edit .env with your database credentials
npm run db:migrate

# 2. Create admin user
npm run create-admin -- \
  --name "Your Name" \
  --email "you@example.com" \
  --password "SecurePass@2024"

# 3. Start development server
npm run dev:api    # API server
npm run dev:admin  # Admin panel (in another terminal)
```

**For Production:**

```bash
# 1. Set environment variables securely (use secrets management)
# 2. Run migrations
npm run db:deploy

# 3. Create admin user(s)
npm run create-admin -- --name "Admin" --email "admin@company.com" --password "StrongPassword123!"

# 4. Build and deploy
npm run build
```

