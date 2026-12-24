import { AgreementComponent, AgreementDocument, AgreementVersion, OwnerAgreement, Prisma } from '@prisma/client';
import { agreementTypeOf } from './agreement-rules';

export const agreementVersionInclude = {
  components: { orderBy: { sortOrder: 'asc' } },
  agreement: true,
} satisfies Prisma.AgreementVersionInclude;

type VersionWithComponents = AgreementVersion & { components: AgreementComponent[] };

const num = (d: Prisma.Decimal | null) => (d === null ? null : Number(d.toString()));
const day = (d: Date | null) => d;

export const componentView = (c: AgreementComponent) => ({
  id: c.id, label: c.label, type: c.type, basis: c.basis, rate: num(c.rate), amount: num(c.amount), minAmount: num(c.minAmount), maxAmount: num(c.maxAmount),
  taxCodes: c.taxCodes, frequency: c.frequency, refundTreatment: c.refundTreatment, description: c.description, sortOrder: c.sortOrder,
});

export const versionView = (v: VersionWithComponents) => ({
  id: v.id,
  version: v.version,
  status: v.status,
  effectiveFrom: v.effectiveFrom,
  effectiveTo: day(v.effectiveTo),
  currency: v.currency,
  settlementTerms: v.settlementTerms,
  notes: v.notes,
  changeReason: v.changeReason,
  agreementType: agreementTypeOf(v.components),
  components: v.components.map(componentView),
  createdByUserId: v.createdByUserId,
  createdAt: v.createdAt,
  submittedByUserId: v.submittedByUserId,
  submittedAt: v.submittedAt,
  approvedByUserId: v.approvedByUserId,
  approvedAt: v.approvedAt,
  rejectedByUserId: v.rejectedByUserId,
  rejectedAt: v.rejectedAt,
  rejectionReason: v.rejectionReason,
  acceptedByUserId: v.acceptedByUserId,
  acceptedAt: v.acceptedAt,
});

export const agreementDocumentView = (d: AgreementDocument) => ({
  id: d.id, agreementId: d.agreementId, versionId: d.versionId, type: d.type, fileName: d.fileName, mimeType: d.mimeType, sizeBytes: d.sizeBytes, uploadedByUserId: d.uploadedByUserId, createdAt: d.createdAt,
});

type AgreementFull = OwnerAgreement & { versions: VersionWithComponents[]; documents?: AgreementDocument[]; owner?: { displayName: string; code: string } };

/** Full agreement with its entire version history (older versions are never altered, only closed). */
export function agreementView(a: AgreementFull) {
  const versions = [...a.versions].sort((x, y) => y.version - x.version);
  const latest = versions[0];
  return {
    id: a.id,
    ownerId: a.ownerId,
    ownerName: a.owner?.displayName ?? null,
    ownerCode: a.owner?.code ?? null,
    name: a.title,
    description: a.description,
    status: a.status,
    agreementType: latest ? agreementTypeOf(latest.components) : null,
    scope: { type: a.scopeType, routeId: a.routeId, busId: a.busId, tripId: a.tripId },
    currentVersion: a.currentVersion,
    createdByUserId: a.createdByUserId,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    terminatedAt: a.terminatedAt,
    terminatedByUserId: a.terminatedByUserId,
    terminationReason: a.terminationReason,
    versions: versions.map(versionView),
    documents: (a.documents ?? []).map(agreementDocumentView),
  };
}

/** Compact row for lists. */
export function agreementListItem(a: OwnerAgreement & { versions: VersionWithComponents[]; owner: { displayName: string; code: string } }) {
  const inForce = a.versions.filter((v) => v.status === 'ACTIVE').sort((x, y) => y.version - x.version)[0];
  const latest = [...a.versions].sort((x, y) => y.version - x.version)[0];
  return {
    id: a.id, ownerId: a.ownerId, ownerName: a.owner.displayName, name: a.title, status: a.status, agreementType: latest ? agreementTypeOf(latest.components) : null,
    scope: { type: a.scopeType, routeId: a.routeId, busId: a.busId, tripId: a.tripId }, currentVersion: a.currentVersion, versionCount: a.versions.length,
    activeVersion: inForce ? { version: inForce.version, effectiveFrom: inForce.effectiveFrom, effectiveTo: inForce.effectiveTo, currency: inForce.currency } : null,
    createdAt: a.createdAt,
  };
}
