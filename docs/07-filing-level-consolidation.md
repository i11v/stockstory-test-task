# Filing-Level Consolidation

## Problem Statement

The pipeline now has a strong packet-level extraction path:

- semantic projection from raw filing HTML into a lineage-rich `SemanticDocument`
- classifier-based local evidence scoring
- deterministic reconciliation into bounded `evidencePackets`
- packet-level extraction into structured `ExtractedFact` records

But the pipeline still stops at packet-scoped candidate facts.

That leaves an important gap against the assignment:

- there is no final filing-level JSON artifact
- there is no filing identity beyond `fileName`
- there is no company identity suitable for uniqueness across filings
- there is no document-level deduplication or conflict surfacing
- there is no final assembly point for future narrative outputs like management quotes

The next stage has to turn packet-level candidates into one auditable filing result.

## Why This Stage Exists

The extractor solved a narrower problem than final output.

It decided:

- what facts can be grounded in one evidence packet
- what provenance each fact keeps back to packet blocks and source lineage
- what confidence each packet-scoped fact should carry

The next missing step is not more extraction.

The next missing step is filing-level adjudication and output assembly.

Without this stage, the pipeline can produce structured candidates, but it still cannot produce the final submission artifact the assignment asks for.

## Current State

The codebase now has:

- `PipelineSuccess` with `document`, `blockClassifications`, `evidencePackets`, `packetExtractions`, `facts`, and `usage`
- `ExtractedFact` records with packet provenance, source references, and confidence
- deterministic packet-local source derivation from lineage offsets and XPaths
- packet-level fallback handling and packet-level usage accounting

What it does not yet have:

- a filing-level result schema
- stable filing identity beyond `fileName`
- stable company identity suitable for uniqueness across filings
- document-level deduplication across packets
- explicit conflict reporting for contradictory candidates
- a final output writer that emits one JSON artifact per filing

## Why Filing-Level Consolidation Is The Right Next Unit

The extractor already established the correct lower-level granularity.

Each `ExtractedFact` is:

- small and auditable
- grounded in packet-local evidence
- explicit about confidence and provenance
- suitable for deterministic post-processing

That makes filing-level consolidation the correct next unit.

Not another LLM extraction pass.

Not direct output from packet candidates with no adjudication.

Not cross-filing reasoning.

## Design Goal

Build a deterministic filing-level consolidator that turns packet-scoped candidate facts into one final filing object with stable identity, accepted facts, surfaced conflicts, and preserved auditability.

The consolidator is not another extractor.

Its job is to:

- derive filing and company identity
- merge exact duplicates across packets
- group candidate facts into filing-level fact buckets
- choose obvious winners when one candidate is clearly stronger
- surface unresolved conflicts instead of hiding them
- produce a final JSON schema that is easy to inspect and evaluate

## Design Principles

### Keep the consolidator deterministic

- The consolidator should not call the LLM.
- All behavior should be rule-based and reproducible.
- This keeps cost flat, improves debuggability, and makes walkthroughs easier.

### Preserve packet-level lineage

- Consolidation should never discard packet provenance.
- Final accepted facts should still point back to contributing packet facts and source references.
- Losing or conflicting candidates should remain inspectable.

### Separate extraction from adjudication

- Packet extraction decides what one bounded evidence packet supports.
- Consolidation decides how multiple packet candidates relate within a filing.
- These should remain separate responsibilities.

### Merge aggressively only when equivalence is clear

- Exact duplicates should be merged.
- Compatible duplicates with the same normalized value should usually be merged.
- Ambiguous disagreements should be surfaced as conflicts rather than silently collapsed.

### Prefer explicit uncertainty over silent errors

- If two candidates appear to describe the same filing-level fact but disagree on value, the system should preserve both and mark the group as conflicted unless a deterministic winner is clearly justified.

### Keep future narrative outputs adjacent, not mixed

- The consolidator should be the filing-level assembly point for future outputs like management quotes.
- But quote extraction itself should remain separate from numeric fact consolidation.

## Consolidator Responsibilities

The consolidator should consume one successful pipeline result and produce one filing-level result.

Responsibilities:

