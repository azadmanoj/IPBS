-- CreateEnum
CREATE TYPE "BusApprovalStatus" AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "TripChangeKind" AS ENUM ('CANCEL', 'RESCHEDULE');

-- AlterTable
ALTER TABLE "Bus" ADD COLUMN     "approvalStatus" "BusApprovalStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "approvedByUserId" UUID,
ADD COLUMN     "createdByUserId" UUID,
ADD COLUMN     "rejectionReason" TEXT;

-- AlterTable
ALTER TABLE "BusDocument" ADD COLUMN     "rejectionReason" TEXT,
ADD COLUMN     "reviewedAt" TIMESTAMP(3),
ADD COLUMN     "reviewedByUserId" UUID,
ADD COLUMN     "status" "VerificationStatus" NOT NULL DEFAULT 'PENDING';

-- CreateTable
CREATE TABLE "TripChangeRequest" (
    "id" UUID NOT NULL,
    "tripId" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "kind" "TripChangeKind" NOT NULL,
    "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
    "newDepartureTime" TIMESTAMP(3),
    "newArrivalTime" TIMESTAMP(3),
    "reason" TEXT NOT NULL,
    "requestedByUserId" UUID,
    "decidedByUserId" UUID,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TripChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TripChangeRequest_ownerId_status_idx" ON "TripChangeRequest"("ownerId", "status");

-- CreateIndex
CREATE INDEX "TripChangeRequest_tripId_idx" ON "TripChangeRequest"("tripId");

-- CreateIndex
CREATE INDEX "Bus_approvalStatus_idx" ON "Bus"("approvalStatus");

-- AddForeignKey
ALTER TABLE "TripChangeRequest" ADD CONSTRAINT "TripChangeRequest_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "Trip"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripChangeRequest" ADD CONSTRAINT "TripChangeRequest_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Data step: buses and documents that already exist were operating before approval tracking was introduced.
-- They are marked APPROVED / VERIFIED so nothing that works today stops working; every NEW bus starts as PENDING_APPROVAL.
UPDATE "Bus" SET "approvalStatus" = 'APPROVED', "approvedAt" = CURRENT_TIMESTAMP;
UPDATE "BusDocument" SET "status" = 'VERIFIED', "reviewedAt" = CURRENT_TIMESTAMP;
