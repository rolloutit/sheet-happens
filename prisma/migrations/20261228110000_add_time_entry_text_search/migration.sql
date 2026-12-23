-- Search over everyone's time entry descriptions (docs/universal-search.md §5).

-- CreateExtension
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- `foldForSearch` (src/lib/text-search.ts) in SQL: decomposed, without accents, lower-cased. The two
-- have to agree, which `pnpm test:db` checks. The ranges are the Latin and Greek part of
-- Unicode's `Diacritic` property, and the named collation makes the result independent of the
-- database's own locale, as an indexed expression has to be.
CREATE FUNCTION "fold_text"("value" TEXT) RETURNS TEXT
  LANGUAGE SQL IMMUTABLE STRICT PARALLEL SAFE
  RETURN lower(
    regexp_replace(
      normalize("value", NFD),
      '[\u005E\u0060\u00A8\u00AF\u00B4\u00B7\u00B8\u02B0-\u034E\u0350-\u0357\u035D-\u0362]',
      '',
      'g'
    ) COLLATE "pg_c_utf8"
  );

-- CreateIndex
CREATE INDEX "time_entries_folded_description_idx"
  ON "time_entries" USING GIN (fold_text("description") gin_trgm_ops)
  WHERE "deleted_at" IS NULL;

-- Few entries have one. Without an index of its own, looking here too would scan the whole table.
-- CreateIndex
CREATE INDEX "time_entries_folded_admin_modification_reason_idx"
  ON "time_entries" USING GIN (fold_text("admin_modification_reason") gin_trgm_ops)
  WHERE "deleted_at" IS NULL AND "admin_modification_reason" IS NOT NULL;
