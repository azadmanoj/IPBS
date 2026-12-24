/*
  Warnings:

  - Made the column `ownerId` on table `Expense` required. This step will fail if there are existing NULL values in that column.
  - Made the column `ownerId` on table `OwnerAgreement` required. This step will fail if there are existing NULL values in that column.
  - Made the column `ownerId` on table `OwnerBankAccount` required. This step will fail if there are existing NULL values in that column.
  - Made the column `ownerId` on table `OwnerContact` required. This step will fail if there are existing NULL values in that column.
  - Made the column `ownerId` on table `OwnerDocument` required. This step will fail if there are existing NULL values in that column.
  - Made the column `ownerId` on table `OwnerLedger` required. This step will fail if there are existing NULL values in that column.
  - Made the column `ownerId` on table `OwnerSettlement` required. This step will fail if there are existing NULL values in that column.
  - Made the column `ownerId` on table `OwnerStaff` required. This step will fail if there are existing NULL values in that column.

*/
-- AlterTable
ALTER TABLE "ConfigurationVersion" ADD COLUMN     "allowOverride" BOOLEAN;

-- AlterTable
ALTER TABLE "Expense" ALTER COLUMN "ownerId" SET NOT NULL;

-- AlterTable
ALTER TABLE "OwnerAgreement" ALTER COLUMN "ownerId" SET NOT NULL;

-- AlterTable
ALTER TABLE "OwnerBankAccount" ALTER COLUMN "ownerId" SET NOT NULL;

-- AlterTable
ALTER TABLE "OwnerContact" ALTER COLUMN "ownerId" SET NOT NULL;

-- AlterTable
ALTER TABLE "OwnerDocument" ALTER COLUMN "ownerId" SET NOT NULL;

-- AlterTable
ALTER TABLE "OwnerLedger" ALTER COLUMN "ownerId" SET NOT NULL;

-- AlterTable
ALTER TABLE "OwnerSettlement" ALTER COLUMN "ownerId" SET NOT NULL;

-- AlterTable
ALTER TABLE "OwnerStaff" ALTER COLUMN "ownerId" SET NOT NULL;
