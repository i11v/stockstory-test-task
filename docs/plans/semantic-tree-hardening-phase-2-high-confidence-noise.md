 # Semantic Tree Hardening Phase 2: High-Confidence Noise

 ## Objective

 Remove the highest-confidence repeated noise categories from semantic output while preserving raw-HTML lineage semantics and the single-service parser boundary.

 This phase should focus only on changes that are strongly justified by corpus evidence.

 ## Target Categories

 This phase covers three categories:

 - SEC transport and envelope markup leaking into sections
 - `noscript` and tracking content surviving projection
 - obviously useless synthesized sections such as empty sections, page-number-only sections, and standalone control-only sections like `Expand`

 These are the safest and highest-value hardening wins.

 ## Current Implementation Seams

 Primary files:

 - `src/filing-pipeline/semantic-tree.ts`
 - `src/filing-pipeline/tests/semantic-tree.test.ts`

 Main code paths:

 - `DENIED_TAG_NAMES`
 - `projectNode`
 - `flattenTransparentContainers`
 - `synthesizeDocumentChildren`
 - `buildFlattenedRecords`

 ## Scope

 In scope:

 - narrow transport-wrapper handling
 - narrow deny-list expansion for repeated tracking noise
 - conservative filtering of trivial synthesized sections

 Out of scope:

 - generalized publisher-chrome handling beyond obvious control-only artifacts
 - new pipeline stages
 - hidden-content heuristics based on style or visibility
 - publisher-specific rules

 ## Category A: SEC Envelope And Transport Wrapper Leakage

 ### Problem

 SEC-style exhibit files currently project transport-level tags such as:

 - `document`
 - `type`
 - `sequence`
 - `filename`
 - `description`

 Their envelope text can then become top-level narrative sections.

 Representative files:

 - `BLND_2025_Q4.html`
 - `COHU_2025_Q4.html`
 - `TRIP_2025_Q4.html`
 - `TSM_2024_Q2.html`
 - `INFA_2025_Q3.html`
 - `MXL_2025_Q4.html`
 - `VRM_2024_Q3.html`

 ### Implementation Direction

 Introduce a narrow transport-wrapper policy inside `SemanticTreeProjector`.

 Likely shape:

 - define a transport-wrapper tag set
 - treat these wrappers differently from generic containers
 - suppress envelope-owned text such as file metadata fragments from semantic output
 - preserve actual descendant filing content inside the real exhibit body

 Constraints:

 - no source rewriting
 - no lineage changes for retained descendants
 - no one-off per-file branching

 ### Verification

 Confirm that selected SEC files no longer begin with flattened sections dominated by envelope fragments such as `EX-99.*`, sequence numbers, or filenames.

 ## Category B: `noscript` And Tracking Suppression

 ### Problem

 Tracking pixels currently survive projection through `noscript` and become semantic sections.

 Representative files:

 - `TRIP_2025_Q4.html`
 - `COHU_2025_Q4.html`

 ### Implementation Direction

 Expand `DENIED_TAG_NAMES` to include `noscript` unless inspection reveals a meaningful counterexample.

 Keep the change narrow.

 ### Verification

 Confirm that flattened output no longer contains:

 - standalone tracking-pixel sections
 - raw serialized `<img ...>` tracking text

 ## Category C: Trivial Section Artifact Suppression

 ### Problem

 Section synthesis currently emits clearly low-value sections such as:

 - empty sections
 - page-number-only sections like `1`, `2`, `6`, `7`, `8`, `9`
 - standalone `Expand` sections

 ### Implementation Direction

 Add conservative post-synthesis guards.

 Likely shape:

 - render candidate section text using the existing text renderer or a small dedicated helper
 - identify sections that are trivially useless
 - prune them before final tree serialization and flattened record creation, or prune them immediately after synthesis but before flattening

 Allowed patterns in this phase:

 - empty text
 - page-number-only text
 - control-only text where the section is clearly a standalone UI artifact

 Not allowed in this phase:

 - broad semantic judgments like dropping sections because they look unimportant

 ### Verification

 Confirm on representative files that:

 - no empty flattened section records remain
 - standalone page-number sections are gone
 - standalone `Expand` records are gone

 ## Implementation Sequence

 ### Step 1

 Add corpus-derived tests for the current broken behavior before changing the parser, if the assertions can be written coarsely enough.

 ### Step 2

 Implement transport-wrapper handling.

 ### Step 3

 Add `noscript` suppression.

 ### Step 4

 Add trivial-section suppression.

 ### Step 5

 Re-run corpus inspection and confirm improvement across multiple files.

 ## Verification

 Required commands:

 - `bun test src/filing-pipeline/tests/semantic-tree.test.ts`
 - `bun src/inspect-segments.ts`

 Required outcomes:

 - transport-envelope sections materially reduced
 - `noscript` tracking eliminated from semantic output
 - empty and trivial section artifacts materially reduced

 ## Exit Criteria

 Phase 2 is complete when:

 - the highest-confidence noise categories are removed or materially reduced
 - no regression is visible in table preservation or heading preservation
 - real-filing tests cover each accepted rule at a coarse structural level

 ## Next Phase Input

 Remaining issues after this phase should be mostly wrapper- and publisher-chrome-related rather than obvious transport or tracking noise.
