-- CreateIndex
CREATE INDEX "AdjustmentRequest_exceptionId_idx" ON "AdjustmentRequest"("exceptionId");

-- CreateIndex
CREATE INDEX "Booking_agentUserId_idx" ON "Booking"("agentUserId");

-- CreateIndex
CREATE INDEX "Booking_couponId_idx" ON "Booking"("couponId");

-- CreateIndex
CREATE INDEX "Coupon_ownerId_idx" ON "Coupon"("ownerId");

-- CreateIndex
CREATE INDEX "Expense_categoryId_idx" ON "Expense"("categoryId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_paymentId_idx" ON "FinancialTransaction"("paymentId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_refundId_idx" ON "FinancialTransaction"("refundId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_settlementId_idx" ON "FinancialTransaction"("settlementId");

-- CreateIndex
CREATE INDEX "FinancialTransaction_expenseId_idx" ON "FinancialTransaction"("expenseId");

-- CreateIndex
CREATE INDEX "OtpCode_userId_idx" ON "OtpCode"("userId");

-- CreateIndex
CREATE INDEX "OwnerLedger_transactionId_idx" ON "OwnerLedger"("transactionId");

-- CreateIndex
CREATE INDEX "OwnerStaff_roleId_idx" ON "OwnerStaff"("roleId");

-- CreateIndex
CREATE INDEX "Passenger_tripSeatId_idx" ON "Passenger"("tripSeatId");

-- CreateIndex
CREATE INDEX "RefundRequest_paymentId_idx" ON "RefundRequest"("paymentId");

-- CreateIndex
CREATE INDEX "TripSeat_busSeatId_idx" ON "TripSeat"("busSeatId");


-- A GLOBAL configuration row has no scope id; NULLs are distinct in the existing unique index, so two concurrent writers could create
-- two GLOBAL rows for the same key and effective date. This partial index closes that gap (existing data satisfies it).
CREATE UNIQUE INDEX "PlatformConfiguration_global_key_effective_uniq" ON "PlatformConfiguration"("key", "scopeType", "effectiveFrom") WHERE "scopeId" IS NULL;
