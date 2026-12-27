# Create Admin Account in Production (Render)

## Quick Steps

### Step 1: Get Your Production DATABASE_URL

1. Go to: https://dashboard.render.com/services
2. Click on **ipbs-api** service
3. Click **Environment** tab
4. Find `DATABASE_URL` and copy the full value
   - Format: `postgresql://user:password@host:5432/ipbs?schema=public`

### Step 2: Create Admin Account

Run this command in your terminal:

```bash
# Navigate to the project
cd /Users/snapwork/Desktop/Demo/IPBS/source/IPBS

# Set your production DATABASE_URL
export DATABASE_URL="postgresql://user:password@host:5432/ipbs?schema=public"

# Create the admin account
npm run create-admin -- \
  --name "Manoj Azad" \
  --email "manuazad6@gmail.com" \
  --phone "8109120338" \
  --password "Admin@1415"
```

### Step 3: Login to Production

Go to: https://ipbs-admin-dashboard.onrender.com/admin/login

Use:
- Email: `manuazad6@gmail.com`
- Password: `Admin@1415`

---

## Alternative: Use Render Shell

If you prefer to run the script directly on Render's server:

1. Go to https://dashboard.render.com/services
2. Click **ipbs-api**
3. Click **Shell** tab (at the top)
4. Run:

```bash
npm run create-admin -- \
  --name "Manoj Azad" \
  --email "manuazad6@gmail.com" \
  --phone "8109120338" \
  --password "Admin@1415"
```

---

## Troubleshooting

### Error: "Cannot connect to database"
- Make sure you copied the DATABASE_URL exactly
- Check the URL format is correct
- Verify the database is accessible

### Error: "User already exists"
- The email is already taken
- Use a different email or update the user via the admin panel

### Error: "Invalid password"
- Password must be at least 8 characters
- Use a stronger password with mixed case, numbers, and symbols

---

## Security Notes

✅ **DO:**
- Store the password in a password manager
- Use strong passwords (8+ chars, mixed case, numbers, symbols)
- Rotate passwords periodically

❌ **DON'T:**
- Save password in files
- Commit .env to git
- Share password via email/chat
- Save in shared folders

---

## Password Manager Recommendation

After creating your account, store these credentials in a password manager:

- **Email:** manuazad6@gmail.com
- **Password:** Admin@1415 (or your chosen password)
- **Website:** https://ipbs-admin-dashboard.onrender.com/admin/login
- **Phone:** 8109120338 (as note)

Recommended: 1Password, Bitwarden, or LastPass

---

## Need Help?

Refer to: [PASSWORD_SECURITY_GUIDE.md](./PASSWORD_SECURITY_GUIDE.md)
