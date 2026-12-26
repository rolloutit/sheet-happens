-- The papers that end an employment, by mutual agreement or by the employer's notice, as two more
-- kinds of contract document. They are about no pay. Additive: no existing row changes.

-- AlterEnum
ALTER TYPE "document_type" ADD VALUE 'employment_termination_agreement';
ALTER TYPE "document_type" ADD VALUE 'employment_termination_notice';

-- AlterTable
ALTER TABLE "company_profile" ADD COLUMN     "handover_place" TEXT;

-- AlterTable
ALTER TABLE "employee_legal_profiles" ADD COLUMN     "address" TEXT,
ADD COLUMN     "employment_start" DATE,
ADD COLUMN     "job_title" TEXT;

-- AlterTable
ALTER TABLE "contract_documents" ADD COLUMN     "termination" JSONB,
ALTER COLUMN "currency_code" DROP NOT NULL;

-- An amendment and a termination of the same person can fall on the same day.
DROP INDEX "contract_documents_member_id_effective_from_version_key";
CREATE UNIQUE INDEX "contract_documents_member_id_type_effective_from_version_key"
ON "contract_documents"("member_id", "type", "effective_from", "version")
WHERE "project_assignment_id" IS NULL;

-- A document is about an hourly rate on a project, about a monthly salary, or about no pay at all.
ALTER TABLE "contract_documents" DROP CONSTRAINT "contract_documents_one_pay_check";
ALTER TABLE "contract_documents" ADD CONSTRAINT "contract_documents_one_pay_check"
CHECK (
  ("hourly_rate" IS NOT NULL AND "currency_code" IS NOT NULL AND "project_assignment_id" IS NOT NULL AND "base_salary" IS NULL)
  OR ("base_salary" IS NOT NULL AND "currency_code" IS NOT NULL AND "project_assignment_id" IS NULL AND "hourly_rate" IS NULL)
  OR ("base_salary" IS NULL AND "hourly_rate" IS NULL AND "currency_code" IS NULL AND "project_assignment_id" IS NULL)
);
