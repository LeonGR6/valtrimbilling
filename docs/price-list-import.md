# Price list import (Import from documents)

Plans & Options and Plan Pricing have an **Import from documents** button (Admin and Project Management). It turns a Job's
pricing documents into its Plans, Options and prices: proposals, builder Excel sheets, contracts,
exhibits, option lists and scans. Nothing reaches the catalog until a person reviews and applies it.

## Flow

1. **Upload** PDFs, `.xlsx`/`.xlsm`, `.csv` or images (up to 20 files, 25 MB each) to the private
   bucket `price-list-documents/{job_id}/{import_id}/`. Old `.xls` files must be saved as `.xlsx`.
2. **Read** (`price-list-read` Edge Function):
   - Code first. A sheet already in the Valtrim layout (header row with Plan, OPT #, Description,
     Plan name, Price, Hardware) is read exactly, with no AI. When every file is like that, no AI is
     called. The "Model SubContract Download" builders export (one file per trade) is read by code too:
     the hardware file's amounts go to the Plan's hardware price and are added to the same Option of
     the trim file. Other layouts get a reader in `priceListCodeReader.ts` as samples come in.
   - An **Options Addendum** PDF (Tri Pointe: one line per Option and Plan, dozens of pages) is read
     by code from the position of its text (`priceListAddendumReader.ts`), whole or not at all: if a
     line does not fit its columns, the file goes to the AI. It is never sent with the other files;
     the AI is told it was read, and its prices win over the AI's. Two prints of a cost code: the
     newest counts. Two cost codes: their amounts are added, with a warning.
   - Otherwise every file goes to Gemini (`GEMINI_API_KEY`, model `PRICE_LIST_GEMINI_MODEL`,
     default `gemini-pro-latest`), with the instructions in `priceListPrompt.ts`. PDFs and scans go
     as documents and images; Excel goes sheet by sheet with values and formulas. Rows the code
     could read are compared with the AI's.
   - One answer of the AI has a limit (65,536 tokens, thinking included), so an Option is written
     once for all its Plans ("1A, 1B", "1*" every elevation of Plan 1, "*" every Plan) and
     `priceListPlans.ts` gives it to each elevation, from the Plan lines read and the Job's own Plans.
   - **Paste JSON** runs the same checks on a JSON from running the instructions by hand.
   The function answers 202 at once and reads in the background (a request is cut at 150 seconds and
   the AI can take longer); the page follows the status of the import row.
3. **Code checks** (`priceListCheck.ts`, `priceListSources.ts`) on every row, AI or not: price is a
   number with a source, Plan line for every Option, no repeats, elevations with another Plan's
   price or swapped digits, Options missing on some elevations or on most Plans, hardware against
   the Job's Billing Setup, and each price looked for in the file, sheet!row or page the row names
   (a sum of two amounts of the row counts). Scans say "check by eye". Draw percentages in "Draws" columns are read by code too.
   A list that only brings Options is fine when the Job already has the Plans: their prices stay as
   they are. A $0 Option is left out unless the Job charges for it now (leaving it out would keep
   the old price), and an Option the Job charges for that the documents do not mention is a finding.
4. **Review**: rows next to the Job's current prices (New / Changes / Same), findings and questions,
   billing terms, what the reader left out, and what the Job has that the documents do not mention.
   Rows with errors are left out and cannot be included.
   The list opens on the changes and has one entry per Option, with a line for each price and the
   Plans that have it (`priceListReviewLines.ts`); pressing a Plan leaves its price out.
   **Download Excel** (here, in Earlier reads and in New job from documents) saves the read to compare
   it with the documents: *Price list* (every row, next to the Job's price), *By Plan* (one line per
   Option, one column per Plan) and *Left out*. The first columns of *Price list* are the Valtrim
   layout, so a corrected file can be uploaded and is read by code.
5. **Apply**: `valtrim.apply_price_list_import(import_id, excluded, dry_run)` saves the stored read
   (never rows sent by the browser) in one transaction through `apply_plan_option_changes` and
   `set_job_prices`. Plans are matched by code, Options by OPT # (by description when the Plan has
   several with that OPT #). Nothing is deleted; Plan names are only filled in where the Plan had
   none.

## A new Job from its documents

**Jobs → New job from documents** (from the list of Builders or from one Builder) skips typing the Job first:

1. The files are uploaded to `new/{import_id}/` and read with `job_id: null`. The read stays as a draft
   without a Job, so closing the window loses nothing: it is listed under "Drafts without a Job".
2. `priceListJobFacts.ts` takes what the files say about the Job (`result.job_facts`): builder, community,
   project and contract numbers, dates, jobsite address and superintendent. Labelled Excel headers
   ("Project:", "Subcontract:") are read by code; the AI adds what has no label, and only values
   printed in a file fill the form.
3. The Job form opens filled in, with what was found, what is missing (the list shrinks as it is
   filled) and where the documents and the Builder's billing setup do not agree (draws, retention,
   hardware). When the documents do not name the Builder, the one whose Jobs already use the same
   OPT #s is suggested, and says why. A Job with that community is offered instead of a second one.
   **Edit setup** opens the Builder's setup over the form (nothing typed is lost) and offers the
   documents' figures ("Use these values"); the person chooses the event of each Draw.
4. **Create job and review prices** saves the Job, ties the read to it
   (`valtrim.attach_price_list_import`) and opens the usual review. Prices are saved only on Apply.

Job#, Supervisor and the confirmation of the billing setup always come from a person.

## Job settings (`valtrim.price_list_settings`)

Plan renames (applied by code on every read), whether $0 Options are kept, and notes the AI follows
(Plans folded together, amounts split out as their own Option, finish variations).

## Local test (Docker)

```bash
cd apps/backend && npx supabase start && npx supabase migration up --local --include-all
npx supabase functions serve   # picks up new functions; reads supabase/functions/.env
```

Put `GEMINI_API_KEY=...` in `apps/backend/supabase/functions/.env` (git-ignored) to try the AI path;
without it, layouts the code does not know fail with a message and Paste JSON still works. The
frontend runs against the local stack with `npm run dev -- --mode dockerlocal`.
