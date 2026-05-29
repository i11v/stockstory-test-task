 # Semantic Tree Hardening Phase 3: Wrapper And Chrome Refinement

 ## Objective

 Reduce recurring page chrome and wrapper-driven structural noise without collapsing meaningful narrative or table structure.

 This phase starts only after the highest-confidence noise from Phase 2 is already addressed.

 ## Why This Phase Is Separate

 Wrapper and chrome refinement is more nuanced than transport and tracking suppression.

 The risk here is over-pruning real content because many wrapper-heavy publisher pages mix:

 - real headings
 - narrative paragraphs
 - contact information
 - social/share controls
 - footer and navigation elements
 - adjacent tables and expandable panels

 This phase therefore needs tighter iteration and better regression checks.

 ## Current Problem Patterns

 Repeated especially in:

 - `WEAV_2025_Q4.html`
 - `ZIP_2023_Q4.html`
 - `SKLZ_2025_Q4.html`
 - `WISH_2024_Q1.html`
 - PR Newswire or similar article-style publisher pages

 Common symptoms:

 - header sections such as `Contact Us` and menu trees become top-level narrative output
 - heading sections get polluted by adjacent share controls like `Share`
 - contact, release-version, and more-news panels become narrative sections
 - footer and consent-bundle content survives as regular semantic output
 - button wrappers introduce section artifacts adjacent to tables or expandable panels

 ## Current Implementation Seams

 Primary file:

 - `src/filing-pipeline/semantic-tree.ts`

 Main code paths:

 - `classifyElementKind`
 - `projectNode`
 - `flattenTransparentContainers`
 - `synthesizeDocumentChildren`
 - `renderText`

 ## Scope

 In scope:

 - targeted wrapper-behavior refinement
 - boundary refinement around chrome-heavy wrappers
 - containment of control- and chrome-dominated structures

 Out of scope:

 - publisher-specific rule packs
 - style-based hidden-content heuristics
 - broad text relevance filtering

 ## Implementation Strategy

 ### Track wrapper categories explicitly

 Introduce narrow wrapper categories where repeated corpus evidence justifies it.

 Possible categories:

 - transport wrappers
 - generic transparent content wrappers
 - chrome-prone wrappers such as `header`, `footer`, `nav`, `aside`
 - control wrappers such as `button`

 The exact representation can stay internal to `semantic-tree.ts`.

 ### Refine how wrappers contribute to top-level output

 Candidate adjustments:

 - prevent wrapper-heavy header or footer regions from flattening into top-level narrative output as freely as generic containers
 - stop nearby controls from merging into heading-led sections
 - preserve useful descendant content when present, but avoid emitting clearly chrome-dominated sections

 ### Keep grouping conservative

 The goal is not to produce a human-clean summary.

 The goal is to avoid top-level sections whose main contribution is:

 - navigation
 - sharing controls
 - release metadata widgets
 - contact or more-news sidebars
 - consent-center UI

 ### Avoid broad semantic pruning

 Do not add rules like:

 - drop all contact information
 - drop all footer text
 - drop all publisher branding

 If a rule is added, it should be justified by repeated structural behavior, not by content preference.

 ## Detailed Work Plan

 ### Step 1

 Re-run the upgraded inspection tooling from Phase 1 after Phase 2 lands.

 Produce a focused wrapper backlog that names the remaining repeated categories.

 ### Step 2

 Audit the current contribution of these tags and structures:

 - `header`
 - `footer`
 - `nav`
 - `aside`
 - `button`
 - repeated wrapper stacks around share, contact, version, and more-news blocks

 ### Step 3

 Make the smallest structural adjustment that improves multiple files.

 Acceptable examples:

 - treating a wrapper category as a boundary rather than as transparent content
 - suppressing control-only descendants from section grouping
 - preventing heading sections from inheriting adjacent control wrappers

 ### Step 4

 Re-run inspection on the chrome-heavy files first, then on the full corpus.

 ### Step 5

 Promote accepted fixes into regression tests.

 ## Verification

 Required commands:

 - `bun test src/filing-pipeline/tests/semantic-tree.test.ts`
 - `bun src/inspect-segments.ts WEAV_2025_Q4.html ZIP_2023_Q4.html SKLZ_2025_Q4.html WISH_2024_Q1.html`
 - `bun src/inspect-segments.ts`

 Required outcomes:

 - fewer header- and footer-derived top-level sections
 - fewer share and contact artifacts in heading-led sections
 - materially reduced consent-center and footer bundle leakage
 - preserved body narrative and table structure

 ## Exit Criteria

 Phase 3 is complete when:

 - repeated page chrome is materially reduced across chrome-heavy publisher pages
 - major narrative sections and tables are still preserved
 - no publisher-specific hardcoded rules were introduced

 ## Next Phase Input

 Once wrapper and chrome behavior is stable, the remaining task is to lock the accepted behavior into a compact real-filing regression suite.
