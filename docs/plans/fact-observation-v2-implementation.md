# Fact Observation V2 Implementation

## Status

Drafted after investigating the conflict-heavy `TSM_2024_Q2` filing output.

## Objective

Replace the current `factKey`-centric filing consolidation model with a richer fact-observation model that preserves the distinctions the current pipeline is flattening away.

This plan targets three linked problems:

- `factKey` is too lossy to represent filing-level fact identity
- `factType` is too flat to represent both concept and semantic role
- `value.kind` captures storage shape but not business meaning

The goal is to reduce false conflicts and false merges without weakening auditability.

## Why This Plan Exists

The first consolidator was intentionally narrow and useful:

- derive filing identity
- merge exact duplicates
- surface disagreements
- preserve source lineage

That version succeeded at producing auditable output, but the `TSM_2024_Q2` run exposed a more fundamental modeling issue.

The problem is not primarily that consolidation logic is buggy.

The bigger problem is that the current fact representation does not carry enough dimensions to tell whether two extracted facts are truly the same fact.

When identity is underspecified, the consolidator can only do one of two bad things:

- over-merge distinct facts
- over-conflict facts that should remain separate

## Current V1 Model

Today the consolidator groups facts using a serialized `factKey` built from:

- `factType`
- `metricName`
- `period.label`
- `period.fiscalPeriod`
- `period.fiscalYear`
- `segmentName`
- `accountingBasis`
- `temporalKind`

That design was reasonable for an initial system, but it assumes that those fields are enough to identify one filing-level fact.

The TSM conflict analysis shows that assumption breaks for dense note tables, holdings schedules, and equity statement tables.

## TSM Conflict Analysis Findings

File investigated:

- `data/TSM_2024_Q2.html`

Observed output:

- `acceptedFacts = 1275`
- `candidateFacts = 1921`
- `conflicts = 51`

Recurring conflict families:

- `marketable-securities-carrying-value | carrying value`: `10`
- `marketable-securities-fair-value | fair value`: `9`
- `financial-assets-at-amortized-cost | financial assets at amortized cost`: `3`
- `financial-assets-at-fair-value-through-other-comprehensive-income | financial assets at fair value through other comprehensive income`: `3`
- `financial-assets-at-fair-value-through-profit-or-loss | financial assets at fair value through profit or loss`: `3`

These conflicts fall into a few clear categories.

### Category 1: Same-table header or column interpretation errors

Representative conflict:

- `investment-amount | Investment Amounts Authorized by Investment Commission, MOEA`
- conflicting values: `1,596,000` vs `49,461,079`
- both candidates came from the same table source:
  - packet `packet:table-55987`
  - xpath `/html[1]/body[1]/document[1]/type[1]/sequence[1]/filename[1]/description[1]/text[1]/div[1447]/table[1]`

Source-backed excerpt:

```text
Accumulated Investment in Mainland China as of June 30, 2024
(US$ in Thousands)
Investment Amounts Authorized by Investment Commission, MOEA
(US$ in Thousands)
Upper Limit on Investment
(US$49,461,079 1,596,000 ) (US$119,412,667 3,596,000 ) $2,292,088,923
```

Finding:

- the extractor likely confused adjacent columns or merged header semantics
- this is primarily an extraction problem, not a consolidation identity problem

### Category 2: Cross-table over-grouping due to missing account context

Representative conflict:

- `marketable-securities-fair-value | Fair Value`
- period `June 30, 2024`
- segment `ANZ New Zealand (Int'l) Limited`
- conflicting values: `3,252` vs `4,724`

Candidate A source:

- packet `packet:table-41505`
- xpath `/html[1]/body[1]/document[1]/type[1]/sequence[1]/filename[1]/description[1]/text[1]/div[1252]/table[1]`

Excerpt:

```text
ANZ New Zealand (Int'l) Limited - 〃 - US$3,282 N/A US$3,252
```

