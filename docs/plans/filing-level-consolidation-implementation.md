# Filing-Level Consolidation Implementation

## Status

Drafted after packet extraction integration. Ready for implementation.

## Objective

Add a deterministic filing-level consolidation stage that turns packet-scoped `ExtractedFact` candidates into one final filing artifact with stable identity, accepted facts, surfaced conflicts, and output-ready JSON.

## Current State

- `src/filing-pipeline/service.ts` now runs semantic projection, classification, reconciliation, and packet extraction.
- `src/filing-pipeline/pipeline-schema.ts` exposes `PipelineSuccess` with `document`, `documentMetrics`, `blockClassifications`, `evidencePackets`, `packetExtractions`, `facts`, and `usage`.
- `src/filing-pipeline/fact-schema.ts` now exposes packet-scoped `ExtractedFact` with provenance, source references, confidence, period, and accounting metadata.
- `src/main.ts` still prints console summaries and does not emit final filing JSON.
- There is no filing-level schema, no consolidator service, and no document-level deduplication or conflict reporting.

## Why This Plan Exists

The repo now has the right extraction substrate but not the final filing-level output stage.

The next implementation step should stay narrow:

- consume one successful pipeline result
- derive stable filing identity
- merge exact duplicates across packets
- surface unresolved fact conflicts
- preserve packet-level auditability
- emit one final JSON object per filing

This plan does not add new LLM behavior.

## Scope

In scope:

- adding filing-level output contracts
- adding a deterministic consolidator service
- deriving filing and company identity from `fileName`
- grouping packet facts into filing-level fact buckets
- merging exact duplicates
- surfacing conflicts for disagreeing candidates
- integrating consolidated output into the pipeline result
- writing one JSON output per filing
- unit and integration tests for the consolidator

Out of scope:

- cross-filing entity resolution
- cross-filing contradiction handling
- quote extraction itself
- model-based consolidation
- production-grade accession or CIK normalization

## Recommended File-Level Changes

Primary touchpoints:

- add `src/filing-pipeline/consolidated-schema.ts`
- add `src/filing-pipeline/filing-consolidator.ts`
- update `src/filing-pipeline/pipeline-schema.ts`
- update `src/filing-pipeline/service.ts`
- update `src/main.ts`
- add `src/filing-pipeline/tests/filing-consolidator.test.ts`
- update `src/filing-pipeline/tests/service.test.ts`

Possible supporting changes:

- helper for parsing filing identity from `fileName`
- helper for fact grouping keys
- helper for conflict id derivation
- helper for stable output paths

## Target Data Contracts

### 1. Add consolidated filing schema

Add a new schema-first contract in `src/filing-pipeline/consolidated-schema.ts`.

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

Implementation guidance:

- reuse `UsageMetrics` from `fact-schema.ts`
- reuse `DocumentMetrics` from `document-schema.ts`
- keep the first version explicit and inspectable rather than minimal

### 2. Add accepted fact contract

Recommended v1 shape:

```ts
type ConsolidatedFact = {
  readonly factKey: string
  readonly fact: ExtractedFact
  readonly contributingFactIds: ReadonlyArray<string>
}
```

Implementation guidance:

- reuse `ExtractedFact` directly for the accepted fact payload in v1
- do not introduce another near-duplicate fact schema unless a real need appears

### 3. Add conflict contract

Recommended v1 shape:

```ts
type FactConflict = {
  readonly conflictId: string
  readonly factKey: string
  readonly candidates: ReadonlyArray<ExtractedFact>
  readonly reason: string
}
```

Implementation guidance:

- keep `reason` as a string literal union later if useful
- start with a flexible string field so implementation can stay simple

## Identity Derivation Plan

The first consolidator should derive identity from the current corpus filename convention.

Recommended parser input:

- `WEAV_2025_Q4.html`
- `GFS_2025_Q4.html`

Recommended derived fields:

- `ticker`
- `fiscalYear`
- `fiscalPeriod`
- `companyKey = ticker`
- `filingId = ${ticker}:${fiscalYear}:${fiscalPeriod}`

Implementation guidance:

- make filename parsing strict and deterministic
- if parsing fails, fall back to `fileName`-based identifiers rather than failing the filing
- carry `document.tree.metadata.title` into the output when available

## Fact Grouping Plan

The consolidator should group packet facts by a filing-level fact key that excludes value.

Recommended grouping dimensions:

- `factType`
- `metricName`
- `period.label`
- `period.fiscalPeriod`
- `period.fiscalYear`
- `segmentName`
- `accountingBasis`
- `temporalKind`

Implementation guidance:

- derive one stable serialized `factKey`
- keep normalization deterministic and whitespace-safe
- avoid grouping by `sources`, `packetId`, or `confidence`

## Merge And Conflict Rules

### Rule 1: Merge exact duplicates

- same `factKey`
- same normalized value

Recommended merge behavior:

- keep one accepted fact
- merge and deduplicate `sources`
- merge and deduplicate `evidenceBlockIds`
- keep sorted contributing `factId`s
- keep the maximum contributing confidence

