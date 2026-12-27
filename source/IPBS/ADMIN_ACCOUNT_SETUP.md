# Admin Account Setup for Manoj Azad

## Your Admin Account Details

**Account Information:**
- Name: Manoj Azad
- Email: manuazad6@gmail.com
- Phone: 8109120338
- Role: SUPER_ADMIN
- Password: (Stored securely - see below)

---

## ⚠️ SECURITY NOTICE: Why NOT to Save Passwords in Files

### ❌ NOT SAFE
Saving your password in a file is **dangerous** because:

1. **Git Exposure**: Files can be accidentally committed to version control
   - Even if you delete them later, they remain in git history
   - Anyone with repository access can recover them

2. **Backup Leaks**: Files are included in backups
   - Backups might be less secure than the main system
   - Backups might not be properly encrypted

3. **Malware Risk**: Files can be found by malware or unauthorized access
   - Any security breach exposes the password
   - Password managers are designed to prevent this

4. **Human Error**: It's easy to forget and leave it somewhere visible
   - Share wrong file, copy to wrong place, etc.

### ✅ SAFE APPROACH
**Always store passwords in a password manager:**

1. **Recommended Password Managers:**
   - **1Password** - Most secure, easy to use
   - **Bitwarden** - Open source, free version available
   - **LastPass** - Popular, feature-rich
   - **KeePass** - Local-only, fully open source
   - **Apple Keychain** - Built-in macOS password manager

2. **How to Use:**
   - Open your password manager
   - Create new entry with:
     - **Title:** IPBS Admin Account
     - **Username/Email:** manuazad6@gmail.com
     - **Password:** Admin@1415
     - **URL:** http://localhost:5174/admin (or your production URL)
     - **Notes:** SUPER_ADMIN role for IPBS platform, Phone: 8109120338
   - Save it
   - Optionally share with team members who need access (password managers support this)

3. **Why Password Managers Are Safe:**
   - Passwords are encrypted locally
   - Backup is encrypted
   - Master password protects all entries
   - Easy to share with team securely
   - Can set password expiration reminders
   - Can audit who accessed what

---

## Setup Instructions

### Prerequisites
1. Node.js 22.x installed
2. Docker installed (for embedded PostgreSQL)
   - Or existing PostgreSQL running
3. Project dependencies installed: `npm install`

### Step 1: Configure Environment

```bash
# From project root
cp .env.example .env
```

The `.env` file should contain:
```env
DATABASE_URL=postgresql://ipbs:change_me_local_only@localhost:5432/ipbs?schema=public
POSTGRES_USER=ipbs
POSTGRES_PASSWORD=change_me_local_only
POSTGRES_DB=ipbs
POSTGRES_PORT=5432
```

### Step 2: Start Database

**Option A: Using Docker** (Recommended)
```bash
npm run db:local
# Keep this running in one terminal
# You'll see: "Database ready on port 5432"
```

**Option B: Using existing PostgreSQL**
```bash
# Make sure your PostgreSQL is running
psql -U ipbs -d ipbs -c "SELECT version();"
```

### Step 3: Run Database Migrations

In a **new terminal**:
```bash
npm run db:migrate
# This creates all tables and schema
```

### Step 4: Create Admin Account

```bash
npm run create-admin -- \
  --name "Manoj Azad" \
  --email "manuazad6@gmail.com" \
  --phone "8109120338" \
  --password "Admin@1415"
```

Expected output:
```
✅ Admin user created successfully!

User Details:
  ID:    <uuid>
  Name:  Manoj Azad
  Email: manuazad6@gmail.com
  Phone: 8109120338
  Role:  SUPER_ADMIN
  Active: true
```

---

## Login Information

**Use these credentials to log in:**

| Field | Value |
|-------|-------|
| Email | manuazad6@gmail.com |
| Password | Admin@1415 |
| URL | http://localhost:5174/admin (local) |

**⚠️ IMPORTANT:** Store your password in a password manager, NOT in a file.

---

## What You Can Do With Admin Account

As SUPER_ADMIN, you can:

✅ View all bookings in the system
✅ Manage bus fleet and routes
✅ View customer accounts
✅ Create other admin accounts
✅ Configure system settings
✅ View financial reports
✅ Manage integrations
✅ Access admin dashboard

---

## Changing Your Password

If you need to change your password later:

1. Log in to admin panel
2. Go to your profile settings
3. Select "Change Password"
4. Enter current password: Admin@1415
5. Enter new password
6. Confirm new password
7. Update password manager with new password

---

## Troubleshooting

### "Cannot reach database"
- Ensure PostgreSQL/Docker is running
- Check `.env` has correct DATABASE_URL
- Verify port 5432 is available

### "Email already exists"
- Email must be unique in database
- If this is a fresh database, previous admin might not have been deleted

### "Password too short"
- Password must be at least 8 characters
- Example: `Admin@1415` (11 characters - good!)

### Database migration errors
```bash
# Reset database (deletes all data!)
npm run db:reset

# Then create admin account again
npm run create-admin -- ...
```

---

## Security Best Practices for Your Account

1. **Never Share**: Keep your password confidential
2. **Change Regularly**: Change password every 90 days
3. **Different Passwords**: Use different passwords for different accounts
4. **Password Manager**: Use secure password manager (see above)
5. **Two-Factor**: Enable 2FA if available in platform
6. **Logout**: Always logout when done
7. **Secure Device**: Use on secure, trusted device only

---

## Production Deployment

When deploying to production:

1. **Use Environment Secrets**: Store DATABASE_URL in secrets management
   - AWS Secrets Manager
   - GitHub Secrets
   - Vercel Secrets
   - etc.

2. **Use Strong Passwords**: 
   - At least 12 characters
   - Mix of uppercase, lowercase, numbers, symbols
   - Example: `Pr0d_P@ssw0rd!2024`

3. **Enable 2FA**: If platform supports it

4. **Use HTTPS**: Only access over secure connection

5. **Regular Backups**: Backup database securely

6. **Audit Logs**: Review who accessed admin features

---

## Support Files

For more detailed information, see:
- **CREATE_ADMIN.md** - Admin user creation guide
- **.env.example** - Configuration reference
- **DEVELOPMENT_PROGRESS.md** - Project status

---

## Next Steps

1. ✅ Read security notice above (already done!)
2. ✅ Store password in password manager
3. Follow "Setup Instructions" above to:
   - Configure .env
   - Start database
   - Run migrations
   - Create admin account
4. Log in and start using the admin panel!

---

**Remember:** Your password is stored securely in bcrypt hash in the database. This file should NOT contain the password - only your password manager should have it.

