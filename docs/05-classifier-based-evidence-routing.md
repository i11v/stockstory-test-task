# Classifier-Based Evidence Routing

## Problem Statement

The semantic-tree parser is now strong enough to act as the structural foundation of the pipeline, but the pipeline still does not extract facts.

The next stage has to solve a real constraint from the assignment:

- filings can exceed model context windows
- useful evidence is spread across tables and narrative prose
- many blocks are structurally valid but irrelevant to the target facts
- lineage must remain exact and auditable
- token usage and cost must stay bounded

The current semantic-tree output is intentionally conservative. That is the right design for parsing, but it means a downstream extraction stage still needs help deciding which blocks deserve deeper analysis.

The missing step is a routing layer that decides which semantic blocks are worth sending to extraction.

This routing layer should not try to fully solve extraction. It should narrow the search space while preserving recall.

## Why This Stage Exists

Without a routing stage, the pipeline has two bad options:

- run full fact extraction on every flattened block even when most blocks are irrelevant
- handcraft brittle deterministic filters that silently drop evidence

The right next move is a candidate-ranking stage that works on top of `document.flattened` and produces a small set of high-value evidence packets for later extraction.

## Discarded Solutions

### Immediate per-block fact extraction

This is the most natural next step after semantic parsing because each flattened block is far below the model context window.

It is a valid baseline, but it is not a strong enough default design for the main pipeline.

- most blocks do not contain target facts, so cost and token usage grow with document size rather than evidence density
- many facts depend on local context outside the block, especially headings, neighboring narrative, or nearby tables
- scale, period, and GAAP versus non-GAAP distinctions are often anchored in adjacent records
- naive per-block extraction creates many duplicate or conflicting candidate facts that must be consolidated later
- a missed fact is harder to diagnose because the failure could be either extraction quality or missing context

Per-block extraction remains useful as a benchmark, but it should not be the main routing strategy.

### Purely deterministic evidence rules

Examples:

- exact heading matching like `Financial Outlook`
- fixed keyword gates for `revenue`, `EPS`, or `guidance`
- publisher-specific selectors or templates

These rules can help as weak features, but they are not robust enough as the main routing strategy.

- they overfit quickly to the current corpus
- they miss phrasing variation in unseen filings
- they tend to degrade silently through false negatives

### One generic signal-or-no-signal classifier

This is better than brittle rules, but still too blunt.

- a quote block, a guidance section, and a financial table do not look similar
- one binary label encourages shallow shortcuts
- downstream routing is cleaner if the model scores blocks by fact family

The better design is a classifier that predicts multiple evidence families with high recall.

## Design Goal

Build a block-level classifier that scores each flattened semantic record for likely relevance to one or more extraction families.

The classifier is not the final extractor.

Its job is to:

- rank blocks for downstream extraction
- preserve exact lineage from the semantic-tree stage
- reduce context and cost pressure
- avoid brittle hardcoded routing rules
- fail safely by widening candidate selection when uncertain

## Design Principles

### Optimize for recall, not precision

Missing evidence is more damaging than including extra candidates.

The classifier should be used as a high-recall ranker. Downstream extraction can reject irrelevant blocks later.

### Keep routing local and auditable

Every classifier decision should point to a specific flattened record plus neighboring context.

That keeps routing explainable and preserves source lineage naturally.

### Use the semantic tree as the unit of routing

The parser already emits the right primitives:

- narrative sections
- tables
- headings through `headingNodeIds`
- exact offsets and XPaths

The classifier should operate on these records rather than on raw DOM fragments or whole filings.

### Avoid hard negative gates

The classifier should usually rank and threshold, not declare final absence.

If confidence is low or no candidates are found, the pipeline should widen the candidate set.

## Classification Unit

The primary unit should be one flattened record from `SemanticDocument.flattened`.

That gives two main record classes:

- `section`
- `table`

Each record should be classified together with lightweight local context:

- the record text
- the record kind
- heading text for a section, if present
- nearest previous heading-bearing section
- adjacent flattened records
- document metadata such as title

The classifier should not require the full document at inference time.

## Evidence Families

The classifier should predict relevance scores for explicit fact families instead of one generic label.

Recommended initial families:

- `income-statement-metric`
- `segment-metric`
- `guidance`
- `management-quote`

Possible later additions:

- `balance-sheet-metric`
- `cash-flow-metric`
- `share-count-or-buyback`
- `non-gaap-reconciliation`

These labels are about routing, not final fact semantics. A block can score highly for more than one family.

## Model Output

The classifier should return a score per family, not just `0` or `1`.

Suggested output shape:

```ts
type EvidenceFamily =
  | "income-statement-metric"
  | "segment-metric"
  | "guidance"
  | "management-quote"

type BlockEvidenceScore = {
  readonly family: EvidenceFamily
  readonly score: number
}

type ClassifiedBlock = {
  readonly recordId: string
  readonly recordKind: "section" | "table"
  readonly scores: ReadonlyArray<BlockEvidenceScore>
}
```

Using scores instead of hard labels allows:

- top-`k` routing
- threshold tuning by family
- confidence-aware fallback behavior

## Input Representation

Each classifier input should combine the block itself with a narrow context window.

Suggested fields:

```ts
type BlockClassifierInput = {
  readonly fileName: string
  readonly documentTitle: string | null
  readonly recordId: string
  readonly recordKind: "section" | "table"
  readonly headingText: string | null
  readonly recordText: string
  readonly previousRecordText: string | null
  readonly nextRecordText: string | null
}
```

