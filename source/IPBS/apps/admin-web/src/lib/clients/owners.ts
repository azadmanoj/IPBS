import { api, type Page } from '@/lib/api';

export type OwnerStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'ACTIVE' | 'REJECTED' | 'SUSPENDED' | 'INACTIVE' | 'PENDING_VERIFICATION' | 'TERMINATED';
export type OwnerType = 'INDIVIDUAL' | 'BUSINESS';
export type VerificationStatus = 'PENDING' | 'VERIFIED' | 'REJECTED';
export type DocumentStatus = 'PENDING' | 'VERIFIED' | 'REJECTED';

export const OWNER_STATUSES: OwnerStatus[] = ['DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'REJECTED', 'SUSPENDED', 'INACTIVE'];

export interface OwnerListItem {
  id: string;
  code: string;
  type: OwnerType;
  legalName: string;
  displayName: string;
  status: OwnerStatus;
  verificationStatus: VerificationStatus;
  contactPerson: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  state: string | null;
  isPlatformOwned: boolean;
  createdAt: string;
  approvedAt: string | null;
}

export interface OwnerContact { id: string; name: string; designation: string | null; email: string | null; phone: string | null; isPrimary: boolean }
export interface OwnerBank { id: string; accountHolderName: string; bankName: string; accountNumber: string | null; accountLast4: string; ifscOrSwift: string; isPrimary: boolean; verificationStatus: string; isActive: boolean }
export interface OwnerDocument { id: string; type: string; fileName: string; mimeType: string; sizeBytes: number; status: DocumentStatus; expiresOn: string | null; verifiedAt: string | null; rejectionReason: string | null; createdAt: string }

export interface OwnerDetail extends OwnerListItem {
  addressLine: string | null;
  postalCode: string | null;
  countryCode: string | null;
  operatingLocations: string[];
  registrationNumber: string | null;
  pan: string | null;
  gstin: string | null;
  taxIdsRevealed: boolean;
  internalNotes?: string | null;
  submittedAt: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  suspendedAt: string | null;
  suspensionReason: string | null;
  onboardedAt: string | null;
  updatedAt: string;
  submittedByUserId?: string | null;
  approvedByUserId?: string | null;
  contacts: OwnerContact[];
  bankAccounts: OwnerBank[];
  documents: OwnerDocument[];
  pendingChangeRequests: number;
}

export interface OwnerStatusHistoryItem { id: string; from: OwnerStatus | null; to: OwnerStatus; action: string; reason: string | null; actorUserId: string | null; actorName: string | null; createdAt: string }
export interface ActivityItem { id: string; action: string; entityType: string; entityId: string | null; actorName: string | null; actorRole: string | null; before: unknown; after: unknown; reason: string | null; createdAt: string }
export interface ChangeRequest { id: string; ownerId: string; kind: string; status: 'PENDING' | 'APPROVED' | 'REJECTED'; summary: Record<string, unknown>; reason: string | null; requestedByUserId: string | null; decidedByUserId: string | null; decidedAt: string | null; decisionNote: string | null; createdAt: string }

export interface OwnerListQuery {
  page?: number;
  pageSize?: number;
  q?: string;
  status?: OwnerStatus | '';
  type?: OwnerType | '';
  verificationStatus?: VerificationStatus | '';
  city?: string;
}

export interface BankInput { accountHolderName: string; bankName: string; accountNumber: string; ifscOrSwift: string; isPrimary?: boolean }

export interface RegisterOwnerInput {
  type: OwnerType;
  legalName: string;
  displayName: string;
  contactPerson?: string;
  email?: string;
  phone?: string;
  addressLine?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  operatingLocations?: string[];
  pan?: string;
  gstin?: string;
  registrationNumber?: string;
  internalNotes?: string;
  bankAccount?: BankInput;
}

export const ownersApi = {
  list: (q: OwnerListQuery, signal?: AbortSignal): Promise<Page<OwnerListItem>> => api.page<OwnerListItem>('/admin/owners', { ...q }, signal),
  get: (id: string, signal?: AbortSignal) => api.get<OwnerDetail>(`/admin/owners/${id}`, undefined, signal),
  /** Needs owners.kyc.view; the reveal is audited by the backend. */
  getWithTaxIds: (id: string) => api.get<OwnerDetail>(`/admin/owners/${id}`, { revealTaxIds: true }),
  register: (body: RegisterOwnerInput) => api.post<OwnerDetail>('/admin/owners', body),
  update: (id: string, body: Partial<RegisterOwnerInput> & { reason?: string }) => api.patch<unknown>(`/admin/owners/${id}`, body),
  submit: (id: string) => api.post<OwnerDetail>(`/admin/owners/${id}/submit`),
  approve: (id: string, note?: string) => api.post<OwnerDetail>(`/admin/owners/${id}/approve`, { note }),
  reject: (id: string, reason: string) => api.post<OwnerDetail>(`/admin/owners/${id}/reject`, { reason }),
  suspend: (id: string, reason: string) => api.post<OwnerDetail>(`/admin/owners/${id}/suspend`, { reason }),
  deactivate: (id: string, reason: string) => api.post<OwnerDetail>(`/admin/owners/${id}/deactivate`, { reason }),
  reactivate: (id: string, reason: string) => api.post<OwnerDetail>(`/admin/owners/${id}/reactivate`, { reason }),
  history: (id: string, signal?: AbortSignal) => api.get<OwnerStatusHistoryItem[]>(`/admin/owners/${id}/history`, undefined, signal),
  activity: (id: string, page: number, signal?: AbortSignal) => api.page<ActivityItem>(`/admin/owners/${id}/activity`, { page, pageSize: 15 }, signal),
  addContact: (id: string, body: Omit<OwnerContact, 'id'>) => api.post<OwnerContact>(`/admin/owners/${id}/contacts`, body),
  deleteContact: (id: string, contactId: string) => api.delete<unknown>(`/admin/owners/${id}/contacts/${contactId}`),
  addBank: (id: string, body: BankInput & { reason?: string }) => api.post<unknown>(`/admin/owners/${id}/bank-accounts`, body),
  verifyBank: (id: string, bankId: string) => api.post<unknown>(`/admin/owners/${id}/bank-accounts/${bankId}/verify`, {}),
  rejectBank: (id: string, bankId: string, reason: string) => api.post<unknown>(`/admin/owners/${id}/bank-accounts/${bankId}/reject`, { reason }),
  deactivateBank: (id: string, bankId: string) => api.post<unknown>(`/admin/owners/${id}/bank-accounts/${bankId}/deactivate`, {}),
  revealBank: (id: string, bankId: string) => api.get<{ accountNumber: string }>(`/admin/owners/${id}/bank-accounts/${bankId}/reveal`),
  uploadDocument: (id: string, type: string, file: File, expiresOn?: string) => {
    const form = new FormData();
    form.set('type', type);
    if (expiresOn) form.set('expiresOn', expiresOn);
    form.set('file', file);
    return api.post<OwnerDocument>(`/admin/owners/${id}/documents`, form);
  },
  downloadDocument: (id: string, doc: OwnerDocument) => api.download(`/admin/owners/${id}/documents/${doc.id}/download`, doc.fileName),
  verifyDocument: (id: string, docId: string) => api.post<unknown>(`/admin/owners/${id}/documents/${docId}/verify`, {}),
  rejectDocument: (id: string, docId: string, reason: string) => api.post<unknown>(`/admin/owners/${id}/documents/${docId}/reject`, { reason }),
  deleteDocument: (id: string, docId: string) => api.delete<unknown>(`/admin/owners/${id}/documents/${docId}`),
  changeRequests: (q: { status?: string; ownerId?: string; page?: number }, signal?: AbortSignal) => api.page<ChangeRequest>('/admin/owner-change-requests', { ...q, pageSize: 20 }, signal),
  decideChange: (id: string, approve: boolean, note?: string) => api.post<unknown>(`/admin/owner-change-requests/${id}/${approve ? 'approve' : 'reject'}`, approve ? { note } : { reason: note }),
};