- derive a stable filing id
- derive a stable company key
- group facts into filing-level equivalence buckets
- merge duplicate evidence for accepted facts
- rank candidates inside each bucket
- emit accepted facts
- emit conflict groups for unresolved disagreements
- preserve candidate facts for debugging and auditability
- carry forward usage and document metrics

Non-responsibilities:

- making new model calls
- extracting new facts from HTML or prose
- inventing new provenance
- declaring cross-filing truth
- cross-company entity resolution

## Recommended Input Boundary

The consolidator should consume `PipelineSuccess`.

That gives it access to:

- `fileName`
- `document`
- `documentMetrics`
- `evidencePackets`
- `packetExtractions`
- `facts`
- `usage`

This is the right boundary because packet extraction has already finished, and the consolidator can operate entirely on structured data.

## Recommended Output Boundary

The consolidator should produce one `ConsolidatedFiling` object.

Recommended v1 shape:

```ts
type ConsolidatedFiling = {
  readonly filingId: string
  readonly company: {
    readonly companyKey: string
    readonly ticker: string | null
    readonly displayName: string | null
  }
  readonly filing: {
    readonly sourceFileName: string
    readonly fiscalYear: number | null
    readonly fiscalPeriod: "Q1" | "Q2" | "Q3" | "Q4" | "FY" | null
    readonly documentTitle: string | null
  }
  readonly processing: {
    readonly usage: UsageMetrics
    readonly documentMetrics: DocumentMetrics
  }
  readonly facts: ReadonlyArray<ConsolidatedFact>
  readonly conflicts: ReadonlyArray<FactConflict>
  readonly candidateFacts: ReadonlyArray<ExtractedFact>
}
```

Important notes:

- `facts` is the final accepted filing-level view.
- `conflicts` exposes unresolved candidate groups.
- `candidateFacts` keeps raw packet-level evidence inspectable.
- v1 can keep both accepted and candidate payloads in the same output because auditability matters more than minimal size for this assignment.

## Identity Derivation

The current corpus already has a strong filename convention:

- `WEAV_2025_Q4.html`
- `GFS_2025_Q4.html`
- `TSM_2024_Q2.html`

That makes filename parsing the most pragmatic v1 identity source.

Recommended v1 derivation:

- `ticker` from filename prefix
- `fiscalYear` from filename
- `fiscalPeriod` from filename
- `filingId = ${ticker}:${fiscalYear}:${fiscalPeriod}`
- `companyKey = ticker` initially

Recommended fallback metadata sources:

- `document.tree.metadata.title`
- selected `<meta>` tag values if they prove useful later

This is enough for the assignment corpus and should be stated explicitly as a dataset-aware v1 choice. In a production system, the same stage would expand to accession number, CIK, and issuer-name normalization when available.

## Filing-Level Fact Grouping

The consolidator needs a grouping key that identifies when two packet facts are trying to express the same filing-level fact.

Recommended grouping dimensions:

- `factType`
- `metricName`
- `period.label`
- `period.fiscalPeriod`
- `period.fiscalYear`
- `segmentName`
- `accountingBasis`
- `temporalKind`

Important note:

- the grouping key should not include the value itself

That lets the consolidator detect both:

- true duplicates with the same value
- conflicts where the same filing-level fact has different values

## Merge Rules

### Exact duplicates

Definition:

- same grouping key
- same normalized value

Recommended action:

- keep one accepted fact
- merge `sources`
- merge `evidenceBlockIds`
- preserve contributing packet fact ids
- keep a deterministic confidence policy

### Compatible duplicates

Definition:

- same grouping key
- semantically equivalent value after normalization
- supported by different packets or evidence paths

Recommended action:

- merge into one accepted fact when equivalence is clear

### True conflicts

Definition:

- same grouping key
- materially different values

Recommended action:

- select a winner only when deterministic ranking is clearly justified
- otherwise emit a conflict group and preserve all candidates

## Winner Selection Heuristic

When the consolidator does choose a winner, it should use a simple deterministic ranking function.

Recommended ranking signals:

- higher `confidence`
- primary evidence from a `table` over a `section`
- packet extraction without fallback over packet extraction with fallback
- greater source coverage when otherwise equivalent
- more specific period information over less specific period information

