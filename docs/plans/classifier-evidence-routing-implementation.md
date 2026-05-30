# Classifier Evidence Routing Implementation

## Status

Interview complete. Ready for implementation.

## Objective

Implement a classifier-based evidence routing stage on top of semantic-tree flattened records so downstream extraction sees a small, high-recall set of evidence packets instead of the entire filing or every block.

## Why This Plan Exists

The design direction is captured in `docs/05-classifier-based-evidence-routing.md`.

This file is narrower:

- resolve implementation choices in dependency order
- record the reasons behind those choices
- turn the agreed design into an execution plan

## Scope Boundary

This plan is classifier-first.

That means:

- classifier inputs
- classifier outputs
- classifier prompt contract
- local failure handling
- the minimum signal the reconciler can rely on

It does not try to fully design the reconciler yet.

Reconciler concerns should only be discussed here when they change the classifier contract.

## Decision Log

### Decision 1: Suppression is allowed in v1

- The classifier is allowed to suppress blocks for the first implementation.
- This may be revisited later if recall loss is too high.

Implication:

- the first version can optimize for stronger cost reduction
- evaluation must explicitly measure false negatives because routing can now discard evidence entirely

### Decision 2: Classification remains block-level, with nearby blocks as context

- The classifier operates on one primary block at a time.
- Nearby blocks may be included in the prompt or input representation as supporting context.
- One intended use is allowing a block to be classified as relevant because of neighboring structure, such as a heading paired with a table.

Implication:

- the routing unit stays aligned with flattened records
- context construction becomes part of the implementation surface

### Decision 3: Tables and sections both go through the classifier

- The classifier will run against all blocks.
- Tables are not exempt because some are layout-only or otherwise irrelevant.

Implication:

- the classifier interface must support both `section` and `table`
- context rendering for tables must be handled explicitly

### Decision 4: Relevance means useful evidence contribution, not only direct extractability

- The classifier should identify blocks that contribute useful evidence, even when another block contains the actual final fact value.
- This includes cases like headings, contextual prose, or nearby support for a table.

Implication:

- evidence packets may include supportive context blocks
- labels must not be restricted to value-containing blocks only

### Decision 5: Absence is not yet resolved separately from suppression

- Routing must not make document-level conclusions.
- The classifier is the wrong place to decide things like “this document has no guidance.”
- In practice the document will contain facts, and pushing that decision into routing would make the stage too smart and too coupled to global document state.

Implication:

- routing remains a local block-level system
- document-level absence or consolidation decisions stay downstream

### Decision 6: The first classifier should return richer block-level output, not a binary usefulness label

- A binary result is too lossy because some blocks matter only in relation to adjacent blocks.
- The classifier needs a richer classification that can preserve this relationship-aware usefulness.

Implication:

- the next design step is to define one coherent classification scope
- later deterministic reconciliation may use classifier output to prune, merge, and package evidence

### Decision 7: The classification output is multi-dimensional, not one flat label

- A single flat question is the wrong abstraction.
- The first two dimensions that matter are:
  - usefulness for downstream extraction
  - attachment role relative to nearby blocks
- Relationship-to-nearby-blocks is not the primary question by itself, but it still has to be reflected in the output.

Implication:

- the interface should likely expose separate scores rather than one exclusive class
- reconciliation can stay deterministic if classifier outputs are cleanly separated by dimension

### Decision 8: Usefulness stays a single scalar score

- The usefulness dimension should remain simple.
- The first implementation only needs to filter out completely useless blocks.
- A single usefulness score is enough for that purpose.

Implication:

- richer usefulness ontologies are deferred
- the second dimension carries most of the structural meaning

### Decision 9: Supporting relationships are explicit and directional

- Direction matters for supporting blocks.
- Instead of only labeling a block as `supporting`, the classifier may point to the related block by block id.
- This makes the classifier output more directly consumable by the reconciler.

Implication:

- classifier inputs need stable identifiers for nearby blocks
- classifier outputs need a relation target field
- the first implementation assumes at most one related neighboring block per supporting block

### Decision 10: Attachment logic stays generic across block kinds

- The first implementation should not hardcode support rules by block kind.
- Any block kind may potentially support another if the classifier signals that relationship.

Implication:

- reconciliation should consume declared relationships rather than assume section-to-table only

### Decision 11: Support is only for non-standalone blocks

- Directional support is only needed for blocks that do not bear independent useful information.
- Blocks that are directly useful do not need to emit a support-only relationship.

