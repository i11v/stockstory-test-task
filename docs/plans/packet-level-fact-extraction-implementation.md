# Packet-Level Fact Extraction Implementation

## Status

Drafted after reconciler integration. Ready for implementation.

## Objective

Add a packet-level extraction stage that turns each `EvidencePacket` into zero or more schema-validated candidate facts, preserves packet and filing provenance, and integrates packet-local fallback behavior into the filing pipeline.

## Current State

- `src/filing-pipeline/evidence-reconciler.ts` already produces bounded `evidencePackets` with ordered blocks, roles, lineage, classifier metadata, and packet-level `usedFallback`.
- `src/filing-pipeline/service.ts` runs semantic projection, classification, and reconciliation, then returns `facts: []`.
- `src/filing-pipeline/fact-schema.ts` still exposes a thin `ExtractedFact` shape with only `factType`, string `value`, `confidence`, and `sources`.
- `src/filing-pipeline/pipeline-schema.ts` does not yet include packet extraction records.
- `src/filing-pipeline/errors.ts` only contains semantic-tree and reconciliation errors.
- The classifier already establishes the local Effect and fallback pattern the extractor should follow.

## Why This Plan Exists

The repo now has the right extraction unit but not the extraction stage itself.

The next implementation step should stay narrow:

- consume `EvidencePacket`, not full filings
- emit packet-scoped structured facts, not filing-level truth
- validate provider output before it reaches `facts`
- keep failures local to a packet
- preserve exact lineage through deterministic post-processing

## Scope

In scope:

- upgrading the fact schema to support structured financial facts
- adding an extractor service and provider-backed prompt contract
- packet-level fallback behavior and usage accounting
- deterministic packet post-processing and provenance derivation
- pipeline integration of `packetExtractions` plus flattened `facts`
- unit, service, and integration tests for the new stage

Out of scope:

- cross-packet deduplication
- contradiction resolution across packets
- document-level absence decisions
- multi-packet reasoning
- final metric taxonomy governance beyond a flexible string `factType`

## Recommended File-Level Changes

Primary touchpoints:

- update `src/filing-pipeline/fact-schema.ts`
- add `src/filing-pipeline/evidence-extractor.ts`
- extend `src/filing-pipeline/errors.ts`
- update `src/filing-pipeline/pipeline-schema.ts`
- update `src/filing-pipeline/service.ts`
- add `src/filing-pipeline/tests/evidence-extractor.test.ts`
- update `src/filing-pipeline/tests/service.test.ts`

Likely supporting changes:

- reuse `src/llm-usage.ts` helpers for usage aggregation
- reuse the existing request limiter dependency pattern already used by `EvidenceClassifier`

## Target Data Contracts

### 1. Upgrade `fact-schema.ts`

Replace the current string-only `ExtractedFact` with a richer schema-first contract.

Add:

- `FactScale` as `"ones" | "thousands" | "millions" | "billions"`
- `FactValue` union for `money`, `number`, `percent`, and `text`
- `FactPeriod` with `label`, `fiscalPeriod`, and `fiscalYear`
- richer `ExtractedFact`
- `ExtractedFactCandidate` for model output before deterministic enrichment
- `PacketExtractionResponse`
- `PacketExtractionRecord`

Recommended `ExtractedFact` fields in v1:

- `factId`
- `packetId`
- `primaryRecordId`
- `factType`
- `metricName`
- `value`
- `period`
- `segmentName`
- `accountingBasis`
- `temporalKind`
- `evidenceBlockIds`
- `sources`
- `confidence`

Implementation guidance:

- keep `SourceReference` and `UsageMetrics` in this module
- define new contracts with `Schema.Struct`, `Schema.Union`, `Schema.Array`, and literal unions so response validation is deterministic
- treat `confidence` as a bounded number schema, ideally `0 <= confidence <= 1`
- keep `factType` and `metricName` as strings in v1 to avoid premature taxonomy coupling

### 2. Add extractor prompt input contracts

Define prompt-facing packet types in `src/filing-pipeline/evidence-extractor.ts`.

Recommended prompt input shape:

```ts
type ExtractorInputBlock = {
  readonly recordId: string
  readonly kind: "section" | "table"
  readonly role: "primary" | "support" | "context"
  readonly text: string
  readonly markupHtml: string
}

type ExtractorInputPacket = {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly primaryKind: "section" | "table"
  readonly usedFallback: boolean
  readonly blocks: ReadonlyArray<ExtractorInputBlock>
}
```

Implementation guidance:

- map `EvidencePacket.blocks[].html` to prompt field `markupHtml` for consistency with classifier naming
- preserve ordered packet blocks from the reconciler
- include `role` explicitly so the model knows which block is the anchor
- do not include raw lineage, offsets, or xpaths in the prompt

### 3. Add packet extraction result contracts

Recommended `PacketExtractionRecord` fields:

