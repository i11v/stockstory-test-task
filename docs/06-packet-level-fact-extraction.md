# Packet-Level Fact Extraction

## Problem Statement

The pipeline now has a strong structural front half:

- semantic projection from raw filing HTML into a lineage-rich `SemanticDocument`
- classifier-based local evidence scoring
- deterministic reconciliation into bounded `evidencePackets`

But the pipeline still returns `facts: []`.

That means the system can now identify extraction-sized evidence units, but it still lacks the stage that turns those units into structured financial objects.

This stage has to solve a narrower problem than full-document understanding:

- extract facts from already-routed evidence packets
- preserve exact provenance back to packet blocks and original filing lineage
- keep token usage bounded at the packet level
- avoid silently inventing facts from weak contextual language
- avoid mixing extraction with later document-level deduplication or absence decisions

## Why This Stage Exists

The reconciler solved the routing problem.

It decided:

- which flattened records survive
- which support or context records attach to a primary block
- what bounded packet shape downstream consumers should receive

The next missing step is not another routing pass.

The next missing step is converting one `EvidencePacket` into zero or more candidate facts that are explicit enough for later normalization, deduplication, and filing-level consolidation.

Without this stage, the current pipeline stops exactly where the assignment starts to matter.

## Current State

The codebase now has:

- `SemanticDocument.flattened` as the parser-owned routing substrate
- `blockClassifications` as inspected classifier output
- `evidencePackets` as deterministic extraction-ready units
- exact per-block `lineage`, `html`, `text`, and role metadata inside packets

What it does not yet have:

- an extractor service
- an extractor prompt contract
- packet-level extraction records
- a fact schema rich enough for normalized financial data
- a decision about packet-level fallback behavior
- document-level deduplication or contradiction handling

## Why Packet-Level Extraction Is The Right Next Unit

The reconciler already established the correct granularity.

Each packet is:

- small enough to fit comfortably in model context
- large enough to carry nearby qualifiers like headings, footnotes, and table context
- auditable because every included block has stable identity and lineage
- bounded enough to keep extraction cost tied to evidence density rather than document length

That makes `EvidencePacket` the right extraction unit.

Not the full filing.

Not raw classifier output.

Not every flattened record independently.

## Design Goal

Build a packet-level extraction stage that turns each `EvidencePacket` into a bounded set of candidate financial facts with exact packet and source provenance.

The extractor is not the final document-level adjudicator.

Its job is to:

- extract facts from packet-scoped evidence
- keep those facts grounded in the packet primary block and attached support/context
- emit structured values that are more useful than the current string-only `ExtractedFact`
- validate model output deterministically before it enters the pipeline result
- fail safely at the packet boundary when provider calls or validation fail

## Design Principles

### Use packets as the only extraction unit

- The extractor should consume `EvidencePacket`, not the full filing and not raw classifications.
- Packet order from the reconciler should remain the default extraction order.

### Anchor every fact to the packet primary

- A packet exists because its primary block survived routing.
- Attached support or context blocks may qualify the fact.
- But the extractor should not emit facts that are supported only by attached context and not by the packet primary evidence.

This reduces duplicate facts and keeps packet semantics stable.

### Preserve exact provenance deterministically

- The model should not invent final source references.
- It may point to packet block ids.
- The pipeline should convert those block ids into `SourceReference` values using packet lineage after validation.

### Keep lineage first-class in the extracted fact model

- Every extracted fact should preserve a direct link back to the packet and the specific packet blocks that support it.
- The extractor should never collapse provenance down to one opaque text span.
- Packet-level lineage should remain inspectable even after `facts` are flattened into the pipeline result.

### Keep extraction local

- The extractor should not reason across packets.
- It should not declare that a filing lacks guidance or lacks a metric globally.
- It should not reconcile two packet outputs that disagree.

### Prefer schema-validated structured output

- The extractor response should be JSON-only and schema-validated.
- Contract violations should be explicit and inspectable.
- Unknown or malformed output should not silently enter `facts`.

### Fail open at the packet boundary

- A single packet extraction failure should not fail the entire filing.
- The first extractor should prefer returning zero facts for that packet plus explicit fallback metadata.
- Pipeline invariants still matter, but provider instability should not erase the whole filing result.

### Keep normalization explicit and conservative

- The extractor may normalize scales, currencies, units, and period hints when the packet states them.
- It should not infer hidden values, missing periods, or unspoken units.
- When exact taxonomy is unclear, the extractor should preserve the raw metric label instead of over-normalizing.

## Scope For The First Extractor

### In scope

- packet-level extraction of numeric or otherwise structured financial facts
- facts from both prose and tables
- simple normalization of value kind, scale, and currency when explicit
- packet-level provenance and confidence
- packet-level fallback handling and usage accounting
- deterministic post-processing from packet block ids into source references

### Out of scope

