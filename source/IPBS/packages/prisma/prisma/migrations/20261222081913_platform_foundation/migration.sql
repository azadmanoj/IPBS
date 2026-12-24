/*
  Warnings:

  - Added the required column `ownerId` to the `Booking` table without a default value. This is not possible if the table is not empty.
  - Added the required column `ownerId` to the `Bus` table without a default value. This is not possible if the table is not empty.
  - Added the required column `ownerId` to the `Conductor` table without a default value. This is not possible if the table is not empty.
  - Added the required column `ownerId` to the `Driver` table without a default value. This is not possible if the table is not empty.
  - Added the required column `ownerId` to the `Trip` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "RoleScope" AS ENUM ('PLATFORM', 'OWNER');

-- CreateEnum
CREATE TYPE "ConfigScope" AS ENUM ('GLOBAL', 'OWNER', 'ROUTE', 'BUS', 'TRIP');

-- CreateEnum
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "OwnerType" AS ENUM ('INDIVIDUAL', 'BUSINESS');

-- CreateEnum
CREATE TYPE "OwnerStatus" AS ENUM ('PENDING_VERIFICATION', 'ACTIVE', 'SUSPENDED', 'TERMINATED');

-- CreateEnum
CREATE TYPE "VerificationStatus" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AgreementStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'ACTIVE', 'EXPIRED', 'TERMINATED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AgreementComponentType" AS ENUM ('PERCENTAGE_COMMISSION', 'FIXED_PER_BOOKING', 'FIXED_PER_TICKET', 'MONTHLY_SUBSCRIPTION', 'REGISTRATION_FEE', 'REVENUE_SHARE', 'PROFIT_SHARE', 'CUSTOM');

-- CreateEnum
CREATE TYPE "CalculationBasis" AS ENUM ('TICKET_FARE', 'BOOKING_TOTAL', 'NET_OF_DISCOUNT', 'NET_REVENUE', 'PROFIT', 'FIXED');

-- CreateEnum
CREATE TYPE "PaymentFrequency" AS ENUM ('PER_BOOKING', 'PER_TICKET', 'DAILY', 'WEEKLY', 'FORTNIGHTLY', 'MONTHLY', 'QUARTERLY', 'YEARLY', 'ONE_TIME');

-- CreateEnum
CREATE TYPE "RefundTreatment" AS ENUM ('REVERSE_FULL', 'REVERSE_PROPORTIONAL', 'RETAIN');

-- CreateEnum
CREATE TYPE "PricingStackMode" AS ENUM ('STACK', 'EXCLUSIVE');

-- CreateEnum
CREATE TYPE "PricingConditionField" AS ENUM ('DAY_OF_WEEK', 'IS_WEEKEND', 'IS_HOLIDAY', 'DATE_RANGE', 'ADVANCE_DAYS', 'OCCUPANCY_PERCENT', 'SEAT_TYPE', 'DECK', 'SEAT_CATEGORY', 'BUS_TYPE', 'IS_AC', 'ROUTE_ID', 'BOARDING_POINT_ID', 'DROPPING_POINT_ID', 'DEPARTURE_HOUR', 'SEAT_COUNT');

-- CreateEnum
CREATE TYPE "PricingOperator" AS ENUM ('EQ', 'NE', 'IN', 'NOT_IN', 'GTE', 'LTE', 'BETWEEN');

-- CreateEnum
CREATE TYPE "PricingActionType" AS ENUM ('ADD_PERCENT', 'SUBTRACT_PERCENT', 'ADD_AMOUNT', 'SUBTRACT_AMOUNT', 'SET_PRICE', 'MULTIPLY');

-- CreateEnum
CREATE TYPE "ExpenseKind" AS ENUM ('EXPENSE', 'INCOME');

-- CreateEnum
CREATE TYPE "ExpenseStatus" AS ENUM ('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "FinancialTxnKind" AS ENUM ('TICKET_COLLECTION', 'REFUND', 'PLATFORM_COMMISSION', 'REGISTRATION_FEE', 'SUBSCRIPTION_FEE', 'EXPENSE', 'INCOME', 'STAFF_PAYMENT', 'SETTLEMENT_PAYOUT', 'ADJUSTMENT', 'REVERSAL');

-- CreateEnum
CREATE TYPE "LedgerAccount" AS ENUM ('CUSTOMER_COLLECTIONS', 'OWNER_PAYABLE', 'PLATFORM_REVENUE', 'TAX_PAYABLE', 'DISCOUNTS', 'GATEWAY_FEES', 'REFUNDS', 'OWNER_EXPENSES', 'OWNER_INCOME', 'BANK');

-- CreateEnum
CREATE TYPE "EntryDirection" AS ENUM ('DEBIT', 'CREDIT');

-- CreateEnum
CREATE TYPE "SettlementStatus" AS ENUM ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'PAID', 'CANCELLED');

-- CreateEnum
CREATE TYPE "IntegrationType" AS ENUM ('PAYMENT', 'SMS', 'WHATSAPP', 'EMAIL', 'MAPS', 'GPS', 'ACCOUNTING', 'INVOICE', 'ANALYTICS');

-- CreateEnum
CREATE TYPE "BookingSource" AS ENUM ('ONLINE', 'ADMIN', 'OFFLINE', 'WALK_IN', 'AGENT');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('ONLINE', 'CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'CREDIT', 'OTHER');

-- CreateEnum
CREATE TYPE "PaymentKind" AS ENUM ('FULL', 'PARTIAL', 'BALANCE');

-- CreateEnum
CREATE TYPE "CouponFunding" AS ENUM ('PLATFORM', 'OWNER');

-- CreateEnum
CREATE TYPE "StaffAssignmentRole" AS ENUM ('DRIVER', 'CO_DRIVER', 'CONDUCTOR', 'HELPER');

-- CreateEnum
CREATE TYPE "BusDocumentType" AS ENUM ('INSURANCE', 'PERMIT', 'FITNESS', 'POLLUTION', 'REGISTRATION', 'OTHER');

-- CreateEnum
CREATE TYPE "MaintenanceStatus" AS ENUM ('SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "agentUserId" UUID,
ADD COLUMN     "amountPaid" DECIMAL(10,2) NOT NULL DEFAULT 0,
ADD COLUMN     "currency" TEXT NOT NULL DEFAULT 'INR',
ADD COLUMN     "ownerId" UUID,
ADD COLUMN     "source" "BookingSource" NOT NULL DEFAULT 'ONLINE';

-- AlterTable
ALTER TABLE "Bus" ADD COLUMN     "ownerId" UUID;

-- AlterTable
ALTER TABLE "BusSeat" ADD COLUMN     "category" TEXT;

-- AlterTable
ALTER TABLE "City" ADD COLUMN     "countryCode" TEXT,
ADD COLUMN     "timezone" TEXT;

-- AlterTable
ALTER TABLE "Conductor" ADD COLUMN     "ownerId" UUID;

-- AlterTable
ALTER TABLE "Coupon" ADD COLUMN     "fundedBy" "CouponFunding" NOT NULL DEFAULT 'PLATFORM',
ADD COLUMN     "ownerId" UUID;

-- AlterTable
ALTER TABLE "Driver" ADD COLUMN     "ownerId" UUID;

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "gatewayFee" DECIMAL(10,2) NOT NULL DEFAULT 0,
ADD COLUMN     "kind" "PaymentKind" NOT NULL DEFAULT 'FULL',
ADD COLUMN     "method" "PaymentMethod" NOT NULL DEFAULT 'ONLINE',
ADD COLUMN     "recordedByUserId" UUID;

-- AlterTable
ALTER TABLE "Refund" ADD COLUMN     "calculation" JSONB;

-- AlterTable
ALTER TABLE "Role" ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "isSystem" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "scope" "RoleScope" NOT NULL DEFAULT 'PLATFORM';

-- AlterTable
ALTER TABLE "SeatLayout" ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "ownerId" UUID;

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "ownerId" UUID;

-- CreateTable
CREATE TABLE "Permission" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "description" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Permission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RolePermission" (
    "id" UUID NOT NULL,
    "roleId" UUID NOT NULL,
    "permissionId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformConfiguration" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "scopeType" "ConfigScope" NOT NULL DEFAULT 'GLOBAL',
    "scopeId" UUID,
    "value" JSONB,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMP(3),
    "inherit" BOOLEAN NOT NULL DEFAULT false,
    "allowOverride" BOOLEAN NOT NULL DEFAULT true,
    "currentVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformConfiguration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConfigurationVersion" (
    "id" UUID NOT NULL,
    "configurationId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "value" JSONB,
    "inherit" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "status" "ApprovalStatus" NOT NULL DEFAULT 'APPROVED',
    "reason" TEXT NOT NULL,
    "changedByUserId" UUID,
    "approvedByUserId" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConfigurationVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BusOwner" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "type" "OwnerType" NOT NULL DEFAULT 'INDIVIDUAL',
    "legalName" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "status" "OwnerStatus" NOT NULL DEFAULT 'PENDING_VERIFICATION',
    "taxId" TEXT,
    "registrationNumber" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "addressLine" TEXT,
    "city" TEXT,
    "state" TEXT,
    "countryCode" TEXT,
    "verificationStatus" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "verifiedAt" TIMESTAMP(3),
    "verifiedByUserId" UUID,
    "onboardedAt" TIMESTAMP(3),
    "suspendedAt" TIMESTAMP(3),
    "suspensionReason" TEXT,
    "isPlatformOwned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BusOwner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerContact" (
    "id" UUID NOT NULL,
    "ownerId" UUID,
    "name" TEXT NOT NULL,
    "designation" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OwnerContact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerBankAccount" (
    "id" UUID NOT NULL,
    "ownerId" UUID,
    "accountHolderName" TEXT NOT NULL,
    "bankName" TEXT NOT NULL,
    "accountNumberEnc" TEXT NOT NULL,
    "accountLast4" TEXT NOT NULL,
    "ifscOrSwift" TEXT NOT NULL,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "verificationStatus" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OwnerBankAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerDocument" (
    "id" UUID NOT NULL,
    "ownerId" UUID,
    "type" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storagePath" TEXT NOT NULL,
    "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "uploadedByUserId" UUID,
    "verifiedByUserId" UUID,
    "verifiedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "expiresOn" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OwnerDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerStaff" (
    "id" UUID NOT NULL,
    "ownerId" UUID,
    "userId" UUID NOT NULL,
    "roleId" UUID NOT NULL,
    "title" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OwnerStaff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerAgreement" (
    "id" UUID NOT NULL,
    "ownerId" UUID,
    "title" TEXT NOT NULL,
    "status" "AgreementStatus" NOT NULL DEFAULT 'DRAFT',
    "currentVersion" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OwnerAgreement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgreementVersion" (
    "id" UUID NOT NULL,
    "agreementId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "AgreementStatus" NOT NULL DEFAULT 'DRAFT',
    "effectiveFrom" TIMESTAMP(3) NOT NULL,
    "effectiveTo" TIMESTAMP(3),
    "currency" TEXT NOT NULL,
    "settlementTerms" JSONB NOT NULL,
    "notes" TEXT,
    "changeReason" TEXT NOT NULL,
    "createdByUserId" UUID,
    "approvedByUserId" UUID,
    "approvedAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "acceptedByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgreementVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgreementComponent" (
    "id" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "type" "AgreementComponentType" NOT NULL,
    "basis" "CalculationBasis" NOT NULL,
    "rate" DECIMAL(9,4),
    "amount" DECIMAL(12,2),
    "minAmount" DECIMAL(12,2),
    "maxAmount" DECIMAL(12,2),
    "taxCodes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "frequency" "PaymentFrequency" NOT NULL,
    "refundTreatment" "RefundTreatment" NOT NULL DEFAULT 'REVERSE_PROPORTIONAL',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AgreementComponent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PricingRule" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "ownerId" UUID,
    "scopeType" "ConfigScope" NOT NULL DEFAULT 'GLOBAL',
    "scopeId" UUID,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "stackMode" "PricingStackMode" NOT NULL DEFAULT 'STACK',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'APPROVED',
    "effectiveFrom" TIMESTAMP(3),
    "effectiveTo" TIMESTAMP(3),
    "createdByUserId" UUID,
    "approvedByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PricingRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PricingRuleCondition" (
    "id" UUID NOT NULL,
    "ruleId" UUID NOT NULL,
    "field" "PricingConditionField" NOT NULL,
    "operator" "PricingOperator" NOT NULL,
    "value" JSONB NOT NULL,

    CONSTRAINT "PricingRuleCondition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PricingRuleAction" (
    "id" UUID NOT NULL,
    "ruleId" UUID NOT NULL,
    "type" "PricingActionType" NOT NULL,
    "value" DECIMAL(12,4) NOT NULL,
    "cap" DECIMAL(12,2),
    "label" TEXT,

    CONSTRAINT "PricingRuleAction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Holiday" (
    "id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "name" TEXT NOT NULL,
    "regionCode" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Holiday_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BookingPriceSnapshot" (
    "id" UUID NOT NULL,
    "bookingId" UUID NOT NULL,
    "currency" TEXT NOT NULL,
    "baseFare" DECIMAL(12,2) NOT NULL,
    "seats" JSONB NOT NULL,
    "rulesApplied" JSONB NOT NULL,
    "discount" JSONB NOT NULL,
    "taxes" JSONB NOT NULL,
    "fees" JSONB NOT NULL,
    "totalAmount" DECIMAL(12,2) NOT NULL,
    "configSnapshot" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingPriceSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseCategory" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ExpenseKind" NOT NULL DEFAULT 'EXPENSE',
    "ownerId" UUID,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExpenseCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Expense" (
    "id" UUID NOT NULL,
    "ownerId" UUID,
    "busId" UUID,
    "tripId" UUID,
    "categoryId" UUID NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "incurredOn" DATE NOT NULL,
    "description" TEXT,
    "payee" TEXT,
    "status" "ExpenseStatus" NOT NULL DEFAULT 'DRAFT',
    "createdByUserId" UUID,
    "approvedByUserId" UUID,
    "decidedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialTransaction" (
    "id" UUID NOT NULL,
    "kind" "FinancialTxnKind" NOT NULL,
    "description" TEXT NOT NULL,
    "ownerId" UUID,
    "busId" UUID,
    "tripId" UUID,
    "bookingId" UUID,
    "paymentId" UUID,
    "refundId" UUID,
    "expenseId" UUID,
    "settlementId" UUID,
    "categoryId" UUID,
    "currency" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotencyKey" TEXT NOT NULL,
    "reversalOfId" UUID,
    "snapshot" JSONB,
    "createdByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinancialTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialTransactionLine" (
    "id" UUID NOT NULL,
    "transactionId" UUID NOT NULL,
    "account" "LedgerAccount" NOT NULL,
    "direction" "EntryDirection" NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "ownerId" UUID,
    "memo" TEXT,

    CONSTRAINT "FinancialTransactionLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerLedger" (
    "id" UUID NOT NULL,
    "ownerId" UUID,
    "transactionId" UUID NOT NULL,
    "entryType" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "balanceAfter" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "availableOn" TIMESTAMP(3) NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OwnerLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerSettlement" (
    "id" UUID NOT NULL,
    "ownerId" UUID,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL,
    "grossCollections" DECIMAL(14,2) NOT NULL,
    "commission" DECIMAL(14,2) NOT NULL,
    "taxes" DECIMAL(14,2) NOT NULL,
    "refunds" DECIMAL(14,2) NOT NULL,
    "expensesDeducted" DECIMAL(14,2) NOT NULL,
    "adjustments" DECIMAL(14,2) NOT NULL,
    "netPayable" DECIMAL(14,2) NOT NULL,
    "status" "SettlementStatus" NOT NULL DEFAULT 'DRAFT',
    "frequency" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "bankAccountId" UUID,
    "paymentReference" TEXT,
    "createdByUserId" UUID,
    "approvedByUserId" UUID,
    "approvedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OwnerSettlement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SettlementLedgerLink" (
    "id" UUID NOT NULL,
    "settlementId" UUID NOT NULL,
    "ledgerEntryId" UUID NOT NULL,

    CONSTRAINT "SettlementLedgerLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "actorUserId" UUID,
    "actorRole" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "ownerId" UUID,
    "before" JSONB,
    "after" JSONB,
    "reason" TEXT,
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationProvider" (
    "id" UUID NOT NULL,
    "type" "IntegrationType" NOT NULL,
    "providerKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "ownerId" UUID,
    "settings" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IntegrationProvider_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationTemplate" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "locale" TEXT NOT NULL,
    "subject" TEXT,
    "body" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "ownerId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TripAssignment" (
    "id" UUID NOT NULL,
    "tripId" UUID NOT NULL,
    "role" "StaffAssignmentRole" NOT NULL,
    "driverId" UUID,
    "conductorId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TripAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BusDocument" (
    "id" UUID NOT NULL,
    "busId" UUID NOT NULL,
    "type" "BusDocumentType" NOT NULL,
    "number" TEXT,
    "issuedOn" DATE,
    "expiresOn" DATE,
    "fileName" TEXT,
    "storagePath" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BusDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MaintenanceSchedule" (
    "id" UUID NOT NULL,
    "busId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "MaintenanceStatus" NOT NULL DEFAULT 'SCHEDULED',
    "dueOn" DATE NOT NULL,
    "repeatEveryDays" INTEGER,
    "completedOn" DATE,
    "cost" DECIMAL(12,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MaintenanceSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Permission_code_key" ON "Permission"("code");

-- CreateIndex
CREATE INDEX "Permission_module_idx" ON "Permission"("module");

-- CreateIndex
CREATE INDEX "RolePermission_permissionId_idx" ON "RolePermission"("permissionId");

-- CreateIndex
CREATE UNIQUE INDEX "RolePermission_roleId_permissionId_key" ON "RolePermission"("roleId", "permissionId");

-- CreateIndex
CREATE INDEX "PlatformConfiguration_key_scopeType_scopeId_idx" ON "PlatformConfiguration"("key", "scopeType", "scopeId");

-- CreateIndex
CREATE INDEX "PlatformConfiguration_category_idx" ON "PlatformConfiguration"("category");

-- CreateIndex
CREATE UNIQUE INDEX "PlatformConfiguration_key_scopeType_scopeId_effectiveFrom_key" ON "PlatformConfiguration"("key", "scopeType", "scopeId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "ConfigurationVersion_status_idx" ON "ConfigurationVersion"("status");

-- CreateIndex
CREATE UNIQUE INDEX "ConfigurationVersion_configurationId_version_key" ON "ConfigurationVersion"("configurationId", "version");

-- CreateIndex
CREATE UNIQUE INDEX "BusOwner_code_key" ON "BusOwner"("code");

-- CreateIndex
CREATE INDEX "BusOwner_status_idx" ON "BusOwner"("status");

-- CreateIndex
CREATE INDEX "OwnerContact_ownerId_idx" ON "OwnerContact"("ownerId");

-- CreateIndex
CREATE INDEX "OwnerBankAccount_ownerId_idx" ON "OwnerBankAccount"("ownerId");

-- CreateIndex
CREATE INDEX "OwnerDocument_ownerId_type_idx" ON "OwnerDocument"("ownerId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "OwnerStaff_userId_key" ON "OwnerStaff"("userId");

-- CreateIndex
CREATE INDEX "OwnerStaff_ownerId_idx" ON "OwnerStaff"("ownerId");

-- CreateIndex
CREATE INDEX "OwnerAgreement_ownerId_status_idx" ON "OwnerAgreement"("ownerId", "status");

-- CreateIndex
CREATE INDEX "AgreementVersion_status_effectiveFrom_idx" ON "AgreementVersion"("status", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "AgreementVersion_agreementId_version_key" ON "AgreementVersion"("agreementId", "version");

-- CreateIndex
CREATE INDEX "AgreementComponent_versionId_idx" ON "AgreementComponent"("versionId");

-- CreateIndex
CREATE INDEX "PricingRule_ownerId_isActive_idx" ON "PricingRule"("ownerId", "isActive");

-- CreateIndex
CREATE INDEX "PricingRule_scopeType_scopeId_idx" ON "PricingRule"("scopeType", "scopeId");

-- CreateIndex
CREATE INDEX "PricingRuleCondition_ruleId_idx" ON "PricingRuleCondition"("ruleId");

-- CreateIndex
CREATE INDEX "PricingRuleAction_ruleId_idx" ON "PricingRuleAction"("ruleId");

-- CreateIndex
CREATE UNIQUE INDEX "Holiday_date_regionCode_key" ON "Holiday"("date", "regionCode");

-- CreateIndex
CREATE UNIQUE INDEX "BookingPriceSnapshot_bookingId_key" ON "BookingPriceSnapshot"("bookingId");

-- CreateIndex
CREATE INDEX "ExpenseCategory_kind_idx" ON "ExpenseCategory"("kind");

-- CreateIndex
CREATE UNIQUE INDEX "ExpenseCategory_code_ownerId_key" ON "ExpenseCategory"("code", "ownerId");

-- CreateIndex
CREATE INDEX "Expense_ownerId_incurredOn_idx" ON "Expense"("ownerId", "incurredOn");

-- CreateIndex
CREATE INDEX "Expense_busId_idx" ON "Expense"("busId");

-- CreateIndex
CREATE INDEX "Expense_tripId_idx" ON "Expense"("tripId");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialTransaction_idempotencyKey_key" ON "FinancialTransaction"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialTransaction_reversalOfId_key" ON "FinancialTransaction"("reversalOfId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_ownerId_occurredAt_idx" ON "FinancialTransaction"("ownerId", "occurredAt");

-- CreateIndex
CREATE INDEX "FinancialTransaction_bookingId_idx" ON "FinancialTransaction"("bookingId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_tripId_idx" ON "FinancialTransaction"("tripId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_busId_idx" ON "FinancialTransaction"("busId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_kind_occurredAt_idx" ON "FinancialTransaction"("kind", "occurredAt");

-- CreateIndex
CREATE INDEX "FinancialTransactionLine_transactionId_idx" ON "FinancialTransactionLine"("transactionId");

-- CreateIndex
CREATE INDEX "FinancialTransactionLine_account_ownerId_idx" ON "FinancialTransactionLine"("account", "ownerId");

-- CreateIndex
CREATE INDEX "OwnerLedger_ownerId_occurredAt_idx" ON "OwnerLedger"("ownerId", "occurredAt");

-- CreateIndex
CREATE INDEX "OwnerLedger_ownerId_availableOn_idx" ON "OwnerLedger"("ownerId", "availableOn");

-- CreateIndex
CREATE UNIQUE INDEX "OwnerSettlement_idempotencyKey_key" ON "OwnerSettlement"("idempotencyKey");

-- CreateIndex
CREATE INDEX "OwnerSettlement_ownerId_periodStart_idx" ON "OwnerSettlement"("ownerId", "periodStart");

-- CreateIndex
CREATE INDEX "OwnerSettlement_status_idx" ON "OwnerSettlement"("status");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementLedgerLink_ledgerEntryId_key" ON "SettlementLedgerLink"("ledgerEntryId");

-- CreateIndex
CREATE INDEX "SettlementLedgerLink_settlementId_idx" ON "SettlementLedgerLink"("settlementId");

-- CreateIndex
CREATE INDEX "AuditLog_entityType_entityId_idx" ON "AuditLog"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "AuditLog_actorUserId_createdAt_idx" ON "AuditLog"("actorUserId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_ownerId_createdAt_idx" ON "AuditLog"("ownerId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "IntegrationProvider_type_isEnabled_idx" ON "IntegrationProvider"("type", "isEnabled");

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationProvider_type_providerKey_ownerId_key" ON "IntegrationProvider"("type", "providerKey", "ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationTemplate_code_channel_locale_ownerId_key" ON "NotificationTemplate"("code", "channel", "locale", "ownerId");

-- CreateIndex
CREATE INDEX "TripAssignment_tripId_idx" ON "TripAssignment"("tripId");

-- CreateIndex
CREATE INDEX "TripAssignment_driverId_idx" ON "TripAssignment"("driverId");

-- CreateIndex
CREATE INDEX "TripAssignment_conductorId_idx" ON "TripAssignment"("conductorId");

-- CreateIndex
CREATE INDEX "BusDocument_busId_type_idx" ON "BusDocument"("busId", "type");

-- CreateIndex
CREATE INDEX "BusDocument_expiresOn_idx" ON "BusDocument"("expiresOn");

-- CreateIndex
CREATE INDEX "MaintenanceSchedule_busId_status_idx" ON "MaintenanceSchedule"("busId", "status");

-- CreateIndex
CREATE INDEX "MaintenanceSchedule_dueOn_idx" ON "MaintenanceSchedule"("dueOn");

-- CreateIndex
CREATE INDEX "Booking_ownerId_status_idx" ON "Booking"("ownerId", "status");

-- CreateIndex
CREATE INDEX "Bus_ownerId_idx" ON "Bus"("ownerId");

-- CreateIndex
CREATE INDEX "Conductor_ownerId_idx" ON "Conductor"("ownerId");

-- CreateIndex
CREATE INDEX "Driver_ownerId_idx" ON "Driver"("ownerId");

-- CreateIndex
CREATE INDEX "SeatLayout_ownerId_idx" ON "SeatLayout"("ownerId");

-- CreateIndex
CREATE INDEX "Trip_ownerId_journeyDate_idx" ON "Trip"("ownerId", "journeyDate");

-- AddForeignKey
ALTER TABLE "SeatLayout" ADD CONSTRAINT "SeatLayout_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Bus" ADD CONSTRAINT "Bus_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Driver" ADD CONSTRAINT "Driver_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Conductor" ADD CONSTRAINT "Conductor_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Booking" ADD CONSTRAINT "Booking_agentUserId_fkey" FOREIGN KEY ("agentUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_permissionId_fkey" FOREIGN KEY ("permissionId") REFERENCES "Permission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConfigurationVersion" ADD CONSTRAINT "ConfigurationVersion_configurationId_fkey" FOREIGN KEY ("configurationId") REFERENCES "PlatformConfiguration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerContact" ADD CONSTRAINT "OwnerContact_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerBankAccount" ADD CONSTRAINT "OwnerBankAccount_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerDocument" ADD CONSTRAINT "OwnerDocument_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerStaff" ADD CONSTRAINT "OwnerStaff_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerStaff" ADD CONSTRAINT "OwnerStaff_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerStaff" ADD CONSTRAINT "OwnerStaff_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerAgreement" ADD CONSTRAINT "OwnerAgreement_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_agreementId_fkey" FOREIGN KEY ("agreementId") REFERENCES "OwnerAgreement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgreementComponent" ADD CONSTRAINT "AgreementComponent_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "AgreementVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PricingRule" ADD CONSTRAINT "PricingRule_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PricingRuleCondition" ADD CONSTRAINT "PricingRuleCondition_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "PricingRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PricingRuleAction" ADD CONSTRAINT "PricingRuleAction_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "PricingRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingPriceSnapshot" ADD CONSTRAINT "BookingPriceSnapshot_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseCategory" ADD CONSTRAINT "ExpenseCategory_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_busId_fkey" FOREIGN KEY ("busId") REFERENCES "Bus"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ExpenseCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_busId_fkey" FOREIGN KEY ("busId") REFERENCES "Bus"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "OwnerSettlement"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransaction" ADD CONSTRAINT "FinancialTransaction_reversalOfId_fkey" FOREIGN KEY ("reversalOfId") REFERENCES "FinancialTransaction"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialTransactionLine" ADD CONSTRAINT "FinancialTransactionLine_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "FinancialTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerLedger" ADD CONSTRAINT "OwnerLedger_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerLedger" ADD CONSTRAINT "OwnerLedger_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "FinancialTransaction"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerSettlement" ADD CONSTRAINT "OwnerSettlement_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerSettlement" ADD CONSTRAINT "OwnerSettlement_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "OwnerBankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementLedgerLink" ADD CONSTRAINT "SettlementLedgerLink_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "OwnerSettlement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementLedgerLink" ADD CONSTRAINT "SettlementLedgerLink_ledgerEntryId_fkey" FOREIGN KEY ("ledgerEntryId") REFERENCES "OwnerLedger"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorUserId_fkey" FOREIGN KEY ("actorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationProvider" ADD CONSTRAINT "IntegrationProvider_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationTemplate" ADD CONSTRAINT "NotificationTemplate_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripAssignment" ADD CONSTRAINT "TripAssignment_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripAssignment" ADD CONSTRAINT "TripAssignment_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "Driver"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripAssignment" ADD CONSTRAINT "TripAssignment_conductorId_fkey" FOREIGN KEY ("conductorId") REFERENCES "Conductor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BusDocument" ADD CONSTRAINT "BusDocument_busId_fkey" FOREIGN KEY ("busId") REFERENCES "Bus"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MaintenanceSchedule" ADD CONSTRAINT "MaintenanceSchedule_busId_fkey" FOREIGN KEY ("busId") REFERENCES "Bus"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ═════════════ Data backfill (hand-written) ═════════════
-- 1. Default owner for the pre-existing, platform-operated fleet.
INSERT INTO "BusOwner" ("id","code","type","legalName","displayName","status","verificationStatus","isPlatformOwned","onboardedAt","createdAt","updatedAt")
SELECT gen_random_uuid(), 'IPBS-PLATFORM', 'BUSINESS', 'IPBS Platform Fleet', 'IPBS Platform Fleet', 'ACTIVE', 'VERIFIED', true, now(), now(), now()
WHERE NOT EXISTS (SELECT 1 FROM "BusOwner" WHERE "code" = 'IPBS-PLATFORM');

UPDATE "Bus"       SET "ownerId" = (SELECT "id" FROM "BusOwner" WHERE "code" = 'IPBS-PLATFORM') WHERE "ownerId" IS NULL;
UPDATE "Driver"    SET "ownerId" = (SELECT "id" FROM "BusOwner" WHERE "code" = 'IPBS-PLATFORM') WHERE "ownerId" IS NULL;
UPDATE "Conductor" SET "ownerId" = (SELECT "id" FROM "BusOwner" WHERE "code" = 'IPBS-PLATFORM') WHERE "ownerId" IS NULL;
UPDATE "Trip" t    SET "ownerId" = b."ownerId" FROM "Bus" b WHERE t."busId" = b."id" AND t."ownerId" IS NULL;
UPDATE "Booking" k SET "ownerId" = t."ownerId" FROM "Trip" t WHERE k."tripId" = t."id" AND k."ownerId" IS NULL;
UPDATE "Booking" SET "amountPaid" = "totalAmount" WHERE "status" IN ('CONFIRMED','COMPLETED','CANCELLATION_REQUESTED');

ALTER TABLE "Bus"       ALTER COLUMN "ownerId" SET NOT NULL;
ALTER TABLE "Driver"    ALTER COLUMN "ownerId" SET NOT NULL;
ALTER TABLE "Conductor" ALTER COLUMN "ownerId" SET NOT NULL;
ALTER TABLE "Trip"      ALTER COLUMN "ownerId" SET NOT NULL;
ALTER TABLE "Booking"   ALTER COLUMN "ownerId" SET NOT NULL;

-- 2. Role model: ADMIN becomes SUPER_ADMIN; mark system roles.
UPDATE "Role" SET "name" = 'SUPER_ADMIN', "description" = 'Platform super administrator' WHERE "name" = 'ADMIN';
UPDATE "Role" SET "isSystem" = true WHERE "name" IN ('SUPER_ADMIN','CUSTOMER');

-- 3. Append-only protection for financial history and the audit trail.
CREATE OR REPLACE FUNCTION ipbs_forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% rows are immutable (% blocked). Post a reversal/adjustment instead.', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "FinancialTransaction_immutable" BEFORE UPDATE OR DELETE ON "FinancialTransaction"
  FOR EACH ROW EXECUTE FUNCTION ipbs_forbid_mutation();
CREATE TRIGGER "FinancialTransactionLine_immutable" BEFORE UPDATE OR DELETE ON "FinancialTransactionLine"
  FOR EACH ROW EXECUTE FUNCTION ipbs_forbid_mutation();
CREATE TRIGGER "OwnerLedger_immutable" BEFORE UPDATE OR DELETE ON "OwnerLedger"
  FOR EACH ROW EXECUTE FUNCTION ipbs_forbid_mutation();
CREATE TRIGGER "AuditLog_immutable" BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION ipbs_forbid_mutation();