- `packetId`
- `facts`
- `usage`
- `usedFallback`
- `errorMessage`

Keep packet extraction records in the public pipeline result so extraction remains inspectable the same way `blockClassifications` and `evidencePackets` already are.

## Service Design

Add a new `EvidenceExtractor` service in `src/filing-pipeline/evidence-extractor.ts`.

Recommended interface:

```ts
readonly extractPacket: (
  packet: EvidencePacket,
) => Effect.Effect<PacketExtractionRecord>

readonly extractPackets: (
  packets: ReadonlyArray<EvidencePacket>,
) => Effect.Effect<ReadonlyArray<PacketExtractionRecord>>
```

Recommended implementation shape:

- expose a provider-backed `extractPacketWithUsage` internal method, mirroring classifier structure
- wrap it with `extractPacketWithFallback` that catches extractor errors and returns an empty packet record
- implement `extractPackets` with `Effect.forEach` over reconciler order
- start with `concurrency: packets.length || 1` because request limiting already exists elsewhere in the pipeline and packet order can still be restored in the returned array

## Error Model

Extend `src/filing-pipeline/errors.ts` with extractor-specific errors.

Add:

- `EvidenceExtractorInvocationError`
- `EvidenceExtractorValidationError`
- `EvidenceExtractorContractError`

Recommended behavior:

- provider call failures become `EvidenceExtractorInvocationError`
- malformed or non-schema JSON becomes `EvidenceExtractorValidationError`
- valid JSON that violates packet-local rules becomes `EvidenceExtractorContractError`
- deterministic mapping bugs after validation should still fail loudly because they indicate pipeline defects, not provider variability

Implementation detail:

- mirror classifier error payloads by carrying `message`, `rawResponse` where relevant, `cause` where relevant, and `usageEvents`
- keep extractor fallback logic in the extractor module rather than burying it in pipeline orchestration

## Prompt Contract

The first extractor prompt should be strict and small.

System behavior to require:

- output JSON only
- return `facts: []` when the packet does not directly support a structured fact
- only cite `evidenceBlockIds` that exist in the packet
- always include the packet `primaryRecordId` in `evidenceBlockIds`
- do not emit source offsets or xpaths
- do not duplicate the same fact with different evidence permutations
- do not infer hidden units, periods, or currencies

Recommended prompt contents:

- one concise system prompt describing the contract and grounding rules
- a small set of packet examples covering prose fact extraction, table fact extraction, context-only packet returning `[]`, and support/context helping qualify a primary fact
- the ordered packet JSON payload

Implementation guidance:

- keep prompt construction in the extractor module initially
- avoid a separate prompt file unless the prompt grows materially
- use deterministic inference settings such as `temperature: 0`

## Deterministic Post-Processing Plan

Provider output should not be trusted directly.

After schema validation, add deterministic helpers in `src/filing-pipeline/evidence-extractor.ts` for the following steps.

### Step 1: Validate packet-local evidence references

- verify every `evidenceBlockIds` entry exists in the packet
- verify the packet `primaryRecordId` is present in every fact’s evidence set
- reject empty `evidenceBlockIds`
- reject duplicate block ids inside a single fact so downstream provenance stays clean

### Step 2: Derive `sources`

For each cited packet block, derive `SourceReference` values from `lineage`.

Recommended v1 derivation rule:

- emit one `offset-range` source using `lineage.startIndex` and `lineage.endIndex`
- emit one `xpath` source for each lineage xpath
- preserve packet block order when building the source list
- deduplicate identical source references deterministically

### Step 3: Derive `factId`

Use a deterministic content-based id.

Recommended v1 components:

- `packetId`
- `factType`
- `metricName`
- normalized `value`
- normalized `period`
- `segmentName`
- `accountingBasis`
- `temporalKind`
- ordered `evidenceBlockIds`

Implementation guidance:

- keep generation deterministic and pure
- a stable serialized string is acceptable in v1; hashing can be added if the id becomes too large

### Step 4: Sort and deduplicate within packet

- sort facts in a stable order tied first to the earliest cited block index, then to normalized fact content
- deduplicate exact within-packet duplicates after enrichment, not before
- do not deduplicate across packets

### Step 5: Materialize final `ExtractedFact`

Once validation, provenance derivation, and id generation succeed, build the final fact objects with:

- `packetId`
- `primaryRecordId`
- `evidenceBlockIds`
- `sources`
- all structured value fields from the validated candidate

## Fallback Behavior

The extractor should fail open at the packet boundary.

Recommended fallback record:

- `packetId` from the input packet
- `facts: []`
- `usage` derived from whatever usage events are available on the failure path
- `usedFallback: true`
- `errorMessage` populated with a readable error message

Recommended non-fallback success record:

- `packetId` from the input packet
- validated `facts`
- summed packet usage
- `usedFallback: false`
- `errorMessage: null`

