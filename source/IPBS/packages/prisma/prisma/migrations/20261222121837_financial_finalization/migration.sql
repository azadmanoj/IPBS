-- CreateEnum
CREATE TYPE "FinancialPostingKind" AS ENUM ('COLLECTION', 'REFUND', 'PROFIT_SHARE');

-- CreateEnum
CREATE TYPE "FinancialPostingStatus" AS ENUM ('PENDING', 'POSTED', 'FAILED', 'NOT_APPLICABLE', 'LEGACY');

-- CreateTable
CREATE TABLE "FinancialPosting" (
    "id" UUID NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "kind" "FinancialPostingKind" NOT NULL,
    "status" "FinancialPostingStatus" NOT NULL DEFAULT 'PENDING',
    "ownerId" UUID,
    "bookingId" UUID,
    "paymentId" UUID,
    "refundId" UUID,
    "transactionId" UUID,
    "failureCode" TEXT,
    "failureMessage" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptAt" TIMESTAMP(3),
    "nextRetryAt" TIMESTAMP(3),
    "postedAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinancialPosting_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "FinancialPosting_sourceKey_key" ON "FinancialPosting"("sourceKey");

-- CreateIndex
CREATE INDEX "FinancialPosting_status_nextRetryAt_idx" ON "FinancialPosting"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "FinancialPosting_ownerId_status_idx" ON "FinancialPosting"("ownerId", "status");

-- CreateIndex
CREATE INDEX "FinancialPosting_bookingId_idx" ON "FinancialPosting"("bookingId");

-- CreateIndex
CREATE INDEX "FinancialPosting_paymentId_idx" ON "FinancialPosting"("paymentId");

-- CreateIndex
CREATE INDEX "FinancialPosting_refundId_idx" ON "FinancialPosting"("refundId");

-- AddForeignKey
ALTER TABLE "FinancialPosting" ADD CONSTRAINT "FinancialPosting_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialPosting" ADD CONSTRAINT "FinancialPosting_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialPosting" ADD CONSTRAINT "FinancialPosting_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialPosting" ADD CONSTRAINT "FinancialPosting_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ───────────── Existing money events are marked LEGACY (a marker only – NO ledger entries are created) ─────────────
-- Payments and refunds that exist now were taken before financial finalisation was bound to approved agreements.
-- They are excluded from automatic posting and reconciliation repair; they are handled by the controlled legacy process
-- (dry-run report → approved agreement for the period → explicit, audited release per owner). Nothing is invented here.
INSERT INTO "FinancialPosting" ("id", "sourceKey", "kind", "status", "ownerId", "bookingId", "paymentId", "note", "updatedAt")
SELECT gen_random_uuid(), 'payment:' || p."id" || ':collection', 'COLLECTION', 'LEGACY', b."ownerId", p."bookingId", p."id",
       'Paid before financial finalisation was bound to approved agreements; not posted automatically', CURRENT_TIMESTAMP
FROM "Payment" p JOIN "Booking" b ON b."id" = p."bookingId"
WHERE p."status" IN ('SUCCESS', 'REFUNDED') AND b."confirmedAt" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "FinancialTransaction" t WHERE t."paymentId" = p."id" AND t."kind" = 'TICKET_COLLECTION')
ON CONFLICT ("sourceKey") DO NOTHING;

INSERT INTO "FinancialPosting" ("id", "sourceKey", "kind", "status", "ownerId", "bookingId", "paymentId", "refundId", "note", "updatedAt")
SELECT gen_random_uuid(), 'refund:' || r."id", 'REFUND', 'LEGACY', b."ownerId", r."bookingId", r."paymentId", r."id",
       'Refund of a legacy payment; not posted automatically', CURRENT_TIMESTAMP
FROM "Refund" r JOIN "Booking" b ON b."id" = r."bookingId"
WHERE r."status" = 'PROCESSED'
  AND NOT EXISTS (SELECT 1 FROM "FinancialTransaction" t WHERE t."refundId" = r."id" AND t."kind" = 'REFUND')
ON CONFLICT ("sourceKey") DO NOTHING;