Implication:

- usefulness and support are not fully symmetric dimensions
- reconciliation can treat support as an attachment signal for otherwise non-standalone blocks

### Decision 12: Relationship scope is immediate-neighbor and one-hop only

- Supporting relationships are limited to immediate neighbors.
- The classifier should not point beyond one hop.

Implication:

- classifier prompts stay compact
- reconciliation can remain simple and local

### Decision 13: Ranking is sufficient for v1

- The classifier does not need globally calibrated thresholds across filings.
- Per-filing ranking is enough for the first implementation.

Implication:

- early evaluation can focus on ranking quality and recall
- threshold calibration can be postponed

### Decision 14: The classifier may declare blocks unrelated

- The classifier should not be forced to attach every weakly contextual block to a neighbor.
- It is allowed to say that a block is unrelated.
- The reconciler should remain deterministic and trust the classifier output.

Implication:

- prompt design must make “no relation” a valid and common outcome
- reconciliation logic can stay simple because it does not need to second-guess relations

### Decision 15: Neighbor context will be passed as structured prompt input

- Nearby blocks should be passed in a compact structured form, such as XML-like markup.
- This structure should include enough information for the classifier to point to neighbor block ids.

Implication:

- prompt/input construction is a first-class implementation concern
- prompt schema should be explicit and stable for debugging

### Decision 16: Usefulness and support are produced in one classifier call

- The first implementation should use a single classifier call per block.

Implication:

- the prompt must jointly express usefulness and optional support linkage
- evaluation should inspect both outputs together

### Decision 17: Prefer information retention over aggressive pruning

- When there is a tradeoff, losing useful information is worse than retaining extra blocks.
- This should guide suppression and relation design even though suppression is allowed in v1.

Implication:

- the first implementation should be biased toward recall when signals are ambiguous

### Decision 18: Useful blocks do not need explicit support links for their own context needs

- A block that is independently useful should remain independently useful.
- Context needed for correct extraction should come from nearby support-only blocks pointing into it.
- For example, a useful table can remain standalone while a heading above it is classified as attached to that table.

Implication:

- support remains a property of non-standalone blocks
- useful blocks do not need a second attachment dimension in v1

### Decision 19: Support links remain untyped in v1

- The first implementation should not add support subtypes such as `heading-context` or `quote-attribution`.
- A tiny subtype ontology is likely to add unnecessary complexity and may confuse the classifier.

Implication:

- reconciliation treats support as a generic local attachment signal
- semantic interpretation of attached context happens later

### Decision 20: Classifier inputs should use semantic-parser block snippets, not plain text summaries

- The classifier should receive the semantic-tree parser result blocks as markup snippets.
- This is preferred over collapsing everything into raw text.

Implication:

- input rendering should preserve enough structure for tables and formatted narrative
- prompt design should clearly distinguish primary and neighboring block snippets

### Decision 21: Support-only blocks preserve standalone lineage in routed output

- Lineage must be preserved.
- Support-only blocks should not be destroyed as independent units even when attached to a target block.

Implication:

- evidence packets should retain per-block source references
- reconciliation may group blocks without erasing their original identities

### Decision 22: Never merge useful neighbors unless it is explicitly needed

- Two adjacent useful blocks should not be merged by default.
- Merging should only happen when it is clearly required.

Implication:

- the reconciler stays conservative
- explicit support relations remain the primary reason to group blocks

### Decision 23: Suppression uses per-filing cutoff in v1

- The first implementation should suppress by per-filing rank cutoff rather than absolute threshold.

Implication:

- score calibration across filings is less important in v1
- evaluation should focus on candidate survival and recall under per-filing pruning

### Decision 24: False attachments are less harmful than missed information

- When forced to trade off, false attachments are the lesser evil.

Implication:

- packet construction can tolerate extra attached context more easily than missing support context

### Decision 25: Usefulness should use an ordinal score in v1

- LLMs are expected to be more consistent assigning an ordinal score than a fake-precise continuous score.

Implication:

- prompt and schema should use a small fixed usefulness scale
- per-filing cutoff will rank on ordinal usefulness first

### Decision 26: Support uses a scored link, not a pure boolean

- Support should still use a score.
- A support-only block may point to one related neighbor and provide a support score for that link.

Implication:

- classifier output needs both `targetBlockId` and `supportScore`
- reconciliation can prefer stronger local links when needed

### Decision 27: Useful and support-only are mutually exclusive

- A block should not be both independently useful and support-only in the first implementation.