- filing-level deduplication across packets
- contradiction resolution across candidate facts
- document-level absence decisions like “no guidance present”
- multi-packet reasoning
- quote extraction or purely qualitative narrative extraction unless it yields a structured fact object
- a complete enterprise taxonomy of every possible financial metric

## Recommended Extraction Unit

The extractor should receive one packet at a time.

Recommended prompt/input shape:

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

Notes:

- `markupHtml` should remain available because table structure matters.
- `text` should remain available because plain-language reasoning over prose is easier there.
- Block `role` should be explicit so the model knows what is primary evidence versus attached context.
- The extractor usually does not need full classifier metadata in the prompt.
- Classifier provenance should still remain available in runtime records for debugging.

## Recommended Fact Contract

The current `ExtractedFact` shape is too thin for the next stage.

The extractor should emit richer candidate facts.

Recommended v1 shape:

```ts
type FactValue =
  | {
      readonly kind: "money"
      readonly amount: string
      readonly currency: string | null
      readonly scale: "ones" | "thousands" | "millions" | "billions" | null
    }
  | {
      readonly kind: "number"
      readonly value: string
      readonly unit: string | null
      readonly scale: "ones" | "thousands" | "millions" | "billions" | null
    }
  | {
      readonly kind: "percent"
      readonly value: string
    }
  | {
      readonly kind: "text"
      readonly value: string
    }

type FactPeriod = {
  readonly label: string | null
  readonly fiscalPeriod: "Q1" | "Q2" | "Q3" | "Q4" | "FY" | null
  readonly fiscalYear: number | null
}

type ExtractedFact = {
  readonly factId: string
  readonly packetId: string
  readonly primaryRecordId: string
  readonly factType: string
  readonly metricName: string
  readonly value: FactValue
  readonly period: FactPeriod | null
  readonly segmentName: string | null
  readonly accountingBasis: "gaap" | "non-gaap" | "unknown"
  readonly temporalKind: "actual" | "guidance"
  readonly evidenceBlockIds: ReadonlyArray<string>
  readonly sources: ReadonlyArray<SourceReference>
  readonly confidence: number
}
```

Important notes:

- `factType` can remain a string in v1 if the taxonomy is still evolving.
- `metricName` should preserve the packet-local label when taxonomy is uncertain.
- `evidenceBlockIds` should be retained even after `sources` are derived.
- `factId` can be deterministically derived from packet id plus normalized content in v1.

## Lineage Preservation

Lineage should be maintained in two layers.

### Layer 1: Packet-local evidence identity

The extractor should emit `evidenceBlockIds` using packet block ids, not raw source references.

That is the minimal extraction-time contract because:

- packet block ids are stable and easy for the model to reference
- packet blocks already carry the exact `lineage` copied from reconciled records
- deterministic code can validate that the model only cites blocks that actually exist in the packet

### Layer 2: Deterministic source-reference derivation

After validating `evidenceBlockIds`, the pipeline should derive `sources` from the referenced packet blocks.

Recommended derivation rule in v1:

- for each cited block, emit one `offset-range` source from `lineage.startIndex` and `lineage.endIndex`
- for each cited block xpath, emit one `xpath` source
- preserve packet block order when building the fact source list
- deduplicate identical source references deterministically

This keeps source generation deterministic and prevents the model from hallucinating offsets or xpaths.

### What lineage should not do

- do not ask the model to emit raw xpaths
- do not ask the model to emit raw offsets
- do not compress multi-block support into one invented span
- do not drop packet block ids after deriving `sources`

### Recommended fact provenance fields

The extracted fact should carry all of these:

- `packetId`
- `primaryRecordId`
- `evidenceBlockIds`
- `sources`

Those fields serve different purposes:

- `packetId` tells us which extraction unit produced the fact
- `primaryRecordId` preserves the packet anchor
- `evidenceBlockIds` preserves the model-selected supporting blocks in packet terms
- `sources` preserves filing-level lineage for audit and downstream consumers

### Why both `evidenceBlockIds` and `sources` should remain

Keeping both is important.

- `sources` are necessary for external audit against the original filing
- `evidenceBlockIds` are necessary for internal debugging, packet inspection, and later consolidation logic
- if two facts share the same filing offsets but came from different packet structures, packet-local ids preserve that distinction

## Recommended Model Output Contract

The model should not be asked to emit `SourceReference` directly.

It should emit packet-scoped candidate facts with packet block ids only.

Recommended response shape:

```ts
type ExtractedFactCandidate = {
  readonly factType: string
  readonly metricName: string
  readonly value: FactValue
  readonly period: FactPeriod | null
  readonly segmentName: string | null
  readonly accountingBasis: "gaap" | "non-gaap" | "unknown"
  readonly temporalKind: "actual" | "guidance"
  readonly evidenceBlockIds: ReadonlyArray<string>
  readonly confidence: number
}

type PacketExtractionResponse = {
  readonly facts: ReadonlyArray<ExtractedFactCandidate>
}
```

Contract rules:

