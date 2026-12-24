#!/usr/bin/env node
/**
 * Creates demo owners and a demo agreement through the real API (local development only – never run against production).
 * Safe to run repeatedly: owners that already exist (by code) are left alone. Nothing is reset or reseeded.
 *
 *   API_URL=http://localhost:3000/api/v1 node scripts/demo-owners.mjs
 */
const API = process.env.API_URL ?? 'http://localhost:3000/api/v1';
const ADMIN = { email: 'admin@ipbs.local', password: process.env.SEED_ADMIN_PASSWORD ?? 'Admin@12345' };
const APPROVER = { email: 'approver@ipbs.local', password: process.env.SEED_ADMIN_PASSWORD ?? 'Admin@12345' };

if (/\.(com|in|io|net|org)\b/.test(new URL(API).hostname)) {
  console.error('Refusing to run against a non-local API.');
  process.exit(1);
}

async function call(method, path, token, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}) },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(json.error ?? json)}`);
  return json;
}

const login = async (u) => (await call('POST', '/auth/login', null, u)).data.accessToken;

const pdf = () => new Blob([Buffer.concat([Buffer.from('%PDF-1.4\n% demo document\n'), Buffer.alloc(500, 0x20)])], { type: 'application/pdf' });

async function upload(token, ownerId, type) {
  const form = new FormData();
  form.set('type', type);
  form.set('file', pdf(), `${type.toLowerCase()}.pdf`);
  return (await call('POST', `/admin/owners/${ownerId}/documents`, token, form)).data;
}

const base = (o) => ({
  type: 'BUSINESS', contactPerson: 'Demo Contact', email: `${o.code.toLowerCase()}@demo.ipbs.local`, phone: '9000011111', addressLine: '1 Demo Road', city: 'Indore',
  state: 'Madhya Pradesh', postalCode: '452001', countryCode: 'IN', operatingLocations: ['Indore', 'Pune'], pan: 'ABCDE1234F', internalNotes: 'Demo data – safe to delete',
  bankAccount: { accountHolderName: o.legalName, bankName: 'Demo Bank', accountNumber: '123456789012', ifscOrSwift: 'DEMO0001234' }, ...o,
});

async function main() {
  const [admin, approver] = [await login(ADMIN), await login(APPROVER)];
  const existing = async (code) => (await call('GET', `/admin/owners?q=${code}`, admin)).data.find((o) => o.code === code);

  // 1. Fully onboarded owner with an approved agreement.
  let sharma = await existing('DEMO-SHARMA');
  if (!sharma) {
    sharma = (await call('POST', '/admin/owners', admin, base({ code: 'DEMO-SHARMA', legalName: 'Demo Sharma Travels Pvt Ltd', displayName: 'Demo Sharma Travels', gstin: '23ABCDE1234F1Z5' }))).data;
    for (const type of ['IDENTITY_PROOF', 'BANK_PROOF']) {
      const doc = await upload(admin, sharma.id, type);
      await call('POST', `/admin/owners/${sharma.id}/documents/${doc.id}/verify`, admin, {});
    }
    await call('POST', `/admin/owners/${sharma.id}/submit`, admin, {});
    await call('POST', `/admin/owners/${sharma.id}/approve`, approver, { note: 'Demo onboarding' });
    const agreement = (await call('POST', '/admin/agreements', admin, {
      ownerId: sharma.id, name: 'Demo standard commission', description: 'Demo: 12.5% of the ticket fare, weekly settlement', scopeType: 'OWNER', effectiveFrom: new Date().toISOString(),
      settlementTerms: { frequency: 'WEEKLY', holdDays: 2, minimumPayout: 0, paymentTermsDays: 7 },
      components: [{ label: 'Booking commission', type: 'PERCENTAGE_COMMISSION', basis: 'TICKET_FARE', rate: 12.5, frequency: 'PER_BOOKING', refundTreatment: 'REVERSE_PROPORTIONAL' }],
      reason: 'Demo agreement',
    })).data;
    await call('POST', `/admin/agreements/${agreement.id}/versions/1/submit`, admin, {});
    await call('POST', `/admin/agreements/${agreement.id}/versions/1/approve`, approver, { note: 'Demo approval' });
    console.log('created DEMO-SHARMA (ACTIVE, with an ACTIVE agreement)');
  } else console.log('DEMO-SHARMA already exists');

  // 2. Owner waiting for approval (try approve / reject as approver@ipbs.local).
  if (!(await existing('DEMO-PATEL'))) {
    const patel = (await call('POST', '/admin/owners', admin, base({ code: 'DEMO-PATEL', legalName: 'Demo Patel Tours', displayName: 'Demo Patel Tours', pan: 'PQRST5678U' }))).data;
    for (const type of ['IDENTITY_PROOF', 'BANK_PROOF']) {
      const doc = await upload(admin, patel.id, type);
      await call('POST', `/admin/owners/${patel.id}/documents/${doc.id}/verify`, admin, {});
    }
    await call('POST', `/admin/owners/${patel.id}/submit`, admin, {});
    console.log('created DEMO-PATEL (PENDING_APPROVAL – approve or reject it as approver@ipbs.local)');
  } else console.log('DEMO-PATEL already exists');

  // 3. Incomplete draft (try submitting it to see the completeness check).
  if (!(await existing('DEMO-VERMA'))) {
    await call('POST', '/admin/owners', admin, { type: 'INDIVIDUAL', code: 'DEMO-VERMA', legalName: 'Demo Verma', displayName: 'Verma Cabs', contactPerson: 'Demo Verma', email: 'verma@demo.ipbs.local', internalNotes: 'Demo draft – incomplete on purpose' });
    console.log('created DEMO-VERMA (DRAFT, incomplete on purpose)');
  } else console.log('DEMO-VERMA already exists');
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
