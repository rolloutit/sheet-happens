-- Which QUiCK cost type a project's hours are booked on, who a member is there, and where the part of a
-- salary goes that is on no project (docs/quick-integration.md, step 1). Nothing is written to QUiCK.

-- CreateTable
CREATE TABLE "quick_cost_types" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "quick_id" INTEGER,
    "name" VARCHAR(100) NOT NULL,
    "pending_key" VARCHAR(100),
    "missing_since" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "created_by_member_id" UUID,

    CONSTRAINT "quick_cost_types_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "quick_cost_types_pending_check" CHECK (("quick_id" IS NULL) = ("pending_key" IS NOT NULL))
);

-- CreateTable
CREATE TABLE "quick_project_pairings" (
    "project_id" UUID NOT NULL,
    "cost_type_id" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_by_member_id" UUID,

    CONSTRAINT "quick_project_pairings_pkey" PRIMARY KEY ("project_id")
);

-- CreateTable
CREATE TABLE "quick_member_pairings" (
    "member_id" UUID NOT NULL,
    "partner_id" INTEGER,
    "partner_name" TEXT,
    "rest_cost_type_id" UUID,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_by_member_id" UUID,

    CONSTRAINT "quick_member_pairings_pkey" PRIMARY KEY ("member_id"),
    CONSTRAINT "quick_member_pairings_partner_check" CHECK (("partner_id" IS NULL) = ("partner_name" IS NULL))
);

-- CreateTable
CREATE TABLE "quick_settings" (
    "id" VARCHAR(32) NOT NULL DEFAULT 'system',
    "salary_cost_type_id" UUID,
    "internal_cost_type_id" UUID,
    "cost_types_synced_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_by_member_id" UUID,

    CONSTRAINT "quick_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "quick_settings_one_row_check" CHECK ("id" = 'system')
);

-- CreateIndex
CREATE UNIQUE INDEX "quick_cost_types_quick_id_key" ON "quick_cost_types"("quick_id");

-- CreateIndex
CREATE UNIQUE INDEX "quick_cost_types_pending_key_key" ON "quick_cost_types"("pending_key");

-- CreateIndex
CREATE INDEX "quick_project_pairings_cost_type_id_idx" ON "quick_project_pairings"("cost_type_id");

-- CreateIndex
CREATE INDEX "quick_member_pairings_rest_cost_type_id_idx" ON "quick_member_pairings"("rest_cost_type_id");

-- AddForeignKey
ALTER TABLE "quick_cost_types" ADD CONSTRAINT "quick_cost_types_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quick_project_pairings" ADD CONSTRAINT "quick_project_pairings_cost_type_id_fkey" FOREIGN KEY ("cost_type_id") REFERENCES "quick_cost_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quick_project_pairings" ADD CONSTRAINT "quick_project_pairings_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quick_project_pairings" ADD CONSTRAINT "quick_project_pairings_updated_by_member_id_fkey" FOREIGN KEY ("updated_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quick_member_pairings" ADD CONSTRAINT "quick_member_pairings_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "members"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quick_member_pairings" ADD CONSTRAINT "quick_member_pairings_rest_cost_type_id_fkey" FOREIGN KEY ("rest_cost_type_id") REFERENCES "quick_cost_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quick_member_pairings" ADD CONSTRAINT "quick_member_pairings_updated_by_member_id_fkey" FOREIGN KEY ("updated_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quick_settings" ADD CONSTRAINT "quick_settings_internal_cost_type_id_fkey" FOREIGN KEY ("internal_cost_type_id") REFERENCES "quick_cost_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quick_settings" ADD CONSTRAINT "quick_settings_salary_cost_type_id_fkey" FOREIGN KEY ("salary_cost_type_id") REFERENCES "quick_cost_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quick_settings" ADD CONSTRAINT "quick_settings_updated_by_member_id_fkey" FOREIGN KEY ("updated_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