- every `evidenceBlockIds` entry must exist in the packet
- every emitted fact must include the packet `primaryRecordId` in `evidenceBlockIds`
- `confidence` should be bounded, for example `0` through `1`
- if the packet does not directly support a structured fact, the model should return `facts: []`
- the model should not emit the same fact twice with different evidence permutations

## Deterministic Post-Processing

The extractor should not trust provider output blindly.

After schema validation, the pipeline should deterministically:

1. verify that every referenced block id exists in the packet
2. verify that the packet primary block is included in each fact’s evidence set
3. map packet block lineage into `SourceReference` values
4. derive `factId`
5. sort facts in stable packet order
6. deduplicate exact within-packet duplicates if the provider emits them

This keeps provenance and ordering deterministic even if the extraction stage is LLM-backed.

## Service Boundary

Recommended service:

```ts
class EvidenceExtractor extends Context.Service<...>()("@stockstory/EvidenceExtractor") {}
```

Recommended interface:

```ts
readonly extractPacket: (
  packet: EvidencePacket,
) => Effect.Effect<PacketExtractionRecord>

readonly extractPackets: (
  packets: ReadonlyArray<EvidencePacket>,
) => Effect.Effect<ReadonlyArray<PacketExtractionRecord>>
```

Recommended packet result shape:

```ts
type PacketExtractionRecord = {
  readonly packetId: string
  readonly facts: ReadonlyArray<ExtractedFact>
  readonly usage: UsageMetrics
  readonly usedFallback: boolean
  readonly errorMessage: string | null
}
```

Why keep packet extraction records instead of only flattened facts:

- it preserves inspectability like `blockClassifications`
- it makes per-packet failures visible
- it keeps usage accounting explicit
- it gives downstream debugging a direct packet-to-facts view

## Error Model

The extractor will likely need the same three-way error split already used by the classifier.

Recommended errors:

- `EvidenceExtractorInvocationError`
- `EvidenceExtractorValidationError`
- `EvidenceExtractorContractError`

Expected behaviors:

- provider failures should become packet-local fallback records, not filing failure
- schema or contract failures should also fallback locally in v1
- invariant bugs in deterministic packet-to-source mapping should fail loudly because those are pipeline bugs, not model variability

## Inference Strategy

Recommended first strategy:

1. run one extraction call per packet
2. use deterministic settings such as temperature `0`
3. pass ordered blocks with explicit roles
4. allow zero-fact responses
5. aggregate packet-level outputs without cross-packet adjudication yet

This keeps the first extractor narrow and easy to inspect.

## Duplication Strategy

The reconciler intentionally preserves some overlapping evidence views.

That means duplicate candidate facts across packets are expected.

The extractor should therefore:

- avoid within-packet duplication
- require primary anchoring for every emitted fact
- not attempt cross-packet deduplication yet

Cross-packet dedupe should be a later stage operating on candidate facts, not part of packet extraction itself.

## Pipeline Integration

Recommended pipeline order after adding extraction:

1. semantic projection
2. block classification
3. evidence reconciliation
4. packet extraction
5. return packet extraction records and flattened facts

Recommended `PipelineSuccess` additions or updates:

- keep `blockClassifications`
- keep `evidencePackets`
- add `packetExtractions`
- populate `facts` by flattening packet extraction records
- update `usage` to include both classifier and extractor usage

The extractor should not replace packet output immediately because the packets remain the main inspection unit.

## Evaluation Guidance

The first extractor should be judged on packet-local correctness before any document-level consolidation exists.

Important evaluation questions:

- does the extractor return facts only when the packet primary truly supports them
- does support or context improve period, scale, or accounting-basis interpretation
- are table-derived facts and prose-derived facts both handled well
- are obvious contact blocks, boilerplate packets, or vague narrative packets usually returning `[]`
- do fallback packet records remain visible and auditable

## Test Strategy

### Unit tests

- deterministic post-processing from `evidenceBlockIds` into `sources`
- contract rejection for unknown packet block ids
- contract rejection when the primary record is omitted from evidence
- stable `factId` generation
- within-packet dedupe

### Service tests

- successful extraction of one packet with multiple facts
- zero-fact packet behavior
- packet-local fallback on provider failure
- packet-local fallback on malformed provider JSON

### Pipeline integration tests

- pipeline returns `packetExtractions` and non-empty `facts` for supported fixtures
- total usage includes classifier plus extractor usage
- filing still succeeds when some packet extractions fallback

## What This Design Intentionally Does Not Solve Yet

- final filing-level fact truth
- merging duplicates across packets
- resolving contradictory actual values across multiple packets
- taxonomy governance for every metric name
- benchmark-quality table-only deterministic extraction

## Next Follow-On Work

After this design, the natural implementation plan should focus on:

1. upgrading the fact schema
2. adding the extractor service and prompt contract
3. wiring packet extraction into the pipeline
4. adding packet-level fallback behavior and tests
5. deferring cross-packet consolidation to a later phase
