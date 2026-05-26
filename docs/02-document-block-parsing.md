# Document Block Parsing

## Goal

This session built the next layer on top of the architecture foundation: a pipeline step that parses cleaned filing HTML into document blocks that later stages can analyze.

The intended role of this step is narrow:

- split a filing into chewable structural blocks
- preserve lineage back to the source HTML
- avoid early relevance filtering or publisher-specific pruning
- leave semantic judgment to downstream analysis

## Key Direction Change

The initial implementation had drifted into corpus-specific cleanup and early classification:

- publisher-specific CSS selectors
- hardcoded text and prefix filters
- regex-based chrome suppression
- cutoff markers that truncated the rest of a document
- table heuristics that rewrote some tables into paragraphs

That approach conflicted with the pipeline philosophy because it removed information before later stages could inspect it.

The direction was corrected during this session:

- the block-parsing step must be conservative
- it must not decide what is interesting
- it must preserve content rather than optimize for the current sample set

## Main Decisions

- renamed the service from `DocumentBuilder` to `DocumentBlockParser`
- renamed its error from `DocumentBuildError` to `DocumentBlockParseError`
- kept the service inside the pipeline slice
- kept segmentation as a separate downstream step
- removed destructive chrome filtering and document truncation from block parsing
- removed table reclassification heuristics from block parsing
- kept XPath and offset-range lineage support
- strengthened tests so lineage is verified, not just present

## Current Parser Behavior

The parser now aims to be a structural parser instead of an early classifier.

It currently:

- parses cleaned HTML into `DocumentBlock`s
- preserves block kinds already present in the model:
  - `heading`
  - `paragraph`
  - `list-item`
  - `table`
- preserves element-backed lineage with:
  - XPath
  - offset range
- preserves text-node-backed chunks with offset ranges when there is no single element that represents the chunk cleanly

## Implementation Changes

### Naming and structure

- `src/filing-pipeline/document-builder.ts` was renamed to `src/filing-pipeline/document-block-parser.ts`
- `DocumentBuilder` became `DocumentBlockParser`
- `documentBuilderLiveLayer` became `documentBlockParserLiveLayer`
- `DocumentBuildError` became `DocumentBlockParseError`

### Tests and test support

- pipeline tests were moved into `src/filing-pipeline/tests/`
- a test helper was added in `src/filing-pipeline/tests/xpath-resolution.ts`
- schema-only files were renamed for consistency:
  - `document.ts` -> `document-schema.ts`
  - `schema.ts` -> `pipeline-schema.ts`

### Lineage verification

Tests now verify:

- the exact XPath string
- the exact offset range
- the exact HTML slice covered by the offset range
- that resolving the XPath against the DOM lands on the intended node

## Parser Design Evolution

### First correction

The first correction removed the corpus-specific filters and turned the service into a conservative block emitter.

That version:

- preserved blocks that had previously been filtered out as chrome
- preserved content after previous cutoff markers
- preserved all tables as tables
- added support for generic leaf containers such as `div`

### Second correction

The parser was then changed from a selector scan to a DOM walk.

The reason was that mixed-content containers were still not represented faithfully. A flat scan could miss text that appears before or after nested block elements.

The DOM-walk version:

- walks the DOM recursively
- emits atomic blocks for headings, paragraphs, preformatted blocks, blockquotes, and tables
- recursively traverses structural containers like `div`, `section`, `article`, `li`, `ul`, and `ol`
- emits offset-based paragraph chunks for free text around nested block elements
- avoids duplicating table content by keeping table descendants out of narrative emission

## Inspection Tooling

`src/inspect-segments.ts` was updated so the current parser output can be inspected manually.

It now prints:

- block counts and segment counts
- block ids and segment ids
- block kinds and segment kinds
- lineage previews for each block and segment
- text previews for manual review

The script can be run with:

```sh
bun run inspect:segments
bun run inspect:segments TRIP_2025_Q4.html
```

## Current State

The codebase now has a dedicated block-parsing step with clearer responsibilities:

- `HtmlCleanup` cleans HTML
- `DocumentBlockParser` parses cleaned HTML into blocks
- `DocumentSegmentation` groups blocks into larger segments

Verification completed during this session:

- `bun run typecheck`
- `bun test`

Latest test status:

- `12 pass`
- `0 fail`

## Open Issue

The updated inspection output exposed a likely regression on real data:

- `TRIP_2025_Q4.html` currently collapses into a single block and a single segment

That suggests the DOM-walk parser is still not splitting some real filings the way it should.

This is the most important follow-up from the session.

## Recommended Next Step

Refine the `DocumentBlockParser` against real filings using `bun run inspect:segments ...` until it produces conservative but useful block boundaries on the full dataset.

The main objective should be:

- preserve information
- avoid duplication where practical
- avoid publisher-specific filtering
- recover meaningful structural boundaries in real filings before any LLM-based classification is added