### Rule 2: Surface incompatible values

- same `factKey`
- different normalized value

Recommended behavior:

- emit a `FactConflict`
- preserve all conflicting candidates
- do not silently discard a lower-ranked candidate

### Rule 3: Resolve only obvious winner cases

If a winner must be selected in v1, it should happen only when deterministic ranking is clearly justified.

Recommended ranking signals:

- higher confidence
- table primary over section primary
- non-fallback packet over fallback packet
- more source coverage when otherwise equivalent

Implementation guidance:

- keep this ranking helper small
- if ranking remains ambiguous, emit a conflict instead of overcommitting

## Service Design

Add a new `FilingConsolidator` service in `src/filing-pipeline/filing-consolidator.ts`.

Recommended interface:

```ts
readonly consolidate: (
  input: PipelineSuccess,
) => Effect.Effect<ConsolidatedFiling>
```

Recommended implementation shape:

- no external dependencies for the first version
- pure deterministic helpers for identity parsing, fact grouping, merging, and conflict construction
- no fallback path should be needed because the consolidator is local deterministic logic
- if the implementation throws, that should be treated as a pipeline defect, not provider variability

## Pipeline Integration Plan

Update `src/filing-pipeline/pipeline-schema.ts` so successful results include the consolidated filing payload.

Recommended addition:

- `consolidated: ConsolidatedFiling`

Update `src/filing-pipeline/service.ts` so the pipeline:

1. builds the semantic document
2. classifies blocks
3. reconciles packets
4. extracts packet facts
5. flattens `facts`
6. consolidates the filing result
7. returns both candidate facts and consolidated output

Implementation guidance:

- keep `facts` in `PipelineSuccess` for debugging and continuity
- add `consolidated` rather than replacing the existing packet-level fields

## Output Writing Plan

Update `src/main.ts` to emit one JSON artifact per filing.

Recommended v1 behavior:

- create an `out/` directory
- write one file per successful filing named from `consolidated.filingId`
- serialize `result.consolidated` as formatted JSON
- keep console summary output, but make the JSON files the primary artifact

Implementation guidance:

- keep error results visible in logs
- do not write JSON files for pipeline errors in the first version unless a separate error artifact becomes useful

## Testing Plan

### 1. Unit tests for identity parsing

Add tests that verify:

- standard filenames parse correctly
- unexpected filenames fall back safely
- `filingId` and `companyKey` remain stable

### 2. Unit tests for grouping and merge logic

Add tests that verify:

- exact duplicate facts merge into one accepted fact
- merged facts preserve all contributing provenance
- different values in the same fact group become conflicts
- ambiguous ranking surfaces conflicts rather than dropping candidates

### 3. Service tests for pipeline integration

Update pipeline tests to verify:

- successful results now include `consolidated`
- accepted facts reflect merged packet candidates
- conflict groups are preserved when candidates disagree

### 4. Output tests for file emission

If output writing is factored cleanly enough, add a small test that verifies:

- output path naming from `filingId`
- serialized JSON structure is stable

## Implementation Order

Recommended order:

1. add `consolidated-schema.ts`
2. implement filename identity parsing helpers
3. implement fact grouping and value comparison helpers
4. implement duplicate merge behavior
5. implement conflict construction
6. add `FilingConsolidator` service
7. integrate the service into `service.ts`
8. update `pipeline-schema.ts`
9. update `main.ts` to write JSON outputs
10. add and update tests

This order keeps the work deterministic and minimizes moving parts.

## Risks And Guardrails

### Risk 1: Over-merging distinct facts

Guardrail:

- keep the grouping key explicit and conservative
- do not drop `metricName` from the grouping key in v1

### Risk 2: Silent conflict suppression

Guardrail:

- preserve all disagreeing candidates in `conflicts`
- do not auto-resolve close cases

### Risk 3: Identity assumptions tied too tightly to the sample corpus

Guardrail:

- make filename parsing a v1 source, not the only conceptual source
- keep room for future metadata and accession-based identity enrichment

### Risk 4: Final output becomes less auditable than packet output

Guardrail:

- keep `candidateFacts`
- keep `contributingFactIds`
- keep original `ExtractedFact` provenance intact

## Minimal Useful First Version

The smallest version worth shipping should:

1. derive filing identity from `fileName`
2. create a filing-level grouping key for packet facts
3. merge exact duplicates only
4. emit conflicts for differing values
5. store the consolidated filing payload in the pipeline result
6. write one JSON file per successful filing

That is enough to convert the current internal pipeline into a complete filing-level system artifact.

## Success Criterion

After this implementation, each successful filing run should produce one JSON artifact that directly answers:

- what filing was processed
- what company it belongs to
- what accepted facts were retained
- what candidates conflicted
- what evidence supports each accepted fact
- how much usage and cost the filing consumed

If the project can do that deterministically, it will have closed the largest remaining gap between packet extraction and the assignment deliverable.
