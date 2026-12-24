import { Module } from '@nestjs/common';
import { ExpenseReceiptsService } from './expense-receipts.service';
import { ExpenseCategoriesController, ExpensesController } from './expenses.controller';
import { ExpenseCategoriesService, ExpensesService } from './expenses.service';
import { FinalizationController } from './finalization.controller';
import { FinalizationService } from './finalization.service';
import { FinanceAdminService } from './finance-admin.service';
import { LegacyReconciliationService } from './legacy-reconciliation.service';
import { ProfitShareBilling } from './profit-share-billing.service';
import { FinanceController } from './finance.controller';
import { FinanceListeners } from './finance.listeners';
import { FinanceScheduler } from './finance.scheduler';
import { LedgerQueryService } from './ledger-query.service';
import { LedgerService } from './ledger.service';
import { PostingService } from './posting.service';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationExceptionsService } from './reconciliation-exceptions.service';
import { ReconciliationService } from './reconciliation.service';
import { SettlementPayoutsService } from './settlement-payouts.service';
import { SettlementStatementService } from './settlement-statements.service';
import { SettlementsController } from './settlements.controller';
import { SettlementsService } from './settlements.service';
import { SubscriptionBilling } from './subscription-billing.service';

/**
 * Finance domain: immutable double-entry ledger, owner statements, expenses, settlements, reconciliation and financial reports.
 * Listens to booking/payment/agreement events; never imported by those domains. Uses the global CommissionCalculator
 * (OwnersModule), ConfigEngine and AuditService.
 */
@Module({
  controllers: [FinalizationController, FinanceController, ExpenseCategoriesController, ExpensesController, SettlementsController, ReconciliationController],
  providers: [
    LedgerService,
    ReconciliationExceptionsService,
    ExpenseReceiptsService,
    SettlementPayoutsService,
    SettlementStatementService,
    PostingService,
    LedgerQueryService,
    ReconciliationService,
    SubscriptionBilling,
    ExpenseCategoriesService,
    ExpensesService,
    SettlementsService,
    FinanceAdminService,
    FinalizationService,
    LegacyReconciliationService,
    ProfitShareBilling,
    FinanceListeners,
    FinanceScheduler,
  ],
  exports: [LedgerService, LedgerQueryService, PostingService, SettlementsService, FinalizationService],
})
export class FinanceModule {}
