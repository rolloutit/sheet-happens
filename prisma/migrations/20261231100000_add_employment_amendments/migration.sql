-- Employment contract amendments: the base salary over time, who the employee is on paper, and the
-- amendment as a second kind of contract document. Admin-only data.

-- AlterEnum
ALTER TYPE "document_type" ADD VALUE 'employment_amendment';

-- AlterTable
ALTER TABLE "contract_documents" ADD COLUMN     "base_salary" DECIMAL(14,2),
ADD COLUMN     "previous_base_salary" DECIMAL(14,2),
ALTER COLUMN "hourly_rate" DROP NOT NULL;

-- CreateTable
CREATE TABLE "employee_legal_profiles" (
    "member_id" UUID NOT NULL,
    "legal_name" TEXT,
    "birth_place" TEXT,
    "birth_date" DATE,
    "mother_name" TEXT,
    "social_security_number" VARCHAR(9),
    "tax_identifier" VARCHAR(10),
    "contract_date" DATE,
    "updated_by_member_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "employee_legal_profiles_pkey" PRIMARY KEY ("member_id")
);

-- CreateTable
CREATE TABLE "base_salary_periods" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "member_id" UUID NOT NULL,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "monthly_amount" DECIMAL(14,2) NOT NULL,
    "currency_code" CHAR(3) NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_member_id" UUID NOT NULL,

    CONSTRAINT "base_salary_periods_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "base_salary_periods_member_id_valid_from_key" ON "base_salary_periods"("member_id", "valid_from");

-- AddForeignKey
ALTER TABLE "employee_legal_profiles" ADD CONSTRAINT "employee_legal_profiles_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_legal_profiles" ADD CONSTRAINT "employee_legal_profiles_updated_by_member_id_fkey" FOREIGN KEY ("updated_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "base_salary_periods" ADD CONSTRAINT "base_salary_periods_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "base_salary_periods" ADD CONSTRAINT "base_salary_periods_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- An amendment has no assignment, and a null never collides in the unique index of the orders.
CREATE UNIQUE INDEX "contract_documents_member_id_effective_from_version_key"
ON "contract_documents"("member_id", "effective_from", "version")
WHERE "project_assignment_id" IS NULL;

-- A document is about an hourly rate on a project or about a monthly salary, never both or neither.
ALTER TABLE "contract_documents" ADD CONSTRAINT "contract_documents_one_pay_check"
CHECK (
  ("hourly_rate" IS NOT NULL AND "project_assignment_id" IS NOT NULL AND "base_salary" IS NULL)
  OR ("base_salary" IS NOT NULL AND "project_assignment_id" IS NULL AND "hourly_rate" IS NULL)
);