Implication:

- schema validation can enforce this contract
- prompt instructions should make the exclusivity explicit

### Decision 28: Per-filing cutoff acts on usefulness, but linked low-signal blocks may survive

- Detached low-signal blocks should not survive.
- Low-signal blocks may survive if they are linked as support to a kept neighbor.

Implication:

- pruning is usefulness-led
- support links can rescue otherwise low-utility context blocks

### Decision 29: Neighbor context should be explicit as previous and next blocks

- The prompt should explicitly expose the immediate neighbors as `previous` and `next`.

Implication:

- directional support becomes easier to express and validate
- prompt format stays stable and compact

### Decision 30: No minimum survivor count in v1

- The first implementation should not optimize for unlikely low-signal filings by forcing a minimum number of survivors.

Implication:

- the initial design stays simpler
- rare edge cases can be handled later if they appear in evaluation

### Decision 31: Classification happens before any pruning

- All blocks pass through the classifier.
- The reconciler should not miss blocks because of pre-classification filtering.

Implication:

- routing is a two-step process: classify all blocks, then reconcile/prune
- support-rescue logic can only happen after the full per-block classification pass

### Decision 32: Usefulness uses an ordinal `0..2` scale

- The first implementation should use usefulness scores `0`, `1`, and `2`.

Interpretation:

- `0`: useless, safe to suppress unless rescued
- `1`: maybe useful or weak signal
- `2`: clearly useful

Implication:

- pruning and ranking can remain simple and discrete
- prompt examples should anchor each bucket clearly

### Decision 33: Support uses the same ordinal `0..2` scale plus `targetBlockId`

- Support links should use the same ordinal scale as usefulness.
- A support-only block may point to one target neighbor by block id.

Implication:

- classifier output schema should include `supportScore` and optional `targetBlockId`
- reconciliation can compare support strengths without introducing a second scoring convention

### Decision 34: Multiple support-only blocks may attach independently to the same useful block

- If two support-only blocks point to the same useful block, both should attach independently.

Implication:

- evidence packets may be star-shaped around a primary block
- reconciliation should not collapse support blocks just because they share a target

### Decision 35: Self-links are handled by the reconciler

- Self-links do not need to be schema-invalid.
- The reconciler will handle them.

Implication:

- classifier output validation can stay lighter
- the reconciler needs explicit guardrails for self-links and malformed relations

### Decision 36: Non-neighbor support targets are full classifier failures

- If the classifier emits a support link to a non-neighbor block id, that should be treated as a full classifier failure for that block.

Implication:

- the prompt contract is strict around `previous` and `next`
- output parsing and validation should reject off-contract relation targets

### Decision 37: Classifier responses include rationale

- The classifier response should include machine-readable fields plus a short rationale.

Implication:

- inspection tooling can expose classifier reasoning during tuning
- response parsing needs to separate required fields from free-text explanation

### Decision 38: Classifier failures are local to the block

- A classifier failure for one block should not fail the whole filing.

Implication:

- routing remains fault-tolerant at the filing level
- error handling should downgrade or recover per block

### Decision 39: Local classifier fallback sets `usefulness=1`

- If classification fails locally, the fallback should set `usefulness=1`.

Implication:

- the fallback is conservative without forcing every failed block to survive as clearly useful
- reconciler and cutoff logic must handle fallback-classified blocks explicitly

### Decision 40: Use one prompt template for all block kinds

- The first implementation should use a single prompt for both sections and tables.
- The classifier service boundary and prompt wording should stay unified.

Implication:

- prompt examples must cover both narrative and table snippets
- block kind still needs to be passed so the model can interpret the snippet correctly

### Decision 41: Do not pass lineage metadata into the classifier

- XPath and offsets should not be included in classifier input.

Implication:

- classifier input remains focused on semantic content and local neighbor structure
- lineage remains for downstream audit and packet construction only

### Decision 42: The first evaluation focus is packet quality through inspection

- Before optimizing numerical retrieval metrics, the first implementation should inspect packet quality directly.

Implication:

- inspection tooling should be extended to show classifier outputs and routed packets clearly
- early iteration prioritizes qualitative review over benchmark scores

### Decision 43: Plan for an evaluation harness with reviewed labels

- An evaluation solution such as Evalite may be adopted.
- The intended loop is to review classifier outputs against manually labeled blocks.

Implication:

- the implementation should keep classifier output serializable and easy to snapshot into eval fixtures
- reviewed labels can follow the first inspectable implementation rather than block initial coding

