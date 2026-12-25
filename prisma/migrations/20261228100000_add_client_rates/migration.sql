-- What the client pays: an hourly rate per person and project, or a fee for the whole project.
-- Admin-only data, separate from the contractor's own rates. Every existing project stays hourly.

-- CreateEnum
CREATE TYPE "project_billing_type" AS ENUM ('hourly', 'fixed_fee');

-- AlterTable
ALTER TABLE "projects" ADD COLUMN "billing_type" "project_billing_type" NOT NULL DEFAULT 'hourly';

-- CreateTable
CREATE TABLE "client_rate_periods" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "project_assignment_id" UUID NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "hourly_rate" DECIMAL(14,2) NOT NULL,
    "currency_code" CHAR(3) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_member_id" UUID NOT NULL,
    "note" TEXT,

    CONSTRAINT "client_rate_periods_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "client_rate_periods_date_order_check" CHECK ("valid_to" IS NULL OR "valid_to" > "valid_from"),
    CONSTRAINT "client_rate_periods_rate_check" CHECK ("hourly_rate" > 0)
);

-- CreateTable
CREATE TABLE "project_fees" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "project_id" UUID NOT NULL,
    "fee_date" DATE NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency_code" CHAR(3) NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_member_id" UUID NOT NULL,

    CONSTRAINT "project_fees_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "project_fees_amount_check" CHECK ("amount" > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "client_rate_periods_project_assignment_id_valid_from_key" ON "client_rate_periods"("project_assignment_id", "valid_from");

-- CreateIndex
CREATE INDEX "project_fees_project_id_fee_date_idx" ON "project_fees"("project_id", "fee_date");

-- AddForeignKey
ALTER TABLE "client_rate_periods" ADD CONSTRAINT "client_rate_periods_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "client_rate_periods" ADD CONSTRAINT "client_rate_periods_project_assignment_id_fkey" FOREIGN KEY ("project_assignment_id") REFERENCES "project_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_fees" ADD CONSTRAINT "project_fees_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_fees" ADD CONSTRAINT "project_fees_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
