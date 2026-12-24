import { BusOwner, OwnerBankAccount, OwnerContact, OwnerDocument } from '@prisma/client';
import { AuthUser } from '../common/decorators';
import { isPlatformUser } from '../common/owner-scope';
import { DataCryptoService } from './data-crypto.service';

/** `XXXXXX1234`-style mask: only the last four characters are ever stored in clear. */
export const mask = (len: number, last4: string | null): string | null => (last4 ? `${'X'.repeat(Math.max(0, len - 4))}${last4}` : null);

export interface OwnerViewOptions {
  /** Return PAN / GSTIN unmasked (caller must already have been authorised and the reveal audited). */
  reveal?: boolean;
}

/**
 * The only place an owner is turned into API output. PAN/GSTIN are masked unless an authorised reveal was requested,
 * internal notes are platform-only, and encrypted columns / storage paths never leave the server.
 */
export function ownerView(o: BusOwner, user: AuthUser, crypto: DataCryptoService, opts: OwnerViewOptions = {}) {
  const platform = isPlatformUser(user);
  return {
    id: o.id,
    code: o.code,
    type: o.type,
    legalName: o.legalName,
    displayName: o.displayName,
    status: o.status,
    verificationStatus: o.verificationStatus,
    isPlatformOwned: o.isPlatformOwned,
    contactPerson: o.contactPerson,
    email: o.email,
    phone: o.phone,
    addressLine: o.addressLine,
    city: o.city,
    state: o.state,
    postalCode: o.postalCode,
    countryCode: o.countryCode,
    operatingLocations: o.operatingLocations ?? [],
    registrationNumber: o.registrationNumber,
    pan: opts.reveal && o.panEnc ? crypto.decrypt(o.panEnc) : mask(10, o.panLast4),
    gstin: opts.reveal && o.gstinEnc ? crypto.decrypt(o.gstinEnc) : mask(15, o.gstinLast4),
    taxIdsRevealed: !!opts.reveal,
    ...(platform ? { internalNotes: o.internalNotes } : {}),
    submittedAt: o.submittedAt,
    approvedAt: o.approvedAt,
    rejectedAt: o.rejectedAt,
    rejectionReason: o.rejectionReason,
    suspendedAt: o.suspendedAt,
    suspensionReason: o.suspensionReason,
    onboardedAt: o.onboardedAt,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    ...(platform ? { createdByUserId: o.createdByUserId, updatedByUserId: o.updatedByUserId, submittedByUserId: o.submittedByUserId, approvedByUserId: o.approvedByUserId } : {}),
  };
}

/** Compact form used in lists (no tax ids at all). */
export function ownerListItem(o: BusOwner) {
  return {
    id: o.id, code: o.code, type: o.type, legalName: o.legalName, displayName: o.displayName, status: o.status, verificationStatus: o.verificationStatus,
    contactPerson: o.contactPerson, email: o.email, phone: o.phone, city: o.city, state: o.state, isPlatformOwned: o.isPlatformOwned, createdAt: o.createdAt, approvedAt: o.approvedAt,
  };
}

export const contactView = (c: OwnerContact) => ({ id: c.id, name: c.name, designation: c.designation, email: c.email, phone: c.phone, isPrimary: c.isPrimary, createdAt: c.createdAt });

/** Bank accounts are always masked; the full number is only available through the audited reveal endpoint. */
export const bankView = (b: OwnerBankAccount) => ({
  id: b.id, accountHolderName: b.accountHolderName, bankName: b.bankName, accountNumber: mask(10, b.accountLast4), accountLast4: b.accountLast4,
  ifscOrSwift: b.ifscOrSwift, isPrimary: b.isPrimary, verificationStatus: b.verificationStatus, isActive: b.isActive, createdAt: b.createdAt,
});

export const documentView = (d: OwnerDocument) => ({
  id: d.id, type: d.type, fileName: d.fileName, mimeType: d.mimeType, sizeBytes: d.sizeBytes, status: d.status, expiresOn: d.expiresOn?.toISOString().slice(0, 10) ?? null,
  verifiedAt: d.verifiedAt, rejectionReason: d.rejectionReason, uploadedByUserId: d.uploadedByUserId, createdAt: d.createdAt,
});
