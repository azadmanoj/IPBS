import { Eye, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { PageHeader } from '@/components/admin-ui';
import { LayoutPreview } from '@/components/layout-preview';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input, Label, Textarea } from '@/components/ui/input';
import { Alert, Card, EmptyState, ErrorState, Skeleton } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useAsync } from '@/hooks/use-async';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { LayoutSeat, SeatLayoutDetail, SeatLayoutSummary, SeatType } from '@/types/api';

type Tool = SeatType | 'ERASE';
const tools: Array<{ id: Tool; label: string }> = [
  { id: 'SEATER', label: 'Seater' },
  { id: 'SLEEPER_SINGLE', label: 'Single sleeper' },
  { id: 'SLEEPER_DOUBLE', label: 'Double sleeper' },
  { id: 'ERASE', label: 'Erase' },
];

function Builder({ open, onClose, onSaved }: { open: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [rows, setRows] = useState(5);
  const [columns, setColumns] = useState(4);
  const [tool, setTool] = useState<Tool>('SLEEPER_SINGLE');
  const [cells, setCells] = useState<Record<string, SeatType>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Auto-numbering: L1.. / U1.. when two decks are used, otherwise 1..n (row-major).
  const seats = useMemo<LayoutSeat[]>(() => {
    const entries = Object.entries(cells).map(([k, seatType]) => {
      const [deck, r, c] = k.split(':');
      return { deck: deck as 'LOWER' | 'UPPER', rowIndex: Number(r), colIndex: Number(c), seatType };
    }).filter((s) => s.rowIndex < rows && s.colIndex < columns);
    const twoDecks = entries.some((e) => e.deck === 'UPPER');
    const counters = { LOWER: 0, UPPER: 0 };
    return entries
      .sort((a, b) => (a.deck === b.deck ? a.rowIndex - b.rowIndex || a.colIndex - b.colIndex : a.deck === 'LOWER' ? -1 : 1))
      .map((e) => {
        counters[e.deck] += 1;
        return { ...e, seatNumber: twoDecks ? `${e.deck === 'LOWER' ? 'L' : 'U'}${counters[e.deck]}` : String(counters[e.deck]) };
      });
  }, [cells, rows, columns]);

  const berths = seats.reduce((n, s) => n + (s.seatType === 'SLEEPER_DOUBLE' ? 2 : 1), 0);

  const place = (deck: 'LOWER' | 'UPPER', r: number, c: number) => {
    const key = `${deck}:${r}:${c}`;
    setCells((cur) => {
      const next = { ...cur };
      if (tool === 'ERASE') delete next[key];
      else next[key] = tool;
      return next;
    });
  };

  const reset = () => { setName(''); setDescription(''); setRows(5); setColumns(4); setCells({}); setError(''); };

  const save = async () => {
    setError('');
    if (name.trim().length < 2) return setError('Enter a layout name.');
    if (!seats.length) return setError('Place at least one seat on the grid.');
    setBusy(true);
    try {
      await api.post('/admin/seat-layouts', { name: name.trim(), description: description.trim() || undefined, rows, columns, seats });
      toast.success('Seat layout created.');
      reset();
      onSaved();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const clampNum = (v: string, max: number) => Math.max(1, Math.min(max, Number(v) || 1));

  return (
    <Dialog open={open} onClose={() => !busy && onClose()} title="Create seat layout" description="Pick a seat type, then click grid cells to place or change seats. Empty columns act as the aisle." className="max-w-4xl">
      {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
      <div className="grid gap-4 sm:grid-cols-4">
        <div className="sm:col-span-2"><Label htmlFor="ln">Layout name</Label><Input id="ln" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="e.g. 2+1 Sleeper (36 berths)" /></div>
        <div><Label htmlFor="lr">Rows (1–30)</Label><Input id="lr" type="number" min={1} max={30} value={rows} onChange={(e) => setRows(clampNum(e.target.value, 30))} /></div>
        <div><Label htmlFor="lc">Columns (1–10)</Label><Input id="lc" type="number" min={1} max={10} value={columns} onChange={(e) => setColumns(clampNum(e.target.value, 10))} /></div>
        <div className="sm:col-span-4"><Label htmlFor="ld">Description (optional)</Label><Textarea id="ld" className="min-h-16" maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} /></div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2" role="group" aria-label="Seat type tool">
        <span className="mr-1 text-sm font-semibold text-muted">Tool</span>
        {tools.map((t) => <button key={t.id} type="button" aria-pressed={tool === t.id} onClick={() => setTool(t.id)} className={cn('rounded-full border px-3.5 py-1.5 text-sm font-semibold transition', tool === t.id ? 'border-brand bg-brand text-white' : 'border-line bg-white hover:border-brand/40')}>{t.label}</button>)}
        <span className="ml-auto rounded-full bg-brand-50 px-3 py-1 text-sm font-bold text-brand">{seats.length} seats · {berths} berths</span>
      </div>
      <LayoutPreview className="mt-4" seats={seats} rows={rows} columns={columns} onCell={place} />
      <p className="mt-2 text-xs text-muted">Seat numbers are assigned automatically. Using the upper deck switches numbering to L1…/U1….</p>
      <div className="mt-5 flex justify-end gap-3"><Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button><Button loading={busy} onClick={save}>Create layout</Button></div>
    </Dialog>
  );
}

export default function LayoutsPage() {
  const list = useAsync((s) => api.get<SeatLayoutSummary[]>('/admin/seat-layouts', undefined, s), []);
  const [creating, setCreating] = useState(false);
  const [viewId, setViewId] = useState<string | null>(null);
  const detail = useAsync((s) => (viewId ? api.get<SeatLayoutDetail>(`/admin/seat-layouts/${viewId}`, undefined, s) : Promise.resolve(null)), [viewId]);

  return (
    <>
      <PageHeader title="Seat layouts" description="Reusable seat maps (decks, single and double berths) that buses are built on." actions={<Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Create layout</Button>} />
      {list.error && <ErrorState message={list.error} onRetry={list.reload} />}
      {list.loading && !list.data && <Skeleton className="h-48 rounded-card" />}
      {list.data && (list.data.length === 0 ? <EmptyState title="No layouts yet" action={<Button onClick={() => setCreating(true)}>Create layout</Button>} /> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {list.data.map((l) => (
            <Card key={l.id} className="p-5">
              <h2 className="text-lg font-bold">{l.name}</h2>
              <p className="mt-1 min-h-10 text-sm text-muted">{l.description ?? '—'}</p>
              <div className="mt-3 flex gap-4 text-sm"><span><b className="text-brand">{l.totalSeats}</b> seats</span><span><b className="text-brand">{l.totalBerths}</b> berths</span><span>{l.rows}×{l.columns} grid</span></div>
              <Button size="sm" variant="outline" className="mt-4" onClick={() => setViewId(l.id)}><Eye className="h-4 w-4" /> Preview</Button>
            </Card>
          ))}
        </div>
      ))}
      <Builder open={creating} onClose={() => setCreating(false)} onSaved={list.reload} />
      <Dialog open={!!viewId} onClose={() => setViewId(null)} title="Layout preview" className="max-w-2xl">
        {detail.loading ? <Skeleton className="h-48" /> : detail.data && <LayoutPreview seats={detail.data.seats} rows={detail.data.rows} columns={detail.data.columns} />}
      </Dialog>
    </>
  );
}
