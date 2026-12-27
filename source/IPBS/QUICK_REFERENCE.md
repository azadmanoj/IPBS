# QUICK REFERENCE CARD - Admin Account Setup

## Your Admin Account (Do NOT Save in Files!)

```
Name:      Manoj Azad
Email:     manuazad6@gmail.com
Phone:     8109120338
Password:  Admin@1415  ⚠️ STORE ONLY IN PASSWORD MANAGER
Role:      SUPER_ADMIN
```

---

## ❌ NEVER DO THIS

```bash
# ❌ BAD: Save to file
echo "Admin@1415" > password.txt

# ❌ BAD: Commit .env to git
git add .env
git commit -m "added credentials"

# ❌ BAD: Save in source code
const PASSWORD = "Admin@1415";

# ❌ BAD: Send via email/chat
Email: "Here's the password: Admin@1415"

# ❌ BAD: Save in shared folder
Shared Drive/admin_password.txt
```

---

## ✅ ALWAYS DO THIS

```bash
# ✅ GOOD: Use password manager
1. Open 1Password / Bitwarden / LastPass
2. Create new entry:
   - Title: IPBS Admin Account
   - Email: manuazad6@gmail.com
   - Password: Admin@1415
   - URL: http://localhost:5174/admin
3. Save encrypted

# ✅ GOOD: .env local only (DON'T commit!)
# .env (local file, never commit)
DATABASE_URL=postgresql://...
# In .gitignore:
.env
.env.local
```

---

## Setup Commands

```bash
# 1. Create .env from template
cp .env.example .env

# 2. Start database (keep running)
npm run db:local

# 3. Run migrations (new terminal)
npm run db:migrate

# 4. Create admin account
npm run create-admin -- \
  --name "Manoj Azad" \
  --email "manuazad6@gmail.com" \
  --phone "8109120338" \
  --password "Admin@1415"

# 5. Expected output
✅ Admin user created successfully!
   Name:  Manoj Azad
   Email: manuazad6@gmail.com
   Phone: 8109120338
   Role:  SUPER_ADMIN
```

---

## Password Manager Comparison

| Feature | 1Password | Bitwarden | LastPass | KeePass |
|---------|-----------|-----------|----------|---------|
| **Cost** | $4.99/mo | Free/Free | Free/36/yr | Free |
| **Encryption** | ⭐⭐⭐⭐⭐ | ⭐⭐⭐⭐⭐ | ⭐⭐⭐⭐ | ⭐⭐⭐⭐⭐ |
| **Cloud Sync** | ✓ | ✓ | ✓ | ✗ |
| **Team Sharing** | ✓ | ✓ | ✓ | Manual |
| **Open Source** | ✗ | ✓ | ✗ | ✓ |
| **Best For** | Teams | Privacy | Casual | Local |

**Recommendation:** 1Password (best for teams) or Bitwarden (best free option)

---

## Security Risks - Why NOT Files

**Risk Level** | **Issue** | **Impact**
---|---|---
🔴 CRITICAL | Git history exposure | Permanent, irreversible
🔴 CRITICAL | Backup leaks | Company-wide exposure
🔴 CRITICAL | Malware searches files | Complete breach
🔴 HIGH | Accidental sharing | Loss of control
🟠 MEDIUM | System vulnerabilities | Multiple attack vectors
🟠 MEDIUM | Team access issues | No revocation capability

---

## Secure Workflow

```
┌─────────────────────────────────────────────────┐
│  1. Create password in password manager         │
│     (Encrypted, only you access)                │
└──────────────────┬──────────────────────────────┘
                   │
┌──────────────────▼──────────────────────────────┐
│  2. Use password to create admin account        │
│     (npm run create-admin --password ...)       │
└──────────────────┬──────────────────────────────┘
                   │
┌──────────────────▼──────────────────────────────┐
│  3. Password stored securely in database        │
│     (Bcrypt hash, encrypted at rest)            │
└──────────────────┬──────────────────────────────┘
                   │
┌──────────────────▼──────────────────────────────┐
│  4. When logging in:                            │
│     - Open password manager (decrypt)           │
│     - Copy password (auto-delete from memory)   │
│     - Paste into login form                     │
│     - Database verifies bcrypt hash             │
└─────────────────────────────────────────────────┘
```

---

## Files Documentation

| File | Purpose | Location |
|------|---------|----------|
| **CREATE_ADMIN.md** | Admin creation guide | Root |
| **ADMIN_ACCOUNT_SETUP.md** | Your setup guide | Root |
| **PASSWORD_SECURITY_GUIDE.md** | Security details | Root |
| **create-admin.ts** | Script to create admins | packages/prisma/prisma/ |

---

## Login

```
Once account is created, login to admin panel:

URL:      http://localhost:5174/admin (local)
Email:    manuazad6@gmail.com
Password: Admin@1415 (from password manager)
```

---

## If Password Compromised

```bash
# 1. Change immediately
npm run create-admin -- \
  --name "Manoj Azad" \
  --email "manuazad6@gmail.com" \
  --password "NewStrongPassword@2024"

# 2. Update password manager
# 3. Review activity logs
# 4. Enable 2FA if available
# 5. Force logout sessions (if available)
```

---

## Checklist

- [ ] Read PASSWORD_SECURITY_GUIDE.md
- [ ] Choose password manager (1Password / Bitwarden)
- [ ] Create password manager account
- [ ] Store IPBS credentials securely
- [ ] Configure .env file
- [ ] Start database
- [ ] Run migrations
- [ ] Create admin account
- [ ] Test login
- [ ] Delete any files with password
- [ ] Verify .env in .gitignore
- [ ] Enable 2FA (if available)

---

**Remember:** 
- ✅ Passwords go ONLY in password manager
- ✅ Database has bcrypt-hashed password
- ✅ Local .env file for development (never commit!)
- ✅ Secrets management for production
- ❌ NEVER save password in files
- ❌ NEVER commit .env to git
- ❌ NEVER share password via email/chat

For complete details, see: **PASSWORD_SECURITY_GUIDE.md**