### Decision 44: Reconciler design is mostly deferred unless it changes classifier contract

- Questions about sorting, packet construction shape, cutoff mechanics, and merge policy are mostly reconciler concerns.
- They should only be resolved here when they affect what the classifier must emit.

Implication:

- the classifier design should stay small and stable
- future reconciler work should consume the classifier contract rather than expand it retroactively

### Decision 45: Classifier output should be sufficient for a one-pass reconciler

- Even though the reconciler is out of scope here, the classifier contract should not prevent a one-pass deterministic reconciler.

Implication:

- outputs should remain explicit, local, and machine-readable

### Decision 46: Inspection should prioritize false positives first

- For the first inspection loop, false positives are the most important failure mode to surface.

Implication:

- inspection views should make it easy to see why a noisy block survived or attached

### Decision 47: Do not add an explicit class enum

- The usefulness score is enough.
- The classifier contract should avoid an extra explicit class enum.

Implication:

- class semantics must be inferred from the score fields and optional target block id
- schema validation should focus on score combinations rather than enum values

### Decision 48: Scores are always present

- Score fields should be required for all classifier outputs.

Implication:

- parsing stays uniform across block outcomes
- the reconciler can consume a dense schema without optional score fields

### Decision 49: Rationale is limited to one sentence

- The classifier rationale should be one sentence.

Implication:

- rationale remains useful for inspection without dominating token cost
- prompt instructions should constrain length explicitly

### Decision 50: The rationale should quote evidence snippets

- The classifier rationale should include quoted evidence from the current block or its neighbors.

Implication:

- inspection becomes more useful for debugging false positives
- the prompt should explicitly ask for short quoted support in the rationale

### Decision 51: Block kind is passed as an explicit top-level field

- The block kind should be passed outside the markup snippet.

Implication:

- one unified prompt can still provide explicit modality context
- input schema should separate metadata from snippet payload

### Decision 52: Do not use file name as classifier context

- File names should not be trusted and should not be used as semantic classifier context.

Implication:

- classifier inputs remain local and content-driven

### Decision 53: Prefer `support` over `useful` when the block is ambiguous

- When a block could be interpreted either as support or as standalone useful content, the prompt should prefer support.

Implication:

- support-first tie breaking becomes part of the prompt contract
- reconciliation should expect a conservative tendency toward local attachment

### Decision 54: Support-only means `supportScore > 1` with a required target block id

- A block is support-only when `supportScore > 1` and `targetBlockId !== null`.

Implication:

- weak support scores do not create support-only blocks
- support-only classification remains explicit enough without a separate enum

### Decision 55: Independently useful means `usefulness > 1` and `supportScore <= 1`

- A block is independently useful when `usefulness > 1` and `supportScore <= 1`.

Implication:

- weak support signals do not block standalone survival
- prompt examples should anchor this pattern clearly

### Decision 56: `targetBlockId` is required whenever a block supports something

- If a block needs to support something, `targetBlockId` is required.

Implication:

- support without a concrete local target is invalid output
- the prompt should make this contract explicit

### Decision 57: Missing target on support is a local classifier failure

- If the model emits support without a target block id, that is a classifier failure for the block.

Implication:

- fallback handling should trigger for this malformed pattern
- reconciliation should never see incomplete support links

### Decision 58: Rationale is always required

- Every classifier output must include a rationale.
- The rationale should remain short, but it is mandatory even for irrelevant blocks.

Implication:

- prompt and output validation must require a rationale field
- inspection stays consistent across all block outcomes

### Decision 59: The prompt should use explicit examples

- Examples are preferred and should be included in the prompt contract.

Implication:

- prompt design should include valid score-pattern examples
- examples should cover useful, support-only, irrelevant, and malformed-edge avoidance

### Decision 60: Classifier output must be validated before downstream use

- The implementation must verify classifier output before passing it downstream.

Implication:

- parsing and validation are part of the classifier stage, not optional tooling
- malformed outputs should be converted into local classifier failures and fallback values

### Decision 61: Use parallel per-block calls with global request limiting

- Blocks should be classified through parallel LLM calls.
- The system needs a global request limit because multiple pipelines may run in parallel and each pipeline may itself fan out classifier calls.

Implication:

- classifier implementation needs concurrency control at the LLM-call layer
- batching multiple blocks into one prompt is not the preferred v1 strategy

### Decision 62: Optimize for throughput in pipeline execution, but start in isolated testing

