 # Semantic Tree Hardening Phase 1: Inspection Tooling

 ## Objective

 Upgrade the inspection loop so parser hardening decisions are driven by corpus-wide evidence instead of spot checks.

 This phase does not change parser behavior directly unless a tiny inspection-only helper is needed to expose existing structure.

 ## Why This Phase Comes First

 The current parser already has the right service boundary, but the current inspection tooling is still preview-oriented.

`scripts/inspect-segments.ts` currently:

 - reads selected files
 - prints top-level node previews
 - prints flattened record previews
 - reports high-level section and table counts

 It does not yet provide:

 - automatic full-corpus execution
 - suspicious-category counts
 - short-section and empty-section reporting
 - wrapper and tag frequency visibility
 - easy before/after comparison for parser tuning

 Hardening should not proceed category by category until this loop is better.

 ## Current Implementation Seams

 Primary files:

- `scripts/inspect-segments.ts`
 - `src/filing-runner/source.ts`
 - `src/filing-pipeline/document-schema.ts`
 - `src/filing-pipeline/semantic-tree.ts`

 Existing useful dependency:

 - `FilingSource.listTopLevelHtmlFiles` already exists in `src/filing-runner/source.ts`

 ## Scope

 In scope:

- improving `scripts/inspect-segments.ts`
 - adding automatic corpus enumeration
 - adding hardening-oriented summaries and suspicious-pattern reporting
 - keeping the script useful for both all-files and targeted single-file debugging

 Out of scope:

 - parser behavior changes
 - deny-list changes
 - section-synthesis changes
 - regression-test changes except for any lightweight test coverage around the script if the repo already supports it cleanly

 ## Required Outputs

 The inspection script should support both modes:

 - no-arg mode: inspect the full `data/` corpus
 - explicit file mode: inspect only the selected files

 It should report, per file:

 - top-level node count
 - flattened record count
 - section count
 - table count
 - counts by top-level node kind
 - counts by flattened record kind
 - short-section count
 - empty-section count
 - page-number-only section count
 - control-only section count such as `Expand`

 It should also support optional suspicious reporting for records or nodes matching patterns like:

 - `EX-99`
 - raw `<img`
 - `noscript`
 - transport wrapper ancestry such as `document`, `type`, `sequence`, `filename`, `description`
 - page chrome ancestry such as `header`, `footer`, `nav`

 Useful additional reporting:

 - longest sections by rendered text length
 - shortest non-empty sections by rendered text length
 - repeated wrapper or tag-name counts when they are present in suspicious output

 ## Implementation Plan

 ### Step 1

Refactor `scripts/inspect-segments.ts` so file selection is separate from output formatting.

 Target shape:

 - one function to resolve selected files
 - one function to inspect one file
 - one function to format summary output
 - small helpers for suspicious-category classification

 ### Step 2

 Add full-corpus mode by calling `FilingSource.listTopLevelHtmlFiles(dataDirectory)` when no CLI args are provided.

 Preserve explicit filename mode for focused debugging.

 ### Step 3

 Add record-level classification helpers for section quality and suspicious content.

 Candidate helper categories:

 - `isEmptySectionText`
 - `isPageNumberOnlyText`
 - `isControlOnlyText`
 - `containsRawMarkupText`
 - `containsEnvelopeText`

 These helpers are only for reporting in this phase.

 ### Step 4

 Add ancestry- or lineage-based suspicious reporting using existing XPath lineage.

 Candidate checks:

 - any XPath containing `/document[`, `/type[`, `/sequence[`, `/filename[`, `/description[`
 - any XPath containing `/noscript[`
 - any XPath containing `/header[`, `/footer[`, `/nav[`

 ### Step 5

 Add a concise per-file summary followed by optional detailed suspicious sections.

 The output should remain readable across the whole corpus.

 ## Verification

 Required checks:

- run `bun scripts/inspect-segments.ts`
- run `bun scripts/inspect-segments.ts BLND_2025_Q4.html TRIP_2025_Q4.html ZIP_2023_Q4.html`

 Success criteria:

 - the script runs on all files without manual file listing
 - suspicious categories are visible without reading the whole preview dump
 - the output makes it obvious which categories recur across the corpus

 ## Exit Criteria

 Phase 1 is complete when:

 - full-corpus inspection is one command
 - repeated pathologies can be counted, not just noticed manually
 - the output is good enough to drive parser changes category by category

 ## Next Phase Input

 This phase should produce a short baseline backlog with at least these named categories:

 - SEC envelope and transport wrapper leakage
 - `noscript` and tracking leakage
 - empty or trivial sections
 - page chrome and control-only sections
