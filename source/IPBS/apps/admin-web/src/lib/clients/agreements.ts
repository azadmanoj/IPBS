import { api, type Page } from '@/lib/api';
import type { ActivityItem } from '@/lib/clients/owners';

export type AgreementStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'ACTIVE' | 'EXPIRED' | 'TERMINATED' | 'REJECTED';
export type AgreementScopeType = 'OWNER' | 'ROUTE' | 'BUS' | 'TRIP';
export type ComponentType = 'PERCENTAGE_COMMISSION' | 'FIXED_PER_BOOKING' | 'FIXED_PER_TICKET' | 'MONTHLY_SUBSCRIPTION' | 'REGISTRATION_FEE' | 'REVENUE_SHARE' | 'PROFIT_SHARE' | 'CUSTOM';

export const AGREEMENT_STATUSES: AgreementStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'EXPIRED', 'TERMINATED', 'REJECTED'];

export interface AgreementComponent {
  id?: string;
  label: string;
  type: ComponentType;
  basis: string;
  rate: number | null;
  amount: number | null;
  minAmount: number | null;
  maxAmount: number | null;
  taxCodes: string[];
  frequency: string;
  refundTreatment: string;
  description: string | null;
}

export interface SettlementTerms { frequency: string; holdDays: number; minimumPayout: number; paymentTermsDays: number; deductExpenses?: boolean }

export interface AgreementVersion {
  id: string;
  version: number;
  status: AgreementStatus;
  effectiveFrom: string;
  effectiveTo: string | null;
  currency: string;
  settlementTerms: SettlementTerms;
  notes: string | null;
  changeReason: string;
  agreementType: string | null;
  components: AgreementComponent[];
  createdByUserId: string | null;
  createdAt: string;
  submittedByUserId: string | null;
  submittedAt: string | null;
  approvedByUserId: string | null;
  approvedAt: string | null;
  rejectedByUserId: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  acceptedByUserId: string | null;
  acceptedAt: string | null;
}

export interface AgreementScope { type: AgreementScopeType; routeId: string | null; busId: string | null; tripId: string | null }

export interface AgreementListItem {
  id: string;
  ownerId: string;
  ownerName: string;
  name: string;
  status: AgreementStatus;
  agreementType: string | null;
  scope: AgreementScope;
  currentVersion: number;
  versionCount: number;
  activeVersion: { version: number; effectiveFrom: string; effectiveTo: string | null; currency: string } | null;
  createdAt: string;
}

export interface AgreementDocument { id: string; type: string; fileName: string; sizeBytes: number; versionId: string | null; createdAt: string }

export interface AgreementDetail {
  id: string;
  ownerId: string;
  ownerName: string | null;
  ownerCode: string | null;
  name: string;
  description: string | null;
  status: AgreementStatus;
  agreementType: string | null;
  scope: AgreementScope;
  currentVersion: number;
  createdAt: string;
  terminatedAt: string | null;
  terminationReason: string | null;
  versions: AgreementVersion[];
  documents: AgreementDocument[];
}

export interface AgreementMeta {
  componentTypes: Array<{ type: ComponentType; uses: string; allowedBases: string[]; allowedFrequencies: string[]; description: string }>;
  calculationBases: Array<{ basis: string; description: string }>;
  refundTreatments: Array<{ treatment: string; description: string }>;
  scopes: Array<{ scope: AgreementScopeType; specificity: number }>;
  settlementFrequencies: string[];
  documentTypes: string[];
  resolutionRule: string;
}

export interface AgreementTermsInput {
  effectiveFrom: string;
  effectiveTo?: string;
  settlementTerms: SettlementTerms;
  components: Array<Omit<AgreementComponent, 'id' | 'description' | 'rate' | 'amount' | 'minAmount' | 'maxAmount'> & { rate?: number; amount?: number; minAmount?: number; maxAmount?: number; description?: string }>;
  notes?: string;
  reason: string;
}

export interface CreateAgreementInput extends AgreementTermsInput {
  ownerId: string;
  name: string;
  description?: string;
  scopeType: AgreementScopeType;
  routeId?: string;
  busId?: string;
  tripId?: string;
}

export interface AgreementListQuery { page?: number; pageSize?: number; ownerId?: string; status?: AgreementStatus | ''; scopeType?: AgreementScopeType | ''; q?: string }

export const agreementsApi = {
  meta: (signal?: AbortSignal) => api.get<AgreementMeta>('/admin/agreements/meta', undefined, signal),
  list: (q: AgreementListQuery, signal?: AbortSignal): Promise<Page<AgreementListItem>> => api.page<AgreementListItem>('/admin/agreements', { ...q }, signal),
  get: (id: string, signal?: AbortSignal) => api.get<AgreementDetail>(`/admin/agreements/${id}`, undefined, signal),
  activity: (id: string, page: number, signal?: AbortSignal) => api.page<Omit<ActivityItem, 'before' | 'after'>>(`/admin/agreements/${id}/activity`, { page, pageSize: 15 }, signal),
  create: (body: CreateAgreementInput) => api.post<AgreementDetail>('/admin/agreements', body),
  newVersion: (id: string, body: AgreementTermsInput) => api.post<AgreementDetail>(`/admin/agreements/${id}/versions`, body),
  updateVersion: (id: string, version: number, body: Partial<AgreementTermsInput>) => api.patch<AgreementDetail>(`/admin/agreements/${id}/versions/${version}`, body),
  submit: (id: string, version: number) => api.post<AgreementDetail>(`/admin/agreements/${id}/versions/${version}/submit`),
  accept: (id: string, version: number) => api.post<AgreementDetail>(`/admin/agreements/${id}/versions/${version}/accept`),
  approve: (id: string, version: number, note?: string) => api.post<AgreementDetail>(`/admin/agreements/${id}/versions/${version}/approve`, { note }),
  reject: (id: string, version: number, reason: string) => api.post<AgreementDetail>(`/admin/agreements/${id}/versions/${version}/reject`, { reason }),
  terminate: (id: string, reason: string, effectiveTo?: string) => api.post<AgreementDetail>(`/admin/agreements/${id}/terminate`, { reason, effectiveTo }),
  uploadDocument: (id: string, type: string, file: File, versionId?: string) => {
    const form = new FormData();
    form.set('type', type);
    if (versionId) form.set('versionId', versionId);
    form.set('file', file);
    return api.post<AgreementDocument>(`/admin/agreements/${id}/documents`, form);
  },
  downloadDocument: (id: string, doc: AgreementDocument) => api.download(`/admin/agreements/${id}/documents/${doc.id}/download`, doc.fileName),
};