The surrounding table header identifies the financial statement account as:

```text
Financial assets at amortized cost
```

Candidate B source:

- packet `packet:table-31861`
- xpath `/html[1]/body[1]/document[1]/type[1]/sequence[1]/filename[1]/description[1]/text[1]/div[1217]/table[1]`

Excerpt:

```text
ANZ New Zealand (Int'l) Limited - 〃 - US$4,724 N/A US$4,724
```

The surrounding table header identifies the financial statement account as:

```text
Financial assets at fair value through other comprehensive income
```

Finding:

- both facts share `metricName`, date, and issuer-like segment text
- but they belong to different financial statement accounts
- the v1 `factKey` does not include that account context
- this is a consolidation identity problem caused by a lossy fact model

### Category 3: Cross-table mixing of real totals with unrelated schedule values

Representative conflict:

- `total-equity | Total equity`
- conflicting values: `3,820,148,205` vs `70,940,676`

Candidate A source:

- packet `packet:table-1557`
- xpath `/html[1]/body[1]/document[1]/type[1]/sequence[1]/filename[1]/description[1]/text[1]/div[96]/table[1]`

Excerpt:

```text
NON-CONTROLLING INTERESTS ...
Total equity 3,820,148,205 ...
TOTAL $5,982,364,014 ...
```

Candidate B source:

- packet `packet:table-13407`
- xpath `/html[1]/body[1]/document[1]/type[1]/sequence[1]/filename[1]/description[1]/text[1]/div[563]/table[1]`

Excerpt:

```text
Employee restricted shares ...
$70,940,676 $69,876,381 $69,895,542
```

Finding:

- candidate A is clearly a real `Total equity` line item
- candidate B appears to be a different equity schedule subtotal or extracted value without a matching metric label nearby
- this is primarily an extraction problem, though richer fact context could also help prevent unsafe grouping

### Category 4: Same-table over-grouping of row-level note schedule entries

Representative conflict:

- `marketable-securities-ending-balance | Ending Balance (Note)`
- segment `TSMC Global`
- candidate count: `19`
- all from packet `packet:table-50675`

Representative source-backed rows:

```text
Sumitomo Mitsui Trust Bank, Limited ... Ending Balance ... US$27,308
General Motors Financial Company, Inc. ... Ending Balance ... US$17,489
Daimler Trucks Finance North America LLC ... Ending Balance ... US$16,514
```

Shared source:

- xpath `/html[1]/body[1]/document[1]/type[1]/sequence[1]/filename[1]/description[1]/text[1]/div[1296]/table[1]`

Finding:

- these are clearly different row-level facts in the same note table
- the v1 model keeps `segmentName = TSMC Global`
- but loses the counterparty / issuer row identity
- the consolidator then groups all of them into one false conflict bucket
- this is the clearest demonstration that the fact model needs more explicit dimensions

## Core Diagnosis

The v1 representation mixes three separate concerns into fields that are too coarse:

- concept identity
- measurement semantics
- reporting context

That leads to these failure modes:

1. `factType` tries to represent both concept and semantic role in one flat string
2. `segmentName` is overloaded as a generic contextual label even when the real distinguishing dimension is counterparty, issuer, holder, account, or row label
3. `value.kind` tells us how a value is encoded, but not what the value means
4. `factKey` serializes an underspecified set of fields and becomes a false identity surrogate

## V2 Direction

The next version should model facts as structured observations rather than as packet facts with a derived string key.

The key idea:

- a fact should carry explicit context dimensions
- grouping should compare those structured dimensions
- string keys should become implementation details, not the domain model

## V2 Suggested Schema

Recommended shape:

```ts
type FactObservation = {
  readonly observationId: string
  readonly concept: FactConcept
  readonly measure: FactMeasure
  readonly context: FactContext
  readonly provenance: FactProvenance
  readonly confidence: number
}
```

