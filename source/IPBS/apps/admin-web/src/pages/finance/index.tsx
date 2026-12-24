import { Info } from 'lucide-react';
import { useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { PageHeader } from '@/components/admin-ui';
import { DateRangeFilter, lastDays, type Range } from '@/components/date-range';
import { Tabs, type TabItem } from '@/components/tabs';
import { Alert } from '@/components/ui/misc';
import { useCan, useOwnerScope } from '@/hooks/use-can';
import { LedgerTab } from './ledger-tab';
import { ReconciliationTab } from './reconciliation-tab';
import { BalancesTab, CommissionTab, LegacyTab, PostingsTab } from './reports-tabs';
import { SettlementsTab } from './settlements-panel';

type TabId = 'balances' | 'ledger' | 'commission' | 'refunds' | 'settlements' | 'postings' | 'reconciliation' | 'legacy';

export default function FinancePage() {
  const canFinance = useCan('finance.view');
  const { isPlatform } = useOwnerScope();
  const canSettlements = useCan('settlements.view');
  const canRecon = useCan('reconciliation.view');
  const [params, setParams] = useSearchParams();

  const tabs = useMemo(() => {
    const t: Array<TabItem<TabId>> = [];
    if (canFinance) t.push({ id: 'balances', label: 'Balances' }, { id: 'ledger', label: 'Ledger' }, { id: 'commission', label: 'Commission' }, { id: 'refunds', label: 'Refunds' });
    if (canSettlements) t.push({ id: 'settlements', label: 'Settlements' });
    if (canFinance) t.push({ id: 'postings', label: 'Postings' });
    if (canRecon && isPlatform) t.push({ id: 'reconciliation', label: 'Reconciliation' });
    // Reconciling pre-ledger demo bookings is a platform task; owners never see other tenants' or the platform's reconciliation.
    if (canFinance && isPlatform) t.push({ id: 'legacy', label: 'Legacy reconciliation' });
    return t;
  }, [canFinance, canSettlements, canRecon, isPlatform]);

  const requested = params.get('tab') as TabId | null;
  const tab: TabId = tabs.some((t) => t.id === requested) ? (requested as TabId) : tabs[0]?.id ?? 'balances';
  const from = params.get('from');
  const to = params.get('to');
  const range: Range = useMemo(() => (from && to ? { from, to } : lastDays(30)), [from, to]);
  const setRange = (r: Range) => { const n = new URLSearchParams(params); n.set('from', r.from); n.set('to', r.to); setParams(n, { replace: true }); };
  const setTab = (t: TabId) => { const n = new URLSearchParams(); n.set('tab', t); if (from && to) { n.set('from', from); n.set('to', to); } setParams(n, { replace: true }); };
  const dated = tab === 'ledger' || tab === 'commission' || tab === 'refunds';

  if (tabs.length === 0) return <Alert tone="warning">Your role does not include any financial view.</Alert>;

  return (
    <>
      <PageHeader title="Finance" description="The double-entry ledger, commission, refunds, owner balances, settlements (approval and payout workflow) and reconciliation. Ledger views are read-only: finalised entries cannot be edited; corrections are posted as reversals or approved adjustments." />
      <Alert tone="info" className="mb-5"><Info className="mr-1 inline h-4 w-4" /> Figures here come only from entries posted to the ledger. Payments that are failed, pending or legacy are listed under <b>Postings</b> and are never counted as settled revenue.</Alert>
      <Tabs label="Finance sections" value={tab} onChange={setTab} items={tabs} />
      {dated && <div className="mb-4"><DateRangeFilter value={range} onChange={setRange} /></div>}
      {tab === 'balances' && <BalancesTab />}
      {tab === 'ledger' && <LedgerTab range={range} mode="ledger" />}
      {tab === 'refunds' && <LedgerTab range={range} mode="refunds" />}
      {tab === 'commission' && <CommissionTab range={range} />}
      {tab === 'settlements' && <SettlementsTab initialStatus={params.get('status') ?? ''} />}
      {tab === 'postings' && <PostingsTab initialStatus={params.get('status') ?? ''} />}
      {tab === 'reconciliation' && <ReconciliationTab />}
      {tab === 'legacy' && <LegacyTab />}
    </>
  );
}
