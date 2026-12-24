-- CreateEnum
CREATE TYPE "WebhookEventStatus" AS ENUM ('RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED');

-- CreateEnum
CREATE TYPE "RefundRequestStatus" AS ENUM ('PENDING_APPROVAL', 'PROCESSED', 'FAILED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PayoutStatus" AS ENUM ('INITIATED', 'CONFIRMED', 'FAILED', 'REVERSED');

-- CreateEnum
CREATE TYPE "ReconExceptionStatus" AS ENUM ('OPEN', 'ADJUSTMENT_PENDING', 'RESOLVED', 'WAIVED');

-- CreateEnum
CREATE TYPE "AdjustmentRequestStatus" AS ENUM ('PENDING_APPROVAL', 'POSTED', 'REJECTED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "SettlementStatus" ADD VALUE 'PAYOUT_PENDING';
ALTER TYPE "SettlementStatus" ADD VALUE 'REVERSED';

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "checkAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lastCheckedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Refund" ADD COLUMN     "failureReason" TEXT,
ADD COLUMN     "idempotencyKey" TEXT,
ADD COLUMN     "lastCheckedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PaymentWebhookEvent" (
    "id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "status" "WebhookEventStatus" NOT NULL DEFAULT 'RECEIVED',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "error" TEXT,
    "paymentId" UUID,
    "refundId" UUID,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMP(3),

    CONSTRAINT "PaymentWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundRequest" (
    "id" UUID NOT NULL,
    "bookingId" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "ownerId" UUID,
    "amount" DECIMAL(10,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "RefundRequestStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "requestedByUserId" UUID NOT NULL,
    "decidedByUserId" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "refundId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RefundRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SettlementPayout" (
    "id" UUID NOT NULL,
    "settlementId" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'INITIATED',
    "method" TEXT NOT NULL,
    "reference" TEXT,
    "bankSnapshot" JSONB NOT NULL,
    "initiatedByUserId" UUID NOT NULL,
    "confirmedByUserId" UUID,
    "confirmedAt" TIMESTAMP(3),
    "paidOn" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "reversedAt" TIMESTAMP(3),
    "reversalReason" TEXT,
    "reversedByUserId" UUID,
    "transactionId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SettlementPayout_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpenseReceipt" (
    "id" UUID NOT NULL,
    "expenseId" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "uploadedByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExpenseReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReconciliationException" (
    "id" UUID NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "ownerId" UUID,
    "bookingId" UUID,
    "paymentId" UUID,
    "refundId" UUID,
    "settlementId" UUID,
    "transactionId" UUID,
    "expectedAmount" DECIMAL(14,2),
    "actualAmount" DECIMAL(14,2),
    "message" TEXT NOT NULL,
    "details" JSONB,
    "status" "ReconExceptionStatus" NOT NULL DEFAULT 'OPEN',
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByUserId" UUID,
    "resolutionNote" TEXT,
    "autoResolved" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ReconciliationException_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AdjustmentRequest" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "exceptionId" UUID,
    "direction" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "bookingId" UUID,
    "status" "AdjustmentRequestStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "requestedByUserId" UUID NOT NULL,
    "decidedByUserId" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "transactionId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdjustmentRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentWebhookEvent_status_receivedAt_idx" ON "PaymentWebhookEvent"("status", "receivedAt");

-- CreateIndex
CREATE INDEX "PaymentWebhookEvent_paymentId_idx" ON "PaymentWebhookEvent"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentWebhookEvent_provider_eventId_key" ON "PaymentWebhookEvent"("provider", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "RefundRequest_refundId_key" ON "RefundRequest"("refundId");

-- CreateIndex
CREATE INDEX "RefundRequest_bookingId_idx" ON "RefundRequest"("bookingId");

-- CreateIndex
CREATE INDEX "RefundRequest_status_createdAt_idx" ON "RefundRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "RefundRequest_ownerId_status_idx" ON "RefundRequest"("ownerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementPayout_reference_key" ON "SettlementPayout"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "SettlementPayout_transactionId_key" ON "SettlementPayout"("transactionId");

-- CreateIndex
CREATE INDEX "SettlementPayout_settlementId_status_idx" ON "SettlementPayout"("settlementId", "status");

-- CreateIndex
CREATE INDEX "SettlementPayout_ownerId_status_idx" ON "SettlementPayout"("ownerId", "status");

-- CreateIndex
CREATE INDEX "ExpenseReceipt_expenseId_idx" ON "ExpenseReceipt"("expenseId");

-- CreateIndex
CREATE INDEX "ExpenseReceipt_ownerId_idx" ON "ExpenseReceipt"("ownerId");

-- CreateIndex
CREATE UNIQUE INDEX "ReconciliationException_fingerprint_key" ON "ReconciliationException"("fingerprint");

-- CreateIndex
CREATE INDEX "ReconciliationException_status_severity_idx" ON "ReconciliationException"("status", "severity");

-- CreateIndex
CREATE INDEX "ReconciliationException_ownerId_status_idx" ON "ReconciliationException"("ownerId", "status");

-- CreateIndex
CREATE INDEX "ReconciliationException_kind_status_idx" ON "ReconciliationException"("kind", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AdjustmentRequest_transactionId_key" ON "AdjustmentRequest"("transactionId");

-- CreateIndex
CREATE INDEX "AdjustmentRequest_status_createdAt_idx" ON "AdjustmentRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AdjustmentRequest_ownerId_status_idx" ON "AdjustmentRequest"("ownerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_idempotencyKey_key" ON "Refund"("idempotencyKey");

-- AddForeignKey
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SettlementPayout" ADD CONSTRAINT "SettlementPayout_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "OwnerSettlement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExpenseReceipt" ADD CONSTRAINT "ExpenseReceipt_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdjustmentRequest" ADD CONSTRAINT "AdjustmentRequest_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdjustmentRequest" ADD CONSTRAINT "AdjustmentRequest_exceptionId_fkey" FOREIGN KEY ("exceptionId") REFERENCES "ReconciliationException"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Integrity rules enforced by the database itself (not only by services)
ALTER TABLE "RefundRequest" ADD CONSTRAINT "RefundRequest_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "SettlementPayout" ADD CONSTRAINT "SettlementPayout_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "AdjustmentRequest" ADD CONSTRAINT "AdjustmentRequest_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "AdjustmentRequest" ADD CONSTRAINT "AdjustmentRequest_direction_valid" CHECK ("direction" IN ('CREDIT_OWNER', 'DEBIT_OWNER'));
-- A payout can only be CONFIRMED (or later REVERSED) with a bank reference and its ledger posting.
ALTER TABLE "SettlementPayout" ADD CONSTRAINT "SettlementPayout_confirmed_has_reference" CHECK ("status" IN ('INITIATED', 'FAILED') OR ("reference" IS NOT NULL AND "transactionId" IS NOT NULL));
-- A settlement has at most one live payout at a time (a FAILED or REVERSED one never blocks a retry).
CREATE UNIQUE INDEX "SettlementPayout_one_live_per_settlement" ON "SettlementPayout"("settlementId") WHERE "status" IN ('INITIATED', 'CONFIRMED');