For tables:

- `recordText` should be a compact textual rendering derived from the semantic tree
- nearby heading context matters more than for sections

For narrative sections:

- heading text should be included explicitly when available
- quoted text and executive attribution should remain in the input

This keeps routing tied to semantic records instead of publisher-specific HTML.

## Inference Strategy

The classifier should run on every flattened record in a filing.

Then the routing stage should:

1. score each block for each evidence family
2. keep the top `k` candidates per family
3. keep any block above a minimum family threshold
4. merge overlapping candidates into evidence packets with context
5. widen the candidate set if too few plausible candidates remain

The classifier should be treated as a ranking component, not a final arbiter.

## Evidence Packet Construction

The output of routing should not be raw classifier scores alone. It should be extraction-ready packets.

Suggested shape:

```ts
type EvidencePacket = {
  readonly family: EvidenceFamily
  readonly recordId: string
  readonly recordKind: "section" | "table"
  readonly classifierScore: number
  readonly headingText: string | null
  readonly primaryText: string
  readonly neighborTexts: ReadonlyArray<string>
  readonly sources: ReadonlyArray<{
    readonly type: "xpath" | "offset-range"
    readonly value?: string
    readonly startOffset?: number
    readonly endOffset?: number
  }>
}
```

This packet becomes the unit passed to the later extraction stage.

## Training Data Strategy

The classifier does not need a huge labeled set to be useful, but it does need deliberately chosen labels.

Recommended first pass:

1. manually label flattened records from a small representative subset of filings
2. label at the evidence-family level, not by final normalized fact
3. include both positive and near-miss negatives
4. keep tables and sections both represented

Examples of good positive labels:

- section containing quarter revenue and EPS summary
- table containing condensed statements of operations
- section with explicit guidance ranges
- CEO or CFO quote tied to results or outlook

Examples of important negatives:

- legal boilerplate
- investor relations contact blocks
- reconciliation tables that do not directly support target facts for the first extraction pass
- generic company description paragraphs

The initial dataset can be small if it is reviewed carefully and evaluated for recall.

## Features and Model Shape

The design should stay flexible on the implementation, but the first version should be simple.

Two reasonable options:

### Option A: Prompted classifier using a small LLM

- fastest to implement
- no training pipeline required
- easy to iterate on labels and instructions
- more expensive per filing
- more variable than a trained local model

### Option B: Lightweight trained classifier over block text

- cheaper and more stable at inference time
- easier to calibrate once labeled data exists
- requires a training and evaluation loop

Given the assignment constraints, the best first implementation is likely:

- start with a small prompted classifier for iteration speed
- keep the interface model-agnostic
- graduate to a trained classifier if the routing concept proves useful

Even with a prompted classifier, deterministic features should still be retained as side signals:

- record kind
- numeric density
- currency markers
- percentage markers
- period language
- heading presence

These features can help fallback rules and later evaluation even if the first classifier is prompt-based.

## Thresholding and Fallbacks

The routing stage must fail safely.

Recommended policy:

- keep top `k` blocks per family even if scores are modest
- use family-specific thresholds only to expand candidate sets, not to collapse them aggressively
- if a family yields no strong candidates, widen to nearby heading-bearing sections or top numeric tables
- if downstream extraction returns low confidence, re-run extraction on a widened candidate set

This is the main protection against classifier false negatives.

## Evaluation Plan

The classifier should be evaluated as a retrieval component, not only as a classification component.

Key metrics:

- recall of evidence-bearing blocks by family
- candidate count per filing after routing
- precision among top `k` candidates
- token reduction compared with whole-document prompting
- downstream fact extraction success when using routed packets

Important evaluation rule:

- a classifier with slightly worse precision but meaningfully better recall is usually the better routing model

## Pipeline Integration

Recommended stage order:

1. raw filing HTML
2. semantic-tree projection
3. block classification and evidence routing
4. family-specific extraction over evidence packets
5. fact normalization and consolidation
6. confidence scoring and usage reporting

The classifier stage should add no new lineage system.

It should only reuse the lineage already present on flattened records and package it for extraction.

## Why This Is Better Than Rule-Only Routing

This design still allows rules, but only as weak helpers.

The core routing decision moves from:

- exact hand-coded templates

to:

- block-level evidence likelihood by family

That is a better fit for unseen filings because it is:

- more tolerant of phrasing variation
- less tied to the current sample set
- easier to evaluate quantitatively
- easier to widen safely when uncertain

## Main Risks

- small labeled set may produce unstable thresholds
- a prompted classifier may have inconsistent calibration
- binary labels may hide important ambiguity if the family design is too coarse
- false negatives remain the biggest failure mode

These risks are manageable if the routing layer is treated as a ranker with fallback expansion.

## Recommended First Implementation

1. define a `BlockClassifierInput` model on top of flattened records
2. add a small family-based classifier interface
3. implement a prompt-based classifier that returns family scores
4. build `EvidencePacket`s from top-ranked candidates
5. evaluate routing recall on a small hand-labeled subset
6. only then build the extraction stage on top of those packets

## Exit Criteria

This design is ready to implement when:

- the pipeline can score every flattened record by evidence family
- the routing stage emits a bounded candidate set per family
- lineage is preserved exactly in the emitted packets
- routing recall is measured on a small reviewed subset
- downstream extraction no longer needs to see entire filings
