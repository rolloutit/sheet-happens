-- What the margin report needs besides the rates and salaries: the employer's contribution on top of a
-- gross salary, and one exchange rate a month. Both are entered by an admin.

-- CreateTable
CREATE TABLE "employer_contribution_rates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "valid_from" DATE NOT NULL,
    "percent" DECIMAL(5,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_member_id" UUID NOT NULL,

    CONSTRAINT "employer_contribution_rates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "employer_contribution_rates_month_check" CHECK (EXTRACT(DAY FROM "valid_from") = 1),
    CONSTRAINT "employer_contribution_rates_percent_check" CHECK ("percent" >= 0 AND "percent" <= 100)
);

-- CreateTable
CREATE TABLE "monthly_exchange_rates" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "month" DATE NOT NULL,
    "currency_code" CHAR(3) NOT NULL,
    "huf_rate" DECIMAL(12,4) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "updated_by_member_id" UUID NOT NULL,

    CONSTRAINT "monthly_exchange_rates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "monthly_exchange_rates_month_check" CHECK (EXTRACT(DAY FROM "month") = 1),
    CONSTRAINT "monthly_exchange_rates_rate_check" CHECK ("huf_rate" > 0)
);

-- CreateIndex
CREATE UNIQUE INDEX "employer_contribution_rates_valid_from_key" ON "employer_contribution_rates"("valid_from");

-- CreateIndex
CREATE UNIQUE INDEX "monthly_exchange_rates_month_currency_code_key" ON "monthly_exchange_rates"("month", "currency_code");

-- AddForeignKey
ALTER TABLE "employer_contribution_rates" ADD CONSTRAINT "employer_contribution_rates_created_by_member_id_fkey" FOREIGN KEY ("created_by_member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "monthly_exchange_rates" ADD CONSTRAINT "monthly_exchange_rates_updated_by_member_id_fkey" FOREIGN KEY ("updated_by_member_id") REFERENCES "members"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