```ts
type FactConcept = {
  readonly canonicalName: string
  readonly taxonomyName: string | null
  readonly rawMetricName: string
}
```

```ts
type FactMeasure =
  | {
      readonly kind: "monetary"
      readonly amount: string
      readonly currency: string | null
      readonly scale: FactScale | null
      readonly semantics:
        | "balance"
        | "carrying-value"
        | "fair-value"
        | "ending-balance"
        | "guidance-range"
        | "subtotal"
        | "other"
    }
  | {
      readonly kind: "numeric"
      readonly value: string
      readonly unit: string | null
      readonly scale: FactScale | null
      readonly semantics:
        | "count"
        | "share-count"
        | "ownership"
        | "subtotal"
        | "other"
    }
  | {
      readonly kind: "percentage"
      readonly value: string
      readonly semantics:
        | "margin"
        | "growth-rate"
        | "ownership"
        | "other"
    }
  | {
      readonly kind: "text"
      readonly value: string
      readonly semantics:
        | "range"
        | "narrative-value"
        | "other"
    }
```

```ts
type FactContext = {
  readonly period: FactPeriod | null
  readonly reportingEntity: string | null
  readonly financialStatementAccount: string | null
  readonly counterparty: string | null
  readonly instrumentName: string | null
  readonly holderName: string | null
  readonly noteTopic: string | null
  readonly statementSection: string | null
  readonly rowLabel: string | null
  readonly columnLabel: string | null
  readonly tableId: string | null
  readonly accountingBasis: AccountingBasis
  readonly temporalKind: TemporalKind
}
```

```ts
type FactProvenance = {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly evidenceBlockIds: ReadonlyArray<string>
  readonly sources: ReadonlyArray<SourceReference>
}
```

## Why This Schema Is Better

### 1. It replaces stringly identity with explicit dimensions

Instead of pretending one `factKey` string is the fact, we model the fact directly.

### 2. It separates concept from measurement semantics

Example:

- v1: `marketable-securities-fair-value`
- v2:
  - `concept.canonicalName = "marketable-security"`
  - `measure.semantics = "fair-value"`

This avoids encoding every concept-measure combination into one taxonomy string.

### 3. It distinguishes storage shape from business meaning

Current `value.kind` answers:

- is this stored as money, number, percent, or text?

But it does not answer:

- is this a balance?
- a carrying value?
- a guidance range?
- a row subtotal?

The proposed `measure.semantics` field fixes that.

### 4. It gives the consolidator the fields it needs to avoid false conflicts

The ANZ example should not group if the two facts differ by:

- `financialStatementAccount`

The TSMC Global note-table example should not group if the two facts differ by:

- `counterparty`
- `instrumentName`
- `rowLabel`

## Identity Strategy In V2

`factKey` should not disappear entirely, but it should be demoted.

Recommended v2 role for keys:

- use keys as internal cache/index helpers
- derive them from structured fields only after the relevant concept family is known
- never treat the key string itself as the domain truth

That means grouping should become a concept-family-specific rule set, not one universal serializer.

## Grouping Strategy In V2

Different fact families need different identity dimensions.

Examples:

### Filing totals and headline line items

Group by:

- `concept.canonicalName`
- `period`
- `accountingBasis`
- `temporalKind`

### Security holdings and fair/carrying values

Group by:

- `concept.canonicalName`
- `measure.semantics`
- `period`
- `financialStatementAccount`
- `counterparty` or `instrumentName`
- `holderName`

### Note schedule row-level balances

Group by:

- `concept.canonicalName`
- `measure.semantics`
- `reportingEntity`
- `counterparty`
- `rowLabel`
- `columnLabel`
- `period` when present

### Guidance facts

Group by:

- `concept.canonicalName`
- `period`
- `accountingBasis`
- `temporalKind = guidance`

## Proposed Migration Strategy

This should be done incrementally rather than as a full rewrite.

### Phase 0: Define the semantic mapping boundary

