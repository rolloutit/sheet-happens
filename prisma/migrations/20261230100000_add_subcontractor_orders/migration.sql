-- Subcontractor orders: what the documents need to know about the company, the contractor and the
-- project, and the documents themselves. Admin-only data.

-- CreateEnum
CREATE TYPE "contract_document_status" AS ENUM ('draft', 'downloaded', 'signed', 'void');

-- AlterEnum
ALTER TYPE "document_type" ADD VALUE 'subcontractor_order';

-- CreateTable
CREATE TABLE "company_profile" (
    "id" VARCHAR(32) NOT NULL DEFAULT 'system',
    "legal_name" TEXT,
    "seat" TEXT,
    "registration_number" TEXT,
    "tax_number" TEXT,
    "representative_name" TEXT,
    "representative_title_hu" TEXT,
    "representative_title_en" TEXT,
    "contact_name" TEXT,
    "contact_email" TEXT,
    "signing_place" TEXT,
    "updated_by_member_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "company_profile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contractor_profiles" (
    "member_id" UUID NOT NULL,
    "business_name" TEXT,
    "seat" TEXT,
    "registration_number" TEXT,
    "tax_number" TEXT,
    "contact_name" TEXT,
    "contact_email" TEXT,
    "framework_contract_date" DATE,
    "vat_added" BOOLEAN,
    "preferred_language" VARCHAR(2),
    "updated_by_member_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contractor_profiles_pkey" PRIMARY KEY ("member_id")
);

-- CreateTable
CREATE TABLE "project_order_terms" (
    "project_id" UUID NOT NULL,
    "client_name" TEXT,
    "name_hu" TEXT,
    "name_en" TEXT,
    "task_hu" TEXT,
    "task_en" TEXT,
    "services_hu" TEXT,
    "services_en" TEXT,
    "handover_hu" TEXT,
    "handover_en" TEXT,
    "duration_hu" TEXT,
    "duration_en" TEXT,
    "expected_hours_hu" TEXT,
    "expected_hours_en" TEXT,
    "penalty_hu" TEXT,
    "penalty_en" TEXT,
    "other_terms_hu" TEXT,
    "other_terms_en" TEXT,
    "updated_by_member_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "project_order_terms_pkey" PRIMARY KEY ("project_id")
);

-- CreateTable
CREATE TABLE "contract_documents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "type" "document_type" NOT NULL,
    "member_id" UUID NOT NULL,
    "project_assignment_id" UUID,
    "effective_from" DATE NOT NULL,
    "version" INTEGER NOT NULL,
    "reference" TEXT NOT NULL,
    "status" "contract_document_status" NOT NULL DEFAULT 'draft',
    "hourly_rate" DECIMAL(14,2) NOT NULL,
    "currency_code" CHAR(3) NOT NULL,
    "previous_hourly_rate" DECIMAL(14,2),
    "previous_currency_code" CHAR(3),
    "issued_on" DATE NOT NULL,
    "content_hu" JSONB,
    "content_en" JSONB,
    "check_language" VARCHAR(2),
    "revision" INTEGER NOT NULL DEFAULT 1,
    "signed_document_id" UUID,
    "created_by_member_id" UUID NOT NULL,
    "downloaded_at" TIMESTAMPTZ(6),
    "signed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contract_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "contract_documents_signed_document_id_key" ON "contract_documents"("signed_document_id");

-- CreateIndex
CREATE INDEX "contract_documents_member_id_idx" ON "contract_documents"("member_id");

-- CreateIndex
CREATE UNIQUE INDEX "contract_documents_project_assignment_id_effective_from_ver_key" ON "contract_documents"("project_assignment_id", "effective_from", "version");

-- AddForeignKey
ALTER TABLE "company_profile" ADD CONSTRAINT "company_profile_updated_by_member_id_fkey" FOREIGN KEY ("updated_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contractor_profiles" ADD CONSTRAINT "contractor_profiles_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contractor_profiles" ADD CONSTRAINT "contractor_profiles_updated_by_member_id_fkey" FOREIGN KEY ("updated_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_order_terms" ADD CONSTRAINT "project_order_terms_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_order_terms" ADD CONSTRAINT "project_order_terms_updated_by_member_id_fkey" FOREIGN KEY ("updated_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_documents" ADD CONSTRAINT "contract_documents_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_documents" ADD CONSTRAINT "contract_documents_project_assignment_id_fkey" FOREIGN KEY ("project_assignment_id") REFERENCES "project_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_documents" ADD CONSTRAINT "contract_documents_signed_document_id_fkey" FOREIGN KEY ("signed_document_id") REFERENCES "documents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contract_documents" ADD CONSTRAINT "contract_documents_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

