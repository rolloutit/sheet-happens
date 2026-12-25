# Backup Of Uploaded Files

Date: 2026-12-25 · Status: **planned, nothing is built.** Until step 3 is done, a deployment that keeps its
files in a Railway bucket has no second copy of them.

This repository is public. Bucket names, project ids, keys and the names of people never go into this file.

## The gap

Uploaded files live in the object storage bucket and nowhere else: payslips, contractor invoices, hours
proofs, sick notes, signed contracts, attendance workbooks, report PDFs and pictures. The database only holds
where each file is (`documents`), so **a database backup does not contain them**.

Railway's volume backups cover Postgres. Its [buckets](https://docs.railway.com/storage-buckets) have no
snapshots, no versioning and no object lock (checked 2026-12-25), and a deleted file cannot be brought back.
Only the deletion of a whole bucket can be undone, for 52 hours.

What that means today:

| What happens                                 | Database            | Files                        |
| -------------------------------------------- | ------------------- | ---------------------------- |
| Somebody replaces or deletes the wrong file  | restore from backup | lost                         |
| A bug or a leaked key deletes files          | not affected        | lost                         |
| The bucket is deleted and it is noticed late | not affected        | all lost                     |
| The database is restored to an earlier day   | restored            | those deleted since are lost |
| The Railway project or the account is lost   | lost, see step 4    | all lost                     |

## The plan

A small scheduled job copies the bucket once a day to a bucket at **another provider**, which keeps the
deleted and replaced files for 90 days.

- **What runs it.** [rclone](https://rclone.org/s3/) in a service of its own in the same Railway project, on
  a [cron schedule](https://docs.railway.com/cron-jobs). No change in the app, no migration, and a slow copy
  cannot slow the app down. It also works for a self-hosted install.
- **Reading.** With the bucket's read-only credentials, so the job cannot harm the original files.
- **Writing.** With a key that exists only in this service. The app never gets it, so whoever breaks into the
  app cannot reach the copy.
- **Deletions.** `rclone sync` makes the copy the same as the original, and the target bucket has versioning
  on, so a file that disappears stays there as an older version. A lifecycle rule removes older versions after
  90 days.
- **A brake.** `--max-delete` stops the run when more files are gone than a normal day explains, for example
  because the original bucket is empty or the wrong one is set. Somebody then looks before it goes on.
- **Silence is a failure too.** After a good run the job calls a heartbeat address, which writes an email
  when no call arrives for 26 hours. The call carries no data.

### Why 90 days

The longest-living scheduled database backup on Railway is the monthly one, kept for 89 days. With 90 days for
files, every database backup finds the files it points at.

It is also the upper limit for erasure. Anonymizing a member deletes their sick notes and picture at once
(`src/server/users/anonymize.ts`), and the copy forgets them 90 days later, about when the last monthly
database backup does. Keeping deleted files for longer would need a reason of its own.

### Where the copy goes

| Provider                                                        | Price, excl. VAT                             | Keeps deleted files              | Notes                                         |
| --------------------------------------------------------------- | -------------------------------------------- | -------------------------------- | --------------------------------------------- |
| [Hetzner](https://www.hetzner.com/storage/object-storage/)      | €6.49 a month, 1 TB included                 | versioning, object lock          | EU company, data centers in Germany, Finland  |
| [Cloudflare R2](https://developers.cloudflare.com/r2/pricing/)  | first 10 GB free, then $0.015 per GB a month | no versioning, only bucket locks | US company, storage can be limited to the EU  |
| [Backblaze B2](https://www.backblaze.com/cloud-storage/pricing) | from $6.95 per TB a month                    | versioning, object lock          | US company, has an EU region                  |
| A second Railway bucket                                         | $0.015 per GB a month                        | no                               | same account and provider, so not a real copy |

Prices were read on 2026-12-25. Railway also charges $0.05 per GB for what the service sends out. After the
first full copy that is only the day's new files.

**Recommended: Hetzner.** The files include health data and salaries, so a provider in the EU is the simplest
to account for, and versioning keeps the job to one command. R2 would be nearly free, but there the job has to
move deleted files aside itself (`--backup-dir`).

## Restoring

- **One file:** take the version from the day before with `--s3-version-at` and put it back under the same
  key. Keys are unique per upload, so nothing else is overwritten. If its row is gone from the database as
  well, upload the file again in the app instead.
- **All files:** copy the whole target bucket into a new, empty bucket and point `S3_BUCKET` and its keys at
  it. The database stores the bucket's name with every file (`documents.storage_bucket`,
  `members.avatar_storage_bucket`), so those rows have to be updated too when the name changes.
- **The database to an earlier day:** also bring back the files deleted since that day, as of that day.
- **After any restore, erase again.** Whoever was anonymized since that day is back, with their files.
  Anonymize them again before anybody uses the app.

A backup that was never restored is only a hope, so step 2 is part of the plan and not an extra.

## Steps

- [ ] **1. The copy.** Target bucket with versioning and the 90-day rule, the cron service, the brake, the
      heartbeat. Try it on the dev project first. Check there that the lifecycle rule and `--s3-version-at`
      do what is written above, and whether a bucket policy or object lock can refuse the job's key the final
      deletion of older versions.
- [ ] **2. A restore drill** on the dev project: one deleted file, then the whole bucket into a new one.
      Write the exact commands and the time it took into this file. Repeat once a year.
- [ ] **3. Production,** then remove the "not backed up" notes from `railway-projects.md` and
      `self-hosting.md`, and add the 90 days to what anonymization does not reach in `domain-model.md`.
- [ ] **4. The database, outside Railway.** Its volume backups are in the same project as the database, and
      wiping the volume deletes them. The same service could put a nightly `pg_dump` beside the files.

## To decide before step 1

1. The provider. Recommended: Hetzner.
2. 90 days for deleted files. Recommended: yes, for the reason above.
3. Who gets the heartbeat's email, and which service sends it.
4. The provider becomes a processor of personal data: a data processing agreement, and an entry in the
   company's records, before the first real file is copied.
