# Recipe: Lab COA dossier (hemp & supplements)

**Goal:** a hemp or supplements store shows a verified **Lab Certificate of Analysis (COA)** dossier
on each product page — batch/lot, lab and accreditation, potency, contaminant screening, and a link
to the lab's report — and the platform's COA-related rules can find the proof.

**You will edit:** `content/records/lab-coa/<handle>.json` (one record per batch) and the product
file(s) that reference it in `content/catalog/products/<handle>.json`. Nothing else.

Start from [`templates/regulated-hemp`](../../templates/regulated-hemp/), which ships two worked
examples.

## Steps

1. **Add a COA record** at `content/records/lab-coa/<handle>.json`. The `type` must be `lab-coa`
   and `handle` must match the filename:

   ```json
   {
     "type": "lab-coa",
     "handle": "example-hemp-tincture-batch-001",
     "title": "Example Hemp Tincture — batch EX-T-001",
     "status": "active",
     "visibility": "public",
     "published": true,
     "data": {
       "batch_lot": "EX-T-001",
       "lab": { "name": "Example Analytical Lab", "accreditation": "ISO/IEC 17025" },
       "test_date": "2026-11-15",
       "overall_status": "pass",
       "potency": [{ "analyte": "Total THC", "value": 0.1, "unit": "%" }],
       "contaminants": [{ "category": "heavy_metals", "status": "pass" }],
       "document_ref": "https://coa.example-lab.com/reports/EX-T-001.pdf"
     }
   }
   ```

   Required `data` fields: `batch_lot`, `lab` (`name`, `accreditation`), `test_date`,
   `overall_status` (`pass` | `fail`), `potency[]`, `contaminants[]`, `document_ref`.
   Optional: `sample_id`, `expires_at`, `summary`, `lab.license_number/city/state`.

   - `potency[].unit`: `%`, `mg/g`, `mg/mL`, `mg/unit`, `mg/serving`, `ppm`.
   - `contaminants[].category`: `heavy_metals`, `pesticides`, `residual_solvents`, `microbials`,
     `mycotoxins`, `foreign_matter`, `moisture`, `other`; `status`: `pass`, `fail`,
     `not_detected`, `below_loq`.
   - `document_ref` is the lab's own report: a public `https:` URL (no userinfo, port, or fragment;
     no script/markup extension) or an attested `/_a/<sha256>.pdf` asset.

2. **Reference it from the product** (or one variant) so the dossier renders on that page:

   ```json
   "metaobject_refs": [{ "type": "lab-coa", "handle": "example-hemp-tincture-batch-001" }]
   ```

   Use `variants[].metaobject_refs` when the report covers one variant only.

3. **Run the loop:**
   ```bash
   tot dev        # the "Lab Certificates of Analysis" section appears on the product page
   tot validate   # checks the record, the reference, and integrity
   ```

## What the platform checks (fail-closed)

- A reference to a record that does not exist (dangling) is an error.
- A **public** product may only reference a **public, active, published** COA.
- `overall_status: "pass"` is rejected if any contaminant has `status: "fail"`.
- An `expires_at` earlier than `test_date`, or already past, is rejected — replace the record with
  the new batch's report rather than editing dates.
- The dossier renders nothing when no valid record is referenced; it is never faked.

## What you must NOT do

- Do not copy THC/CBD totals, cannabinoid profile, or compliance category into the product file or
  metafields. Those regulatory facts belong to the catalog and are hydrated by the platform
  (ADR 0048). The COA record is the **merchant's batch proof**, not a regulatory attribute.
- Do not commit `catalog_link.facts` or `catalog_link.identifiers`; keep `catalog_link` pointer-only.
- Do not invent lab names, accreditation, results, or report URLs. Use the lab's real report.
- Do not hide, restyle away, or paraphrase the dossier; do not link a document that is not the
  lab's own.

## Verify

Open a product page in `tot dev`. You should see the batch, lab, potency, contaminant results, and a
report link — rendered by the platform from your record. For the `hemp-cannabinoids-us` profile,
ingestible and inhalable hemp require verified ISO 17025 batch COA documentation at checkout; the
dossier is how that proof is shown to shoppers. For `supplements-us`, declare COA requirements via
the merchant's `compliance/<key>` metafields as the pack documents.

> Backed by Token of Trust [Age Verification](https://tokenoftrust.com/product/) and the
> `hemp-cannabinoids-us` and `supplements-us` compliance rule packs.
