-- CreateEnum
CREATE TYPE "ScheduleKind" AS ENUM ('ONCE', 'DAILY', 'WEEKLY', 'CUSTOM');

-- CreateEnum
CREATE TYPE "ScheduleStatus" AS ENUM ('ACTIVE', 'PAUSED', 'CANCELLED');

-- AlterEnum
ALTER TYPE "TripSeatStatus" ADD VALUE 'RESERVED';

-- AlterTable
ALTER TABLE "Coupon" ADD COLUMN     "createdByUserId" UUID,
ADD COLUMN     "perUserLimit" INTEGER,
ADD COLUMN     "routeId" UUID;

-- AlterTable
ALTER TABLE "PricingRule" ADD COLUMN     "rootRuleId" UUID,
ADD COLUMN     "supersededAt" TIMESTAMP(3),
ADD COLUMN     "supersedesId" UUID,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN     "scheduleId" UUID;

-- AlterTable
ALTER TABLE "TripSeat" ADD COLUMN     "reservedFor" TEXT,
ADD COLUMN     "reservedUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "TripSchedule" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "busId" UUID NOT NULL,
    "routeId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "ScheduleKind" NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE,
    "daysOfWeek" INTEGER[],
    "customDates" DATE[],
    "departureLocal" TEXT NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "timezone" TEXT NOT NULL,
    "seaterFare" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "sleeperSingleFare" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "sleeperDoubleFare" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "driverId" UUID,
    "conductorId" UUID,
    "status" "ScheduleStatus" NOT NULL DEFAULT 'ACTIVE',
    "generatedThrough" DATE,
    "createdByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TripSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TripSchedule_ownerId_status_idx" ON "TripSchedule"("ownerId", "status");

-- CreateIndex
CREATE INDEX "TripSchedule_busId_idx" ON "TripSchedule"("busId");

-- CreateIndex
CREATE INDEX "PricingRule_rootRuleId_idx" ON "PricingRule"("rootRuleId");

-- CreateIndex
CREATE INDEX "Trip_scheduleId_idx" ON "Trip"("scheduleId");

-- AddForeignKey
ALTER TABLE "Trip" ADD CONSTRAINT "Trip_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "TripSchedule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripSchedule" ADD CONSTRAINT "TripSchedule_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "BusOwner"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripSchedule" ADD CONSTRAINT "TripSchedule_busId_fkey" FOREIGN KEY ("busId") REFERENCES "Bus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TripSchedule" ADD CONSTRAINT "TripSchedule_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "Route"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "Route"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PricingRule" ADD CONSTRAINT "PricingRule_supersedesId_fkey" FOREIGN KEY ("supersedesId") REFERENCES "PricingRule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Integrity checks (additive)
ALTER TABLE "TripSchedule" ADD CONSTRAINT "TripSchedule_duration_positive" CHECK ("durationMinutes" > 0);
ALTER TABLE "TripSchedule" ADD CONSTRAINT "TripSchedule_departure_format" CHECK ("departureLocal" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$');
ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_perUserLimit_positive" CHECK ("perUserLimit" IS NULL OR "perUserLimit" >= 1);
ALTER TABLE "PricingRule" ADD CONSTRAINT "PricingRule_version_positive" CHECK ("version" >= 1);
