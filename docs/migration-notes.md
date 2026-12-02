# Migration notes

## `20261202100000_authoritative_cadet_category`

Adds the nullable `public.CadetCategory` enum (`SW`, `SD`) and nullable
`User.cadetCategory`, plus an index for category-scoped reporting. Existing
cadets are deliberately left `NULL`; the migration does not infer or backfill
classification data. `wingCategory` remains the separate HIS-SWS/HER-SWS field.

### Rollback

Only after application code no longer reads or writes this field, remove the
index and column, then drop the enum if no other object depends on it:

```sql
DROP INDEX IF EXISTS "public"."User_cadetCategory_idx";
ALTER TABLE "public"."User" DROP COLUMN IF EXISTS "cadetCategory";
DROP TYPE IF EXISTS "public"."CadetCategory";
```

This is review documentation only. No database was changed by creating this
migration file.
