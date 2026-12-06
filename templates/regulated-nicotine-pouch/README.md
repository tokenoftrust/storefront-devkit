# Template: Regulated nicotine pouch store

A compliant, age-restricted oral nicotine pouch store wired to the platform's
**`nicotine-pouch-us`** rule pack. The point of this template is the **`.tot/config.json`
compliance block** and the **pointer-only starter products**.

## The compliance model (read this first)

- **You declare the profile; the platform owns the rules and the wording.** `ruleProfile:
  "nicotine-pouch-us"` selects the reviewed pack checkout evaluates (21+ age gate, flavored-product
  state bans, remote-delivery state bans, PACT handling, FDA warning class, adult signature, per-SKU
  and per-order limits). You only flip flags and pass small parameters.
- **Regulatory facts are not yours to author.** Unit weight, manufacturer, FDA warning class,
  flavor classification, and nicotine content belong to the Token of Trust catalog and are hydrated
  by the platform.
- **Starter products are pointer-only (ADR 0048).** Each `variant.catalog_link` carries only
  `item_id`, `accepted_revision_id`, `market`, and `accepted_at`. Never commit `facts`,
  `facts_state`, or `identifiers` — `tot validate` rejects them (`catalog-link-committed-facts`).
  A variant whose pin is unresolved **fails closed at checkout**.
- **`stateEligibility`, `purchaseLimit`, and `exciseTax` here are display cues.** The platform makes
  the actual ship/no-ship, limit, and tax decisions.
- **You cannot disable the floor.** Removing the age gate or excise for a regulated tenant is
  rejected.

## What's inside

```text
.tot/config.json                 siteType: commerce + compliance (ruleProfile nicotine-pouch-us)
theme.json                       brand tokens (dark, high-contrast)
content/chrome.json              nav + footer (no fabricated legal text)
content/home.json                hero → best sellers → mint → newsletter
content/catalog/products/*.json  two starter products, pointer-only catalog_link
capabilities.json                cart + age verification + excise all ON (do not turn these off)
scripts.json                     no widgets (sandbox isolation only)
public/                          brand assets
```

## Adapt it to your client

1. Set `tenant` / `scope` in `.tot/config.json` to the store's registered id and use the same id in
   every `mappings[].repo`.
2. **Replace the `REPLACE-WITH-…` pins** in each product's `catalog_link` with the item and revision
   your merchant accepted from the Token of Trust catalog. Do not invent them.
3. Set the **real** `minAge`, shipping text, state list, and limits from the client's obligations.
4. Rebrand `theme.json`, add assets to `public/`, merchandise `content/home.json`.
5. `tot validate`.

## Do not

- Do not set `ageVerification.enabled` or `exciseTax.enabled` to `false`.
- Do not copy nicotine, weight, manufacturer, or FDA attributes into product files or metafields.
- Do not add raw HTML, inline scripts, or `inline`-isolation widgets to this tenant.
- Do not write warning copy — the platform renders the mandated text.
