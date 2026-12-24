-- CreateEnum
CREATE TYPE "AgreementScope" AS ENUM ('OWNER', 'ROUTE', 'BUS', 'TRIP');

-- CreateEnum
CREATE TYPE "OwnerChangeKind" AS ENUM ('PROFILE_SENSITIVE', 'BANK_ACCOUNT_ADD');

-- AlterTable
ALTER TABLE "AgreementComponent" ADD COLUMN     "description" TEXT;

-- AlterTable
ALTER TABLE "AgreementVersion" ADD COLUMN     "rejectedAt" TIMESTAMP(3),
ADD COLUMN     "rejectedByUserId" UUID,
ADD COLUMN     "rejectionReason" TEXT,
ADD COLUMN     "submittedAt" TIMESTAMP(3),
ADD COLUMN     "submittedByUserId" UUID;

-- AlterTable
ALTER TABLE "BusOwner" ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "approvedByUserId" UUID,
ADD COLUMN     "contactPerson" TEXT,
ADD COLUMN     "createdByUserId" UUID,
ADD COLUMN     "gstinEnc" TEXT,
ADD COLUMN     "gstinLast4" TEXT,
ADD COLUMN     "internalNotes" TEXT,
ADD COLUMN     "operatingLocations" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "panEnc" TEXT,
ADD COLUMN     "panLast4" TEXT,
ADD COLUMN     "postalCode" TEXT,
ADD COLUMN     "rejectedAt" TIMESTAMP(3),
ADD COLUMN     "rejectionReason" TEXT,
ADD COLUMN     "submittedAt" TIMESTAMP(3),
ADD COLUMN     "submittedByUserId" UUID,
ADD COLUMN     "suspendedByUserId" UUID,
ADD COLUMN     "updatedByUserId" UUID;

-- AlterTable
ALTER TABLE "OwnerAgreement" ADD COLUMN     "busId" UUID,
ADD COLUMN     "createdByUserId" UUID,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "routeId" UUID,
ADD COLUMN     "scopeType" "AgreementScope" NOT NULL DEFAULT 'OWNER',
ADD COLUMN     "terminatedAt" TIMESTAMP(3),
ADD COLUMN     "terminatedByUserId" UUID,
ADD COLUMN     "terminationReason" TEXT,
ADD COLUMN     "tripId" UUID;

-- CreateTable
CREATE TABLE "OwnerStatusHistory" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "fromStatus" "OwnerStatus",
    "toStatus" "OwnerStatus" NOT NULL,
    "action" TEXT NOT NULL,
    "reason" TEXT,
    "actorUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OwnerStatusHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OwnerChangeRequest" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "kind" "OwnerChangeKind" NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "payloadEnc" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "reason" TEXT,
    "requestedByUserId" UUID,
    "decidedByUserId" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OwnerChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgreementDocument" (
    "id" UUID NOT NULL,
    "agreementId" UUID NOT NULL,
    "versionId" UUID,
    "type" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "storagePath" TEXT NOT NULL,
    "uploadedByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgreementDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OwnerStatusHistory_ownerId_createdAt_idx" ON "OwnerStatusHistory"("ownerId", "createdAt");

-- CreateIndex
CREATE INDEX "OwnerChangeRequest_ownerId_status_idx" ON "OwnerChangeRequest"("ownerId", "status");

-- CreateIndex
CREATE INDEX "AgreementDocument_agreementId_idx" ON "AgreementDocument"("agreementId");

-- CreateIndex
CREATE INDEX "BusOwner_createdAt_idx" ON "BusOwner"("createdAt");

-- CreateIndex
CREATE INDEX "OwnerAgreement_ownerId_scopeType_idx" ON "OwnerAgreement"("ownerId", "scopeType");

-- CreateIndex
CREATE INDEX "OwnerAgreement_routeId_idx" ON "OwnerAgreement"("routeId");

-- CreateIndex
CREATE INDEX "OwnerAgreement_busId_idx" ON "OwnerAgreement"("busId");

-- CreateIndex
CREATE INDEX "OwnerAgreement_tripId_idx" ON "OwnerAgreement"("tripId");

-- AddForeignKey
ALTER TABLE "OwnerStatusHistory" ADD CONSTRAINT "OwnerStatusHistory_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerChangeRequest" ADD CONSTRAINT "OwnerChangeRequest_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerAgreement" ADD CONSTRAINT "OwnerAgreement_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "Route"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerAgreement" ADD CONSTRAINT "OwnerAgreement_busId_fkey" FOREIGN KEY ("busId") REFERENCES "Bus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OwnerAgreement" ADD CONSTRAINT "OwnerAgreement_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgreementDocument" ADD CONSTRAINT "AgreementDocument_agreementId_fkey" FOREIGN KEY ("agreementId") REFERENCES "OwnerAgreement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgreementDocument" ADD CONSTRAINT "AgreementDocument_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "AgreementVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ───────────── Data: move legacy values to the new lifecycle (non-destructive) ─────────────
UPDATE "BusOwner" SET "status" = 'PENDING_APPROVAL' WHERE "status" = 'PENDING_VERIFICATION';
UPDATE "BusOwner" SET "operatingLocations" = ARRAY[]::TEXT[] WHERE "operatingLocations" IS NULL;
ALTER TABLE "BusOwner" ALTER COLUMN "status" SET DEFAULT 'DRAFT';

-- Back-fill the status history for owners that already exist (one row each, so the history is never empty).
INSERT INTO "OwnerStatusHistory" ("id", "ownerId", "fromStatus", "toStatus", "action", "reason", "createdAt")
SELECT gen_random_uuid(), o."id", NULL, o."status", 'MIGRATED', 'Existing owner at introduction of owner lifecycle', CURRENT_TIMESTAMP
FROM "BusOwner" o;

-- ───────────── Integrity constraints (TD-30) ─────────────
ALTER TABLE "OwnerAgreement" ADD CONSTRAINT "OwnerAgreement_scope_consistent" CHECK (
     ("scopeType" = 'OWNER' AND "routeId" IS NULL AND "busId" IS NULL AND "tripId" IS NULL)
  OR ("scopeType" = 'ROUTE' AND "routeId" IS NOT NULL AND "busId" IS NULL AND "tripId" IS NULL)
  OR ("scopeType" = 'BUS'   AND "busId" IS NOT NULL AND "routeId" IS NULL AND "tripId" IS NULL)
  OR ("scopeType" = 'TRIP'  AND "tripId" IS NOT NULL AND "routeId" IS NULL AND "busId" IS NULL)
);
ALTER TABLE "AgreementVersion" ADD CONSTRAINT "AgreementVersion_effective_window" CHECK ("effectiveTo" IS NULL OR "effectiveTo" > "effectiveFrom");
ALTER TABLE "AgreementComponent" ADD CONSTRAINT "AgreementComponent_rate_range" CHECK ("rate" IS NULL OR ("rate" >= 0 AND "rate" <= 100));
ALTER TABLE "AgreementComponent" ADD CONSTRAINT "AgreementComponent_amounts_non_negative" CHECK (
  ("amount" IS NULL OR "amount" >= 0) AND ("minAmount" IS NULL OR "minAmount" >= 0) AND ("maxAmount" IS NULL OR "maxAmount" >= 0)
);
ALTER TABLE "AgreementComponent" ADD CONSTRAINT "AgreementComponent_min_le_max" CHECK ("minAmount" IS NULL OR "maxAmount" IS NULL OR "minAmount" <= "maxAmount");