- The classifier will first be tested in isolation against hand-picked examples.
- Once integrated, the real pipeline implementation should optimize for throughput.

Implication:

- the classifier should exist as a standalone service before pipeline integration
- isolation and pipeline modes should reuse the same contract

### Decision 63: Retry once before local fallback

- On malformed or failed classifier output, retry before falling back.

Implication:

- the classifier stage needs explicit retry policy
- local fallback remains the terminal recovery behavior

### Decision 64: Validation is schema-only at the classifier stage

- The classifier stage validates schema shape, not the full semantic contract.
- Mutual exclusivity and other higher-level invariants stay in prompt instructions and later reconciliation.

Implication:

- classifier validation remains lighter
- some contract enforcement intentionally moves downstream

### Decision 65: Evals and inspection will rely on an existing solution that already exposes inputs

- For inspection and evals, an existing solution such as Evalite will be used.
- Because input visibility already exists there, the classifier implementation does not need bespoke input-inspection UX first.

Implication:

- classifier outputs should be easy to serialize into external eval tools
- custom inspection work can focus more on routing artifacts than on reproducing prompt inputs

### Decision 66: Prompt examples should be adapted from real filings

- Prompt examples should be adapted from real filing snippets rather than being purely synthetic.

Implication:

- examples stay realistic without copying the full corpus style blindly
- prompt assets should be curated carefully to avoid overfitting to one narrow pattern

### Decision 67: The classifier should be a standalone service first

- The first implementation should expose the classifier independently before integrating it into the full pipeline.

Implication:

- service boundaries should support isolated execution against selected blocks or filings
- integration into the main filing pipeline becomes a second step, not the first

### Decision 68: The classifier service operates on flattened records only

- The classifier service should accept flattened semantic blocks, not raw filings.
- Existing pipeline stages remain responsible for building semantic-tree output.

Implication:

- the classifier stays coherent with the current architecture
- debug and eval tooling should feed the service flattened records or derived per-block contexts

### Decision 69: The smallest service unit is a block context

- The classifier service works with blocks.
- The pipeline decides what blocks to feed into the service and stores the results.

Implication:

- service input should be one primary block plus explicit neighbor context
- filing-wide orchestration stays outside the classifier service

### Decision 70: Classifier I/O uses JSON envelopes around markup snippets

- Input should be a JSON envelope that wraps HTML markup and block metadata.
- Output should follow the same overall style.

Implication:

- the classifier contract stays machine-readable and aligned with the existing pipeline data flow
- markup snippets remain embedded payloads rather than being converted to plain text first

### Decision 71: Classifier output is flat JSON

- The response shape should be flat rather than nested.

Implication:

- prompt instructions and validation stay simple
- output parsing remains lightweight

### Decision 72: Retry first with the same main classification flow

- Retry before fallback remains the policy.
- There is no separate repair-flow design decision yet.

Implication:

- the first implementation should stay simple and prototype-driven

### Decision 73: The standalone deliverable is a service usable from an eval solution

- The first integration target is an evaluation solution rather than a bespoke standalone script-first UX.

Implication:

- the classifier service interface and serialization matter more than CLI surface area

### Decision 74: Prompt examples stay inline in the first implementation

- Prompt examples should live inline initially.

Implication:

- prompt iteration stays fast during early prototyping
- prompt asset extraction can happen later if needed

### Decision 75: `supportScore = 0` means no support, `supportScore = 1` means weak relation

- `0` means no support relation.
- `1` means weak relation.
- Only `supportScore > 1` creates a support-only block.

Implication:

- the reconciler may inspect weak relation signal later, but v1 support-only semantics remain strict

### Decision 76: The classifier either returns a result or fails

- Fallback may be owned by the pipeline or caller.
- The classifier service itself should either return a valid result or fail with an error.

Implication:

- the service contract stays clean
- fallback provenance does not need to be encoded into classifier output

### Decision 77: Use the markup snippet already produced by the parser

- The classifier should consume the same markup snippet already produced by the semantic parser.
- No additional normalization layer is introduced in v1.

Implication:

- classifier input stays coherent with existing parser output
- implementation risk stays lower because no second rendering path is added

## Agreed Classifier Contract

### Input unit

- one primary flattened record
- immediate `previous` neighbor when present
- immediate `next` neighbor when present
- block ids for all three slots
- explicit top-level `kind` per block
- markup snippets exactly as already produced by the parser
- no lineage metadata
- no file-name-derived semantics

