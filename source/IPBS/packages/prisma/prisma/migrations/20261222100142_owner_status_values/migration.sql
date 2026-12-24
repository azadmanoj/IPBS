-- Owner lifecycle statuses requested for multi-owner management.
-- PostgreSQL cannot use a newly added enum value in the same transaction, so the values are added here
-- and used (default / data move) by the following migration. Legacy values PENDING_VERIFICATION and
-- TERMINATED stay in the enum (values cannot be dropped safely) and are treated as deprecated by the application.
ALTER TYPE "OwnerStatus" ADD VALUE IF NOT EXISTS 'DRAFT';
ALTER TYPE "OwnerStatus" ADD VALUE IF NOT EXISTS 'PENDING_APPROVAL';
ALTER TYPE "OwnerStatus" ADD VALUE IF NOT EXISTS 'REJECTED';
ALTER TYPE "OwnerStatus" ADD VALUE IF NOT EXISTS 'INACTIVE';
