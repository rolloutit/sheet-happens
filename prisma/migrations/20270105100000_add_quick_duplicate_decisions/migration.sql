-- What an admin decided about an item in QUiCK that may be the invoice to be sent
-- (docs/quick-integration.md, "Looking for duplicates").

-- AlterTable
ALTER TABLE "quick_sends" ADD COLUMN     "confirmed_expense_id" INTEGER,
ADD COLUMN     "other_expense_ids" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
ADD COLUMN     "suspect_expense_id" INTEGER;