Before changing grouping, define how current v1 facts map into v2 concepts.

Add an explicit mapping layer for:

- `factType -> concept.canonicalName`
- `factType` and `metricName -> measure.semantics`
- `factType -> concept family`

Goal:

- make grouping rules explicit instead of leaving concept family logic implicit inside `factType`
- keep the first v2 grouping pass deterministic and reviewable

### Phase 1: Enrich extracted facts with the highest-value missing context

Add optional fields to the current extraction output, but start with the fields that directly address the TSM conflict families:

- `financialStatementAccount`
- `counterparty`
- `rowLabel`
- `columnLabel`
- `noteTopic`

Goal:

- reduce false conflicts quickly without replacing every type at once
- avoid expanding the extractor contract faster than the prompts and post-processing can support

Notes:

- defer `instrumentName` and `holderName` until there is a proven extraction path for them
- derive `tableId` from provenance when possible instead of asking the extractor to emit it as a first-class field

### Phase 2: Introduce structured observation types alongside v1

Add:

- `FactObservation`
- `FactConcept`
- `FactMeasure`
- `FactContext`
- `FactProvenance`

Goal:

- let consolidator v2 operate on structured facts while keeping existing outputs available during migration

Compatibility requirement:

- keep `ExtractedFact` as the stable external pipeline shape during migration
- add an adapter so consolidator v2 can consume `FactObservation` while current outputs still expose v1-compatible fields where needed
- document how `factId`, generated grouping keys, and conflict ids are derived during the mixed v1/v2 period

### Phase 3: Replace universal grouping with family-specific grouping

Implement grouping policies by concept family.

Examples:

- headline financial statements
- securities holdings schedules
- note rollforwards
- guidance facts

Goal:

- stop using one universal `factKey` serializer as the main identity algorithm

### Phase 4: Tighten extraction on dense tables

Use the TSM findings to improve extraction of:

- merged headers
- adjacent numeric columns
- row label vs subtotal confusion
- note schedule row identity

Goal:

- reduce same-table false conflicts like the `Investment Amounts Authorized by Investment Commission, MOEA` example

### Phase 5: Deprecate v1-only fields as primary identity

After v2 is stable:

- keep `factType` for compatibility if useful
- keep `value.kind` for storage shape
- stop using either field alone as core semantic identity
- treat `factKey` as a generated helper rather than a first-class model field

## Recommended File-Level Changes

Likely touchpoints:

- add `src/filing-pipeline/fact-observation-schema.ts`
- update `src/filing-pipeline/fact-schema.ts`
- update extractor contracts and prompt examples
- update `src/filing-pipeline/evidence-extractor.ts`
- add grouping policy helpers in the consolidator layer
- update consolidated filing schema to expose richer fact structure
- add source-backed snippet fixtures for extractor and consolidator tests

Suggested test fixture layout:

- `src/filing-pipeline/tests/fixtures/fact-observation-v2/*.json`
- each fixture should contain the minimal HTML snippet, packet shape, expected extracted facts, and expected grouping outcome

## Testing Plan

### 1. Source-backed snippet regression tests

Use the source HTML snippets already captured in this document as minimal fixtures.

Each regression should test the narrowest failing layer first:

- extractor snippet tests for header interpretation, row identity, and context field population
- consolidator snippet tests for grouping and conflict behavior using small sets of prebuilt facts
- full-filing runs only as periodic validation, not as the main regression harness

Add fixture-based tests that prove:

- ANZ values from different financial statement accounts do not group together
- TSMC Global note schedule rows remain distinct by counterparty
- `Total equity` does not absorb unrelated equity schedule values
- same-table MOEA values are either disambiguated correctly or preserved as extraction-level ambiguity

Fixture design rules:

- store the exact source-backed HTML excerpt or the smallest valid table fragment that reproduces the bug
- keep one assertion focus per fixture so failures localize cleanly
- preserve source metadata needed for provenance and deterministic ordering

