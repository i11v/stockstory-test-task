 # Semantic Tree Hardening Phase 4: Real-Filing Regression Suite

 ## Objective

 Turn accepted hardening behavior into durable regression protection using a compact set of real filings from `data/`.

 This phase should follow the parser changes from Phases 2 and 3.

 ## Why This Phase Matters

 Manual inspection is required to discover categories, but inspection alone is not enough to keep behavior stable.

 Once a hardening rule is accepted, the parser should have tests that protect against:

 - reintroducing known noise
 - regressing section quality
 - breaking table preservation
 - accidentally weakening lineage behavior

 ## Current Test State

 Existing semantic-tree coverage in `src/filing-pipeline/tests/semantic-tree.test.ts` is synthetic and useful, but not sufficient for this hardening phase.

 Missing coverage:

 - corpus-derived noise suppression checks
 - corpus-derived section quality checks
 - corpus-derived bounded structural assertions

 ## Scope

 In scope:

 - adding compact real-filing tests
 - keeping assertions coarse and durable
 - extending existing semantic-tree test coverage or adding adjacent corpus-focused tests

 Out of scope:

 - giant tree snapshots
 - exact whole-document shape assertions that will become brittle

 ## Test Fixture Selection

 Pick a compact set of representative files that cover the accepted hardening rules.

 Recommended categories:

 - transport-heavy SEC exhibit: one of `BLND`, `TRIP`, `COHU`, `TSM`, `INFA`, `MXL`, `VRM`
 - `noscript` tracking case: `TRIP` or `COHU`
 - chrome-heavy publisher page: `ZIP`, `WEAV`, or `SKLZ`
 - narrative article-style page: one cleaner article file
 - table-heavy file: one filing with strong table output to protect table counts and preservation

 Keep the set small enough that test failures remain easy to interpret.

 ## Assertion Strategy

 Prefer coarse structural assertions over snapshots.

 Good assertions:

 - selected files do not produce flattened sections containing known transport envelope fragments as standalone top-level noise
 - selected files do not produce flattened sections containing raw tracking `<img` text
 - selected files do not contain empty flattened section records
 - selected files do not contain standalone `Expand` section records where the hardening rule intends to suppress them
 - selected files preserve at least the expected number of tables, or a bounded range where exact counts are too fragile
 - selected files preserve key headings
 - representative nodes still have lineage slices that map back to the original HTML correctly

 Avoid:

 - exact full-tree snapshots
 - exact section counts for unstable documents unless the count is genuinely stable
 - assertions that depend on incidental ordering when only presence matters

 ## Implementation Plan

 ### Step 1

 Decide whether to extend `src/filing-pipeline/tests/semantic-tree.test.ts` or create a separate corpus-focused test file such as `semantic-tree.corpus.test.ts`.

 Prefer a separate file if that keeps the synthetic and corpus-derived concerns clearer.

 ### Step 2

 Build small reusable helpers for:

 - reading fixture HTML from `data/`
 - building a semantic document through `SemanticTreeProjector`
 - extracting flattened sections and tables
 - running repeated structural assertions

 ### Step 3

 Add one test per accepted hardening category.

 Candidate test groups:

 - suppresses SEC envelope noise on representative SEC exhibit files
 - suppresses `noscript` tracking output on representative files
 - suppresses empty or trivial sections on representative files
 - reduces page chrome artifacts on representative publisher-hosted files
 - preserves table output and key headings on representative filings
 - preserves lineage slices on representative nodes after hardening

 ### Step 4

 Review the suite for brittleness.

 Tighten or relax assertions so they catch real regressions without blocking legitimate parser improvements.

 ## Verification

 Required command:

 - `bun test`

 Also run:

 - `bun src/inspect-segments.ts`

 The test suite and inspection output should tell the same story.

 ## Exit Criteria

 Phase 4 is complete when:

 - a compact real-filing regression suite exists
 - accepted hardening rules are covered by targeted tests
 - the suite passes reliably
 - further parser tuning can proceed with confidence

 ## Long-Term Maintenance Rules

 After this phase:

 - every accepted new hardening rule should come with a regression assertion
 - avoid snapshotting giant trees even if it seems faster initially
 - prefer one representative file per category over many redundant fixtures