### Output fields

Flat JSON response:

```ts
type BlockClassificationResult = {
  readonly usefulness: 0 | 1 | 2
  readonly supportScore: 0 | 1 | 2
  readonly targetBlockId: string | null
  readonly rationale: string
}
```

### Output semantics

- independently useful: `usefulness > 1 && supportScore <= 1`
- support-only: `supportScore > 1 && targetBlockId !== null`
- irrelevant or weak: everything else
- `supportScore = 0`: no support
- `supportScore = 1`: weak relation
- `supportScore > 1`: strong enough to be support-only

### Prompt contract

- one unified prompt for all block kinds
- input envelope is JSON containing current block and explicit `previous` / `next` neighbors
- rationale is mandatory and limited to one sentence
- rationale should quote short evidence snippets
- examples stay inline in code and are adapted from real filings
- when ambiguous between `support` and `useful`, prefer `support`

### Validation and failure handling

- validate schema before downstream use
- schema validation only at classifier stage
- semantic invariants beyond schema stay in prompt instructions and later reconciliation
- non-neighbor `targetBlockId` is a classifier failure
- support without `targetBlockId` is a classifier failure
- classifier failures are local to the block
- classifier call should retry once before surfacing an error
- classifier service itself returns a valid result or fails; fallback can live outside the service

### Operational model

- classify every block before any pruning
- use parallel per-block LLM calls
- guard total concurrent requests globally across pipelines
- optimize for throughput in the real pipeline
- first run the classifier in isolation against hand-picked examples
- expose the classifier as a standalone service suitable for an eval harness

## Open Questions

Classifier-specific questions are mostly resolved.

Remaining open items belong mainly to the reconciler and evaluation layers:

- exact per-filing cutoff policy inside the reconciler
- whether support-only blocks with no surviving target are dropped or promoted by the reconciler
- exact inspection surface for routed packets after classifier integration
- when to adopt Evalite and how reviewed labels are stored

## Implementation Steps

### Step 1: Add classifier types and service boundary

- add a classifier input type for one primary block plus optional `previous` and `next` neighbors
- add a flat classifier output type with `usefulness`, `supportScore`, `targetBlockId`, and `rationale`
- add a new pipeline-owned classifier service that accepts block contexts and returns validated classifier results or fails

### Step 2: Add prompt builder and inline examples

- build a single prompt template for both sections and tables
- format block contexts as JSON envelopes containing top-level metadata and parser-produced markup snippets
- embed a small set of inline examples adapted from real filings
- document the scoring semantics directly in the prompt

### Step 3: Add LLM invocation with retry and global concurrency control

- implement one-call-per-block classification
- add one retry before surfacing block-level classifier failure
- ensure calls participate in a global request limiter so concurrent pipelines cannot exceed provider rate limits

### Step 4: Add schema validation and strict block-level error handling

- parse the flat JSON response
- validate required fields and basic schema shape
- reject malformed outputs such as missing rationale or invalid JSON
- reject non-neighbor `targetBlockId` values as classifier failures
- reject support outputs without a target block id as classifier failures

### Step 5: Build isolated evaluation entrypoints

- expose the classifier service so it can run on hand-picked block contexts outside the full filing pipeline
- keep outputs serializable for Evalite or a similar eval harness
- prefer service-first integration over building bespoke CLI UX in v1

### Step 6: Add inspection-friendly output

- make sure classifier outputs include the one-sentence rationale with quoted evidence
- support easy inspection of false positives first
- keep raw classifier inputs and outputs easy to hand to the chosen eval solution

### Step 7: Integrate the service into the pipeline later

- leave filing-wide orchestration to the pipeline
- have the pipeline decide which block contexts to send and how to store results
- keep reconciler decisions separate from the classifier implementation work

## Verification

### Immediate verification

- typecheck passes
- `bun test` passes
- hand-picked block contexts can be classified in isolation
- malformed outputs fail locally without failing the whole filing run
- retry path works for a forced malformed-output case

### Inspection verification

- review classifier outputs on selected real-filing examples
- prioritize false positives during review
- confirm rationale sentences quote the local evidence that drove the decision
- confirm support-only blocks only target immediate neighbors

### Early eval verification

- serialize classifier inputs and outputs cleanly into the chosen eval solution
- review manually labeled blocks against classifier outputs before pipeline integration

### Integration verification

- multiple concurrent pipelines respect the global request limiter
- classifier service can be called for every flattened block in a filing without architectural changes to the parser