### 2. Schema tests

Verify:

- structured observations can still preserve current provenance fields
- `measure.semantics` and `context` are populated deterministically
- v1-to-v2 adapters preserve stable ids and compatibility fields where required

### 3. Consolidator tests

Verify:

- grouping policies vary by concept family
- ambiguous facts remain conflicts rather than silent merges
- facts that differ only in newly added context fields split when they should and still merge when those fields match

### Migration Derivation Contract

During the incremental migration, the v1 and v2 identifiers have different jobs and should remain mechanically related in a narrow, testable way.

- `ExtractedFact.factId` remains the source-level packet fact identifier
- `FactObservation.observationId` is a direct copy of `ExtractedFact.factId`
- `ConsolidatedFact.observation` is derived from the selected merged `fact`, so `observation.observationId === fact.factId`
- `factKey` remains a generated helper string built from the semantic mapping table's `identityFields`; it is not the observation's primary identifier
- `FactConflict.factKey` is the same grouping key used to place candidates into the conflict bucket
- `FactConflict.conflictId` is derived from two inputs only:
  - the grouped `factKey`
  - the ordered `candidateFactIds` after consolidator ranking has sorted the candidates deterministically
- `candidateObservations` are index-aligned with their source fact arrays during migration:
  - `conflict.candidateObservations[i].observationId === conflict.candidates[i].factId`
  - `consolidated.candidateObservations[i].observationId === consolidated.candidateFacts[i].factId`

Guardrails:

- changing semantic mapping `identityFields` is allowed to change `factKey` grouping behavior, but should be treated as an explicit migration decision
- changing candidate ranking can change `conflictId`, because candidate ordering is part of the hashed conflict identity
- adding richer observation identity later should not silently repurpose `factKey`; it should remain a compatibility helper until the v1 path is retired

### 4. Limited end-to-end validation

Run a small number of full filing checks only after snippet tests pass.

Verify:

- the TSM filing no longer produces the known false conflict clusters
- at least one previously clean filing does not regress into over-splitting

## Risks And Guardrails

### Risk 1: Adding too much schema complexity too early

Guardrail:

- phase in optional fields first
- only promote fields to required when extraction quality supports them

### Risk 2: Replacing one brittle taxonomy with another

Guardrail:

- keep concept and measure separate
- avoid exploding `factType` into hundreds of combined strings

### Risk 3: Breaking current auditability

Guardrail:

- keep provenance unchanged
- keep every v2 observation traceable to packet and source references

### Risk 4: Treating all conflicts as consolidation bugs

Guardrail:

- explicitly separate extraction errors from identity-model errors
- track both during implementation

### Risk 5: Fixing TSM by over-splitting facts everywhere

Guardrail:

- pair every TSM-derived snippet regression with at least one control case that should still merge cleanly
- keep a small clean-filing validation set in end-to-end checks

## Minimal Useful First Version

The smallest useful v2 step is:

1. define the initial `factType -> concept family` and `measure.semantics` mapping
2. add optional contextual fields to extracted facts for `financialStatementAccount`, `counterparty`, `rowLabel`, and `columnLabel`
3. include those fields in grouping for the affected fact families
4. add snippet-based TSM regressions for cross-table and note-table over-grouping

That would address the highest-value problem without requiring a full schema migration in one pass.

## Success Criterion

This plan is successful when a filing like `TSM_2024_Q2.html` no longer produces large conflict clusters that are actually distinct row-level facts or distinct account-level facts.

In practical terms, success means:

- facts from different financial statement accounts no longer collide by default
- note schedule rows are distinguishable by counterparty or row identity
- `factType`, `value.kind`, and `factKey` are no longer carrying more semantic weight than they can reliably support
- lineage remains as strong as it is today
- the core regressions can be reproduced and diagnosed from snippet fixtures without rerunning the full filing pipeline