This ranking should remain intentionally simple in v1.

If one candidate is only marginally stronger, surfacing a conflict is safer than overcommitting.

## Recommended Conflict Model

Conflicts should be first-class output, not debug-only internal state.

Recommended v1 shape:

```ts
type FactConflict = {
  readonly conflictId: string
  readonly factKey: string
  readonly candidates: ReadonlyArray<ExtractedFact>
  readonly reason: string
}
```

Recommended reasons include:

- `different-values`
- `different-accounting-basis`
- `different-period-interpretation`
- `ambiguous-winner`

## Accepted Fact Shape

The accepted filing-level fact should preserve the original fact content while making consolidation explicit.

Recommended v1 shape:

```ts
type ConsolidatedFact = {
  readonly factKey: string
  readonly fact: ExtractedFact
  readonly contributingFactIds: ReadonlyArray<string>
}
```

Important note:

- `fact` can reuse the existing `ExtractedFact` contract in v1 to avoid inventing another nearly identical schema

## Confidence Handling

The consolidator should not pretend to know a better confidence model than the extractor.

Recommended v1 behavior:

- for merged duplicates, keep the maximum contributing confidence
- for unresolved conflicts, preserve candidate confidences unchanged
- do not invent a new filing-level confidence formula in the first version

This is simple, explainable, and conservative.

## Auditability Requirements

The final filing artifact should answer all of these questions directly:

- what filing is this
- what company does it belong to
- what accepted facts were produced
- what packet candidates contributed to each accepted fact
- which fact groups were conflicted
- where did each fact come from in the source document
- how much model usage and cost did the filing consume

That means the consolidator should preserve:

- `factId`
- `packetId`
- `primaryRecordId`
- `evidenceBlockIds`
- `sources`
- `confidence`
- filing-level `usage`

## Management Quotes

The assignment also mentions management quotes in narrative prose.

The consolidator should be the filing-level assembly point for future quote output, but quote extraction should not be mixed into fact consolidation logic.

Recommended v1 decision:

- keep the consolidator fact-focused
- design the filing envelope so a future `managementQuotes` field can be added cleanly
- implement quote extraction as a separate narrative extraction stage later

This keeps numeric fact adjudication and quote extraction from becoming one tangled stage.

## Output Writing

The main program should eventually write one JSON file per filing.

Recommended v1 behavior:

- output directory such as `out/`
- one file per filing, named by `filingId`
- serialized `ConsolidatedFiling` payload

That gives the project a submission-ready artifact rather than only console summaries.

## Scope For The First Consolidator

### In scope

- deterministic filing identity from filename
- deterministic company identity from filename-derived ticker
- filing-level grouping of packet facts
- exact duplicate merging
- conservative conflict surfacing
- final filing-level JSON schema
- output assembly for accepted facts, conflicts, usage, and candidate facts

### Out of scope

- cross-filing entity resolution
- cross-filing contradiction handling
- model-based consolidation
- speaker-aware quote extraction
- advanced taxonomy governance
- accession and CIK normalization beyond what the current corpus requires

## Recommended File-Level Changes

Primary touchpoints:

- add `src/filing-pipeline/consolidated-schema.ts`
- add `src/filing-pipeline/filing-consolidator.ts`
- update `src/filing-pipeline/service.ts`
- update `src/filing-pipeline/pipeline-schema.ts`
- update `src/main.ts`
- add consolidator tests

Possible supporting changes:

- helper for parsing filing identity from filename
- helper for fact grouping keys
- helper for conflict id derivation

## Minimal Useful First Version

The smallest version worth shipping should:

1. derive filing identity from `fileName`
2. group facts by filing-level fact key
3. merge exact duplicates only
4. surface differing values as conflicts
5. produce one final filing JSON object
6. write outputs to disk

That is enough to close the largest remaining gap between the current packet-level pipeline and the assignment deliverable.

## Success Criterion

After this stage, each filing should produce one JSON artifact that clearly answers:

- what filing was processed
- what company it belongs to
- what accepted facts were extracted
- what candidate facts disagreed
- where every accepted fact came from
- how much the filing cost to process

If the pipeline can do that deterministically, it has crossed from internal extraction components into a complete filing-level system.
