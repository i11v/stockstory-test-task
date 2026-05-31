# Reconciler Evidence Packets Implementation

## Status

Drafted after classifier integration. Ready for implementation.

## Objective

Add a deterministic reconciler stage that turns `document.flattened` plus classifier output into a bounded set of evidence packets for downstream fact extraction.

## Current State

- The semantic-tree stage produces `SemanticDocument` with `flattened` records.
- The classifier now runs inside the filing pipeline and returns `blockClassifications` for every flattened block.
- Each classification includes:
  - `usefulness`
  - `supportScore`
  - `targetBlockId`
  - `rationale`
  - fallback and usage metadata
- The pipeline still returns `facts: []`.
- There is no reconciler yet, so classifier output is visible but not converted into extraction-ready units.

## Why This Plan Exists

The classifier is now integrated, but the pipeline still lacks the stage that decides:

- which blocks survive routing
- which nearby support-only blocks attach to a primary block
- what packet shape the extractor will consume
- how fallback-classified blocks are treated conservatively

This plan narrows the next step to deterministic reconciliation only.

It does not design the full fact extractor yet.

## Scope

In scope:

- defining the packet contract for routed evidence
- deterministic reconciliation from classifier output
- handling support links, fallback results, and suppression
- storing reconciler output in the pipeline result
- unit and integration tests for packet construction

Out of scope:

- extracting normalized financial facts from packets
- document-level absence decisions such as “no guidance present”
- adding another LLM stage
- family-specific routing, since the current classifier contract is not family-based

## Recommended Output Contract

The reconciler should emit packets, not raw classifications.

Recommended v1 shape:

```ts
type EvidencePacketBlock = {
  readonly recordId: string
  readonly kind: "section" | "table"
  readonly role: "primary" | "support" | "context"
  readonly text: string
  readonly html: string
  readonly lineage: SemanticLineage
  readonly classification: BlockClassificationRecord
}

type EvidencePacket = {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly primaryKind: "section" | "table"
  readonly blockIds: ReadonlyArray<string>
  readonly blocks: ReadonlyArray<EvidencePacketBlock>
  readonly usedFallback: boolean
}
```

Notes:

- `classification` should be embedded or mirrored so inspection and downstream extraction can see the routing decision directly.
- `packetId` can be derived deterministically from `primaryRecordId` in v1.
- `usedFallback` should be true when any included block used classifier fallback.
- The packet keeps original record lineage rather than inventing a new source system.

## Reconciliation Rules

### Rule 1: Keep deterministic behavior

- The reconciler should be pure and non-LLM.
- It should trust validated classifier output rather than reinterpret semantics.

### Rule 2: Start recall-first

- The first version should avoid aggressive pruning.
- Suppress only blocks that are clearly non-useful and unrelated.

Recommended survival rule:

- keep any block with `usefulness > 0`
- keep any block with `supportScore > 0`
- keep any target block referenced by a surviving support relation, even if that target itself scored weakly
- drop only blocks with `usefulness = 0` and `supportScore = 0`

### Rule 3: Packet primaries are stable surviving blocks

Recommended primary selection:

- every surviving block with `supportScore <= 1` becomes a primary packet seed
- a block with `supportScore > 1` is support-only unless it is promoted by fallback handling or malformed local conditions

This keeps strong support-only blocks attached rather than duplicated as independent packets.

### Rule 4: Attach support-only blocks directionally

- If a block has `supportScore > 1` and a surviving `targetBlockId`, attach it to the target packet.
- The attached block should receive role `support`.
- Strong support-only blocks should not create their own packet by default.

### Rule 5: Preserve weak relation signal without over-committing

- If `supportScore = 1` and the block also survives independently, keep it as its own packet seed.
- If `supportScore = 1` and it targets a surviving primary, include it in the target packet as role `context`.
- Weak links should not suppress a block’s standalone packet when that block is otherwise useful.

### Rule 6: Orphan support should fail open

If a surviving block has `supportScore > 1` but its target packet does not exist after reconciliation:

- promote it to its own packet rather than dropping it
- record it as `primary`
- keep the original classifier metadata for inspection

This is intentionally conservative on recall.

### Rule 7: Self-links and duplicates are normalized locally

- A self-link should collapse into standalone packet behavior.
- A block should appear at most once within a packet.
- Block order inside a packet should follow original document order.

### Rule 8: Fallback-classified blocks stay visible

- A block that used fallback should not be suppressed solely because it came from fallback.
- Fallback blocks should carry that provenance into the packet.
- Later extraction can down-rank them, but routing should keep them visible in v1.

## Service Boundary

Recommended service:

```ts
class EvidenceReconciler extends Context.Service<...>()("@stockstory/EvidenceReconciler") {}
```

Recommended interface:

```ts
readonly reconcile: (
  document: SemanticDocument,
  blockClassifications: ReadonlyArray<BlockClassificationRecord>,
) => Effect.Effect<ReadonlyArray<EvidencePacket>>
```

Implementation note:

- The reconciler should validate that `document.flattened` and `blockClassifications` align by record id and length before constructing packets.
- Misalignment should be treated as a pipeline bug, not silently repaired.

## Pipeline Integration Plan

### Step 1

Add reconciler-owned types in a new module, likely `src/filing-pipeline/evidence-reconciler.ts`.

Include:

- packet types
- internal helper types for indexes and attachments
- service boundary

### Step 2

Implement a pure reconciliation helper over:

- `SemanticDocument`
- `ReadonlyArray<BlockClassificationRecord>`

The helper should:

- index flattened records by `recordId`
- index classifications by `context.current.blockId`
- compute surviving blocks
- build packet seeds
- attach support and context blocks
- sort blocks by original flattened order

### Step 3

Wrap that helper in an `EvidenceReconciler` Effect service.

Keep the service deterministic and dependency-free for now.

### Step 4

Integrate the reconciler into `src/filing-pipeline/service.ts` after classification.

Recommended pipeline order:

1. semantic projection
2. block classification
3. evidence reconciliation
4. return packets alongside empty `facts`

### Step 5

Extend `PipelineSuccess` with a new `evidencePackets` field.

Keep `blockClassifications` for inspection during this phase rather than replacing it immediately.

### Step 6

Add targeted reconciler unit tests.

Minimum cases:

- useful standalone section becomes a one-block packet
- useful table becomes a one-block packet
- support-only heading attaches to adjacent table packet
- weak-support context is attached without removing standalone useful packet
- orphan strong-support block is promoted to standalone packet
- self-link normalizes to standalone packet
- useless unrelated block is suppressed
- fallback-classified block remains visible in output

### Step 7

Add filing pipeline integration tests.

Minimum checks:

- pipeline returns both `blockClassifications` and `evidencePackets`
- packet contents are deterministic and ordered by document position
- packet usage remains equal to classifier-stage usage for now
- filing still succeeds when some blocks use fallback

## Verification

Required command:

- `bun test`

Recommended additional verification:

- inspect routed packets on a few real filings from `data/`
- confirm contact blocks and legal boilerplate are usually suppressed
- confirm headings and nearby contextual sections attach to useful tables when classifier output says so
- confirm no block is silently lost because of reconciliation-only logic

## Exit Criteria

This phase is complete when:

- a deterministic reconciler exists as its own module and service
- the pipeline emits `evidencePackets`
- packet construction preserves lineage and classifier provenance
- support attachments behave deterministically
- fallback-classified blocks remain visible
- the output is suitable as the next input unit for fact extraction

## Follow-On Work

After this phase, the next natural step is packet-level fact extraction.

That stage should consume `evidencePackets`, not the full filing and not raw classifier outputs.
