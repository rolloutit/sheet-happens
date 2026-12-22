-- Transferred workdays: a Saturday worked in exchange for a weekday off (docs/domain-model.md).

-- CreateTable
CREATE TABLE "transferred_workdays" (
    "worked_date" DATE NOT NULL,
    "rest_date" DATE NOT NULL,
    "created_by_member_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transferred_workdays_pkey" PRIMARY KEY ("worked_date"),
    CONSTRAINT "transferred_workdays_weekdays_check" CHECK (EXTRACT(ISODOW FROM "worked_date") >= 6 AND EXTRACT(ISODOW FROM "rest_date") <= 5)
);

-- CreateIndex
CREATE UNIQUE INDEX "transferred_workdays_rest_date_key" ON "transferred_workdays"("rest_date");

-- AddForeignKey
ALTER TABLE "transferred_workdays" ADD CONSTRAINT "transferred_workdays_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "members"("id") ON DELETE SET NULL ON UPDATE CASCADE;