Important rule:

- extractor fallback should not mutate or suppress the original `evidencePackets`

## Pipeline Integration Plan

### Step 1

Upgrade `src/filing-pipeline/fact-schema.ts`.

Deliverables:

- new value, period, candidate, and packet extraction schemas
- upgraded `ExtractedFact`
- unchanged backwards-compatible `SourceReference` and `UsageMetrics`

### Step 2

Create `src/filing-pipeline/evidence-extractor.ts`.

Include:

- prompt input mappers from `EvidencePacket`
- provider call implementation
- schema decoding of provider JSON
- packet-local contract validation
- source derivation helpers
- fact id generation
- within-packet dedupe
- fallback wrapper
- `EvidenceExtractor` service and live layer

### Step 3

Extend `src/filing-pipeline/errors.ts`.

Add extractor errors alongside existing pipeline errors.

### Step 4

Update `src/filing-pipeline/pipeline-schema.ts`.

Add `packetExtractions` to `PipelineSuccess` and `makePipelineSuccess`.

Recommended resulting success shape:

- keep `blockClassifications`
- keep `evidencePackets`
- add `packetExtractions`
- populate `facts` by flattening `packetExtractions.flatMap((record) => record.facts)`

### Step 5

Update `src/filing-pipeline/service.ts`.

Recommended pipeline order:

1. semantic projection
2. block classification
3. evidence reconciliation
4. packet extraction
5. return packet extraction records and flattened facts

Implementation guidance:

- inject `EvidenceExtractor` beside the existing services
- run extraction after reconciliation only
- update `usage` to include both classifier and extractor usage via `sumUsageMetrics`
- keep filing-level error handling the same so deterministic pipeline bugs still surface as `type: "error"`

### Step 6

Add extractor-focused tests in `src/filing-pipeline/tests/evidence-extractor.test.ts`.

Minimum unit and service coverage:

- successful extraction of one packet with multiple facts
- zero-fact packet response
- rejection of unknown `evidenceBlockIds`
- rejection when the primary record is missing from `evidenceBlockIds`
- deterministic source derivation from packet lineage
- stable `factId` generation
- within-packet dedupe of exact duplicates
- packet-local fallback on provider failure
- packet-local fallback on malformed JSON
- packet-local fallback on contract violation

### Step 7

Update `src/filing-pipeline/tests/service.test.ts`.

Minimum integration checks:

- pipeline returns `packetExtractions`
- supported packets produce non-empty flattened `facts`
- total `usage` includes classifier plus extractor usage
- filing still succeeds when some packet extractions fallback
- packet ordering remains aligned with reconciler ordering
- existing reconciliation-only failure still returns `type: "error"`

## Suggested Implementation Order

Implement in this order to keep the diff controlled and testable:

1. schema upgrade in `fact-schema.ts`
2. extractor errors in `errors.ts`
3. pure deterministic post-processing helpers and tests
4. provider-backed extractor service and fallback wrapper
5. pipeline schema updates
6. pipeline service wiring
7. service and integration tests

This order keeps the riskiest logic isolated before LLM integration is wired into the pipeline.

## Testing Strategy

### Unit tests

- candidate validation against packet block ids
- primary anchoring enforcement
- source derivation from lineage offsets and xpaths
- exact within-packet dedupe
- stable ordering and fact id generation

### Service tests

- mock provider returns valid JSON with multiple facts
- mock provider returns `facts: []`
- mock provider throws invocation error
- mock provider returns malformed JSON
- mock provider returns schema-valid but contract-invalid block ids

### Pipeline integration tests

- happy path with extracted facts from at least one section packet and one table packet
- mixed success where one packet extracts and another falls back
- final `usage` aggregation includes both stages
- final `facts` array equals flattened packet extraction facts

## Verification

Required command:

- `bun test`

Recommended manual verification:

- inspect a few real `evidencePackets` and resulting `packetExtractions`
- confirm contact blocks, boilerplate packets, and vague narrative packets usually return `facts: []`
- confirm table packets preserve enough HTML structure for correct value extraction
- confirm cited `sources` match the packet blocks that were referenced

## Exit Criteria

This phase is complete when:

- the pipeline contains an `EvidenceExtractor` service
- `PipelineSuccess` includes `packetExtractions`
- `facts` is populated by flattening packet extraction records
- extracted facts preserve `packetId`, `primaryRecordId`, `evidenceBlockIds`, and deterministic `sources`
- packet failures become visible fallback records instead of filing failure
- total usage includes extractor and classifier cost
- tests cover packet-local validation, fallback, provenance derivation, and pipeline integration

## Follow-On Work

After this phase, the next natural step is document-level candidate fact consolidation.

That later phase should handle:

- cross-packet deduplication
- contradiction handling
- filing-level truth selection
- stronger metric taxonomy normalization
