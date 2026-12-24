import { api } from '@/lib/api';

export type AlertSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM';
export type AlertKind = 'DOCUMENT_EXPIRED' | 'DOCUMENT_EXPIRING' | 'MAINTENANCE_OVERDUE' | 'MAINTENANCE_DUE';
export type BusDocumentType = 'INSURANCE' | 'PERMIT' | 'FITNESS' | 'POLLUTION' | 'REGISTRATION' | 'OTHER';
export const BUS_DOCUMENT_TYPES: BusDocumentType[] = ['INSURANCE', 'PERMIT', 'FITNESS', 'POLLUTION', 'REGISTRATION', 'OTHER'];
export type MaintenanceStatus = 'SCHEDULED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

export interface FleetAlert {
  key: string;
  kind: AlertKind;
  severity: AlertSeverity;
  ownerId: string;
  busId: string;
  busName: string;
  registrationNumber: string;
  title: string;
  message: string;
  dueOn: string;
  daysLeft: number;
}

export interface FleetAlerts { total: number; bySeverity: Record<AlertSeverity, number>; items: FleetAlert[] }

export interface FleetSummary {
  totals: { buses: number; activeBuses: number; expiredDocuments: number; expiringDocuments: number; overdueMaintenance: number; maintenanceDueSoon: number; openMaintenance: number; inProgressMaintenance: number; criticalAlerts: number };
  owners: Array<{ ownerId: string; ownerName: string; buses: { total: number; active: number }; documents: { expired: number; expiring: number }; maintenance: { overdue: number; dueSoon: number }; criticalAlerts: number; totalAlerts: number }>;
}

export interface BusDocument { id: string; busId: string; type: BusDocumentType; number: string | null; issuedOn: string | null; expiresOn: string | null; notes: string | null; fileName: string | null; hasFile: boolean; status: 'PENDING' | 'VERIFIED' | 'REJECTED'; reviewedAt: string | null; rejectionReason: string | null }
export interface MaintenanceTask { id: string; busId: string; title: string; description: string | null; status: MaintenanceStatus; dueOn: string; repeatEveryDays: number | null; completedOn: string | null; cost: number | null }

export const fleetApi = {
  alerts: (q: { ownerId?: string; severity?: string; busId?: string }, signal?: AbortSignal) => api.get<FleetAlerts>('/admin/fleet/alerts', { ...q }, signal),
  summary: (ownerId?: string, signal?: AbortSignal) => api.get<FleetSummary>('/admin/fleet/summary', { ownerId }, signal),
  documents: (busId: string, signal?: AbortSignal) => api.get<BusDocument[]>(`/admin/buses/${busId}/documents`, undefined, signal),
  addDocument: (busId: string, body: { type: BusDocumentType; number?: string; issuedOn?: string; expiresOn?: string; notes?: string }, file?: File) => {
    const form = new FormData();
    for (const [k, v] of Object.entries(body)) if (v) form.set(k, v);
    if (file) form.set('file', file);
    return api.post<BusDocument>(`/admin/buses/${busId}/documents`, form);
  },
  deleteDocument: (busId: string, id: string) => api.delete<unknown>(`/admin/buses/${busId}/documents/${id}`),
  downloadDocument: (busId: string, doc: BusDocument) => api.download(`/admin/buses/${busId}/documents/${doc.id}/download`, doc.fileName ?? 'document'),
  maintenance: (busId: string, signal?: AbortSignal) => api.get<MaintenanceTask[]>(`/admin/buses/${busId}/maintenance`, undefined, signal),
  addMaintenance: (busId: string, body: { title: string; description?: string; dueOn: string; repeatEveryDays?: number }) => api.post<MaintenanceTask>(`/admin/buses/${busId}/maintenance`, body),
  completeMaintenance: (busId: string, id: string, body: { completedOn: string; cost?: number }) => api.post<MaintenanceTask>(`/admin/buses/${busId}/maintenance/${id}/complete`, body),
  cancelMaintenance: (busId: string, id: string) => api.patch<MaintenanceTask>(`/admin/buses/${busId}/maintenance/${id}`, { status: 'CANCELLED' }),
};
