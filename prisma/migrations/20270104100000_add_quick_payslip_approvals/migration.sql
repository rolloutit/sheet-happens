-- The gross salary and the split an admin approved of a payslip, which is booked in QUiCK as it stands
-- (docs/quick-integration.md, step 5).

-- AlterTable
ALTER TABLE "quick_sends" ADD COLUMN     "is_own_upload" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "quick_payslip_approvals" (
    "payslip_id" UUID NOT NULL,
    "gross_amount" DECIMAL(14,2) NOT NULL,
    "currency_code" CHAR(3) NOT NULL DEFAULT 'HUF',
    "approved_at" TIMESTAMPTZ(6) NOT NULL,
    "approved_by_member_id" UUID,

    CONSTRAINT "quick_payslip_approvals_pkey" PRIMARY KEY ("payslip_id"),
    CONSTRAINT "quick_payslip_approvals_gross_amount_check" CHECK ("gross_amount" > 0)
);

-- CreateTable
CREATE TABLE "quick_payslip_shares" (
    "payslip_id" UUID NOT NULL,
    "cost_type_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,

    CONSTRAINT "quick_payslip_shares_pkey" PRIMARY KEY ("payslip_id","cost_type_id"),
    CONSTRAINT "quick_payslip_shares_amount_check" CHECK ("amount" > 0)
);

-- CreateIndex
CREATE INDEX "quick_payslip_approvals_approved_by_member_id_idx" ON "quick_payslip_approvals"("approved_by_member_id");

-- CreateIndex
CREATE INDEX "quick_payslip_shares_cost_type_id_idx" ON "quick_payslip_shares"("cost_type_id");

-- AddForeignKey
ALTER TABLE "quick_payslip_approvals" ADD CONSTRAINT "quick_payslip_approvals_payslip_id_fkey" FOREIGN KEY ("payslip_id") REFERENCES "payslips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quick_payslip_approvals" ADD CONSTRAINT "quick_payslip_approvals_approved_by_member_id_fkey" FOREIGN KEY ("approved_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quick_payslip_shares" ADD CONSTRAINT "quick_payslip_shares_payslip_id_fkey" FOREIGN KEY ("payslip_id") REFERENCES "quick_payslip_approvals"("payslip_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quick_payslip_shares" ADD CONSTRAINT "quick_payslip_shares_cost_type_id_fkey" FOREIGN KEY ("cost_type_id") REFERENCES "quick_cost_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
