# Template: Regulated hemp / CBD store

A compliant, age-restricted hemp store wired to the platform's **`hemp-cannabinoids-us`** rule
pack. The point of this template is the **`.tot/config.json` compliance block** (just a
`ruleProfile`, `minAge`, and display cues) plus **pointer-only starter products** and a **Lab COA
dossier** hook.

## The compliance model (read this first)

- **You declare the profile; the platform owns the rules and the wording.** `ruleProfile:
  "hemp-cannabinoids-us"` selects the reviewed pack checkout evaluates (state eligibility, total-THC
  cap, COA requirement, potency caps). You cannot write, edit, hide, or paraphrase any of it.
- **Regulatory facts are not yours to author.** Total THC, cannabinoid profile, product form, and
  compliance category belong to the Token of Trust catalog and are hydrated by the platform.
- **Starter products are pointer-only (ADR 0048).** Each `variant.catalog_link` carries only
  `item_id`, `accepted_revision_id`, `market`, and `accepted_at`. Never commit `facts`,
  `facts_state`, or `identifiers` — `tot validate` rejects them (`catalog-link-committed-facts`).
  A variant whose pin is unresolved **fails closed at checkout**.
- **You cannot disable the floor.** Removing the age gate for a regulated tenant is rejected.

## What's inside

```text
.tot/config.json                 siteType: commerce + compliance (ruleProfile hemp-cannabinoids-us)
theme.json                       brand tokens (warm, natural palette)
content/chrome.json              nav + footer (no fabricated legal text)
content/home.json                hero → best sellers → tinctures → newsletter
content/catalog/products/*.json  two starter products, pointer-only catalog_link
content/records/lab-coa/*.json   one Lab COA record per starter product (merchant-supplied batch proof)
capabilities.json                cart + age verification + excise all ON (do not turn these off)
scripts.json                     no widgets (sandbox isolation only)
public/                          brand assets
```

## Adapt it to your client

1. Set `tenant` / `scope` in `.tot/config.json` to the store's registered id and use the same id in
   every `mappings[].repo`.
2. **Replace the `REPLACE-WITH-…` pins** in each product's `catalog_link` with the item and revision
   your merchant accepted from the Token of Trust catalog. Do not invent them.
3. Replace each Lab COA record with your real batch report — see
   [`../../recipes/lab-coa-dossier/`](../../recipes/lab-coa-dossier/).
4. Confirm the real `minAge`, shipping text, and purchase limits from the client's obligations.
5. Rebrand `theme.json`, add assets to `public/`, merchandise `content/home.json`.
6. `tot validate`.

## Do not

- Do not set `ageVerification.enabled` or `exciseTax.enabled` to `false`.
- Do not copy THC, cannabinoid, or category attributes into product files or metafields.
- Do not add raw HTML, inline scripts, or `inline`-isolation widgets to this tenant.
- Do not write warning or health-claim copy — the platform renders mandated text.
