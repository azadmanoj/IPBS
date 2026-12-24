import { useAsync } from '@/hooks/use-async';
import { useOwnerScope } from '@/hooks/use-can';
import { api } from '@/lib/api';
import { Select } from '@/components/ui/input';

export interface OwnerOption {
  id: string;
  name: string;
  code?: string;
  status?: string;
}

/** Owners the current user may pick from. Owner-bound users never see this (they are fixed to their owner). */
export function useOwners() {
  const { isPlatform } = useOwnerScope();
  return useAsync(async (signal): Promise<OwnerOption[]> => {
    if (!isPlatform) return [];
    try {
      const res = await api.page<any>('/admin/owners', { pageSize: 100 }, signal);
      return res.items.map((o) => ({ id: o.id, name: o.displayName ?? o.name ?? o.code, code: o.code, status: o.status }));
    } catch {
      return [];
    }
  }, [isPlatform]);
}

/** Dropdown for platform users; renders nothing for owner users (their owner is implied server-side). */
export function OwnerSelect({ value, onChange, id = 'ownerId', allowAll, disabled }: { value: string; onChange: (v: string) => void; id?: string; allowAll?: boolean; disabled?: boolean }) {
  const { isPlatform } = useOwnerScope();
  const owners = useOwners();
  if (!isPlatform) return null;
  return (
    <Select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} aria-label="Owner">
      <option value="">{allowAll ? 'All owners' : 'Select owner'}</option>
      {owners.data?.map((o) => <option key={o.id} value={o.id}>{o.name}{o.status && o.status !== 'ACTIVE' ? ` (${o.status.toLowerCase()})` : ''}</option>)}
    </Select>
  );
}
