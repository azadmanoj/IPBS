import type { PayoutStatus } from '@/lib/clients/payments';

export type SettlementActionId = 'submit' | 'approve' | 'initiate' | 'confirm' | 'fail' | 'reverse' | 'cancel';

export interface ActionAbilities {
  /** settlements.manage */
  manage: boolean;
  /** settlements.approve */
  approve: boolean;
  /** settlements.payout – and a platform user: owners never pay themselves */
  payout: boolean;
}

/**
 * Which workflow buttons make sense for a settlement. This only hides buttons that cannot work; the backend enforces the same
 * rules (state, permission, independent approver) on every call.
 */
export function settlementActions(status: string, abilities: ActionAbilities, livePayout: PayoutStatus | null = null): SettlementActionId[] {
  const out: SettlementActionId[] = [];
  switch (status) {
    case 'DRAFT':
      if (abilities.manage) out.push('submit');
      if (abilities.approve) out.push('approve');
      if (abilities.manage) out.push('cancel');
      break;
    case 'PENDING_APPROVAL':
      if (abilities.approve) out.push('approve');
      if (abilities.manage) out.push('cancel');
      break;
    case 'APPROVED':
      if (abilities.payout) out.push('initiate');
      if (abilities.manage) out.push('cancel');
      break;
    case 'PAYOUT_PENDING':
      if (abilities.payout && livePayout === 'INITIATED') out.push('confirm', 'fail');
      break;
    case 'PAID':
      if (abilities.payout && livePayout === 'CONFIRMED') out.push('reverse');
      break;
    default:
  }
  return out;
}
