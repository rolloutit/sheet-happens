# Reading scanned files and photos (OCR)

Decided and built 2026-12-24, step 1 of 2 (§6). It continues `universal-search.md` §6. Before it, a photo
and a scanned PDF were found by person, month and file name only.

## 1. What it is for

| File                                  | Can be a picture? | What OCR adds to the search                            |
| ------------------------------------- | ----------------- | ------------------------------------------------------ |
| Sick note (PDF, PNG, JPEG)            | often, a photo    | the doctor, the practice, the printed reason           |
| Contractor invoice, hours proof (PDF) | if it was scanned | everything a normal PDF gives: items, amounts, numbers |
| Payslip (PDF)                         | not expected      | the same as a normal payslip, with fewer numbers (§4)  |

**What it does not do.** No field is filled in from a picture and no sick note is checked by it. Apart from
the search, only the admin's invoice review uses it: `getInvoiceChecksForAdmin` reads a scanned contractor
invoice again, because the stored words have lost their order (`domain-model.md`). It reads it as a `form`
first, because the usual way can lose one of two parties that stand side by side, and the usual way only
when something is still missing. Tesseract is made for print, so handwriting and stamps will mostly stay
unread, and many sick notes are partly handwritten.

**How much there is to read is not known yet.** After the next release `/admin/system` shows how many files
stay without text. That number decides about step 2.

## 2. What was measured

Tesseract 5.3.0 from Debian bookworm, the base of our image, with Hungarian and English, one CPU core.
One invented Hungarian sick note, 67 different words of three letters or more. The "photos" were made
from it: perspective, shadow, blur, noise and JPEG compression. **They are not real photos**, so the
order of the results says more than the exact numbers.

| Input                                     | Words found | Time      | Memory |
| ----------------------------------------- | ----------- | --------- | ------ |
| Scan, 300 dpi, also sideways, upside down | 67          | 1.4–1.5 s | 180 MB |
| Scan, 100 dpi                             | 66          | 0.8 s     | 90 MB  |
| Good photo, 12 megapixels                 | 67          | 2.6 s     | 220 MB |
| Poor photo, tilted 7°, as it is           | 11          | 1.9 s     | 250 MB |
| The same, straightened                    | 32          |           |        |
| The same, straightened, read in two ways  | 58          |           |        |
| Scanned PDF, 3 pages, turned into images  |             | 1.8 s     | 35 MB  |

What follows from it:

- **Straightening matters most.** A person reads the poor photo without effort; Tesseract cannot.
- **Reading a hard picture several times pays off.** We store a set of words, so the results of several
  readings simply add up. No single setting was best for every photo.
- **Evening out the shadows made most results worse.** It is left out.
- **Words Tesseract is unsure of are dropped** (confidence under 50). On the poor photo that removed 35 of
  45 false words and 3 of 58 right ones.
- **A size limit is a must.** An 800 KB PNG of 16000×16000 pixels took 2.1 GB of memory. Production has
  3 GB, the dev environment 2 GB.

## 3. How it works

The background job, its queue, the retries and the table stayed as they were, with no migration. Only the
step that turns a file into text changed (`src/server/search/files`):

1. A PDF is read as before. A page with fewer than 50 letters of its own counts as a scan, whatever stamp the
   scanner has put on it, and `pdftoppm` turns it into a grey picture. A photo is taken as it is.
2. Tesseract reads each picture (`ocr.ts`), whichever way up it is. Words it is unsure of are dropped.
3. Masking (§4), folding and storing, together with the words the PDF had itself.

**Limits.** 60 megapixels per picture, checked in its header before anything unpacks it; 10 scanned pages per
file; 30 seconds per program and 2 minutes per file; 1.5 GB of memory per program (Linux only); one file at a
time, on one core and at low priority. An upload never waits, but a fresh file can wait behind a long scan
for up to 2 minutes.

**Isolation.** `pdftoppm` and Tesseract are programs of their own, started for one picture and with none of
the app's secrets. A crafted picture that crashes one costs that program and not the app. Pictures travel
through pipes and are not written to disk.

**What could not be read.** If one page of several fails, the words of the others are stored, with the code
`ocr` on the row. If nothing could be read, the file is `FAILED` and tried again like any other. A picture
over the limit is `NO_TEXT` with the code `too_large`.

**When it is missing.** Without the programs, as on most developer machines, a picture is stored as `NO_TEXT`
with the code `ocr_unavailable`, and is read once they are there. `OCR_DISABLED=true` does the same on
purpose. `/admin/system` shows whether pictures can be read. For local use: `brew install tesseract
tesseract-lang poppler`.

**Files already uploaded** are read again by themselves: `EXTRACTOR_VERSION` went up by one.

## 4. Privacy

- **Nothing leaves our server.** Sick notes are health data. No cloud OCR and no AI service.
- **The masking of PDFs is not enough here.** It recognizes a TAJ number by its check digit, and one misread
  digit breaks that: `128 456 788` would have been stored as it is, and in the trial Tesseract did read
  `123-456 7gg`. So from a picture of a **payslip or a sick note no word with a digit in it is stored**.
- **A sick note keeps no number at all, from a PDF either.** Many scanners put a text of their own reading
  under the picture, with the same mistakes. Its row has the dates already. A payslip that is a real PDF
  keeps its amounts, and invoices and hours proofs keep every number.
- **Who finds what does not change.** `findInFiles` stays the only reader: an admin finds everything, a
  member strictly their own. A test covers a photographed sick note.
- **More health data is searchable.** The printed reason on a photographed sick note can be found by
  admins, as it already can from a PDF. The search still never shows it: the row says only that
  the word is in the file.
- Deletion and anonymization remove the words exactly as today.

## 5. What was added

`tesseract-ocr`, `tesseract-ocr-hun` and `poppler-utils`, about 115 MB in the image, from Debian. No npm
package: the plan had `sharp` as well, but Tesseract turned out to need no help with a good photo.

Looked at and not chosen:

- **`tesseract.js`**: the same engine as WebAssembly, with no system package. It would still need something
  to turn PDF pages into pictures. Not measured.
- **Neural OCR (PaddleOCR and the like)**: expected to be better on photos, but it brings a second runtime
  and large models. Worth another look if real photos turn out badly.
- **A separate OCR service**: isolates more, but is one more thing to run for a few files a month.

## 6. Delivery

1. **Scans and good photos.** Built.
2. **Hard photos.** Straightening, and reading them in more than one layout. The trial straightened with
   ImageMagick; the app would rather do it with `sharp`, so it has to be **measured again, on a few real
   photos**. Decide once production shows how many files stay without text.

**Tests.** `pnpm test:ocr` reads scans and photos for real; it needs the programs and runs in CI. `pnpm test`
covers the limits, the masking of misread numbers and the system check; `pnpm test:db` that nobody finds
somebody else's photographed note, and that a file is read once the programs are there.

## 7. Decisions

Agreed 2026-12-24:

1. The packages go into the image.
2. Photographed sick notes are read too, with every number dropped.
3. Step 1 now, step 2 after counting.
