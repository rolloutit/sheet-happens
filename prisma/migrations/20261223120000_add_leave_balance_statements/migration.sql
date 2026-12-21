-- CreateTable
CREATE TABLE "leave_balance_statements" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "payslip_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "as_of_month" DATE NOT NULL,
    "total_half_days" INTEGER NOT NULL,
    "used_half_days" INTEGER NOT NULL,
    "available_half_days" INTEGER NOT NULL,
    "created_by_member_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "leave_balance_statements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "leave_balance_statements_payslip_id_key" ON "leave_balance_statements"("payslip_id");

-- CreateIndex
CREATE INDEX "leave_balance_statements_member_id_year_as_of_month_idx" ON "leave_balance_statements"("member_id", "year", "as_of_month");

-- AddForeignKey
ALTER TABLE "leave_balance_statements" ADD CONSTRAINT "leave_balance_statements_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_balance_statements" ADD CONSTRAINT "leave_balance_statements_payslip_id_fkey" FOREIGN KEY ("payslip_id") REFERENCES "payslips"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_balance_statements" ADD CONSTRAINT "leave_balance_statements_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
