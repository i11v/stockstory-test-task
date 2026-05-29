# Semantic Tree Pipeline Redesign

## Goal

Replace the current multi-step HTML cleanup and block parsing pipeline with a single pipeline-owned work unit that projects raw filing HTML into a semantic tree.

The new design is meant to be a better foundation for downstream extraction from both prose and tables while preserving exact source lineage back to the original HTML.

## Why The Current Design Needs To Change

The current design evolved into three separate steps:

- HTML cleanup
- document block parsing
- document segmentation

That shape helped establish the initial backbone, but it has important drawbacks that now outweigh its benefits.

## Drawbacks Of The First Design

### Cleanup rewrites the source before parsing

- The cleanup step serializes modified HTML.
- That means later offsets and structure are derived from a transformed document, not the original filing input.
- This conflicts with the requirement that lineage support exact verification against the source filing.

### Cleanup and parsing split one logical concern across multiple services

- Cleanup and structural parsing are tightly related concerns.
- Splitting them creates an artificial boundary around logic that really belongs to one projection pass.
- That boundary leaks implementation details into the pipeline shape and makes the design harder to extend cleanly.

### The parser emits a flat block list too early

- The current parser reduces the DOM into flat `DocumentBlock`s.
- Important intermediate structure is lost before downstream steps can use it.
- This makes later logic more heuristic-driven because it must reconstruct relationships that were already present in the DOM.

### Segmentation is operating on already-reduced data

- The segmentation step groups flat blocks after the richer DOM structure has already been discarded.
- This makes section boundaries and grouping behavior more fragile than necessary.
- It also makes it harder to support richer node types later, such as nested lists, quotes, or structured tables.

### The design encourages repeated interpretation passes

- The current flow effectively asks separate steps to interpret the same document structure in sequence.
- Each pass makes local decisions with less context than the original DOM provided.
- This increases fragility and makes the overall parser less scalable as more extraction needs are added.

### DOM lineage is not preserved as a first-class runtime concept

- Current outputs preserve XPath and offsets, which is useful.
- But the pipeline does not preserve a direct runtime link from semantic output nodes back to the source DOM nodes.
- That makes later recovery of omitted details harder than it should be.

## New Direction

The pipeline should have a single service that accepts raw HTML and returns a semantic tree built from that original input.

This service owns the full transformation from:

- raw HTML string
- to Cheerio DOM
- to projected semantic tree
- to flattened downstream-ready view derived from that tree

The service boundary should stay singular. Closely related internal passes can exist inside the service, but they should not become separate public pipeline services.

## Core Design Principles

### Original HTML is the source of truth

- All lineage offsets must refer to the original raw input HTML.
- Offsets are string positions, not byte offsets.
- The design must never depend on offsets from rewritten or normalized HTML.

### Projection replaces cleanup

- The old cleanup step goes away.
- The new approach does not rewrite HTML before parsing.
- Instead, the DOM walk applies pure projection rules over the parsed DOM.
- For now, projection should conservatively ignore `<script>` and `<style>` elements.
- The initial filtering strategy should be a deny list, not an allow list.
- Comments and empty nodes should be dropped in the initial version.
- Inline attributes such as `style` or `onclick` are not needed in the semantic tree.

### Preserve conservatively

- The semantic tree should preserve content rather than aggressively filter it.
- Hidden-content heuristics are out of scope for now.
- The pipeline should optimize for extraction correctness and recoverability, not for a human-friendly summary tree.

### Tree first, flatten later

- The semantic tree is the canonical internal representation.
- Downstream extraction should rely on a flattened view derived from the tree, not on the raw DOM and not on the old flat block list.
- Prose extraction should operate on sections.
- Table extraction should operate on table nodes.

## Proposed Work Unit

The new pipeline-owned service should:

1. parse raw HTML with Cheerio using source location support
2. walk the DOM once to project a semantic tree containing only relevant nodes
3. attach lineage and runtime DOM links to each semantic node
4. run a second internal pass that merges projected siblings into sections
5. produce a flattened view for downstream consumers

This remains one service even if internally implemented as multiple private passes.

## Semantic Tree Requirements

### Initial scope

The initial set of semantic node kinds does not need to be complete, but the design must make extension straightforward.

The likely starting set is:

- document
- heading
- paragraph
- table
- list
- list-item
- quote
- rule
- text
- section

This list is intentionally provisional. The main requirement is that the model supports incremental extension without redesigning the service boundary.

The first projection pass should preserve all non-empty nodes that carry information unless they are explicitly excluded by the deny list.

### Inline and table structure

- In the first projection pass, inline structure should be kept rather than flattened away immediately.
- Informational inline elements such as `<strong>` should be preserved because they can carry extraction-relevant meaning.
- Table structure should also be kept in the first pass rather than reduced to plain text too early.
- A later pass can decide whether and how to merge or simplify those nodes.
- `<br>` should not be modeled as its own semantic node.

### Document metadata

- Document-level metadata should be preserved as metadata fields on the `document` root.
- Metadata is signal and should not be discarded just because it is not part of the main narrative tree.

## Lineage Model

Every semantic node must carry lineage anchored to the original raw HTML.

### Required lineage fields

- `startIndex`
- `endIndex`
- runtime link to the original DOM node or DOM nodes
- XPath

### Rules

- `startIndex` and `endIndex` are the primary lineage mechanism.
- Each semantic node must have one contiguous span.
- For nodes projected directly from one DOM node, the span should match that node's source range.
- For synthesized nodes such as sections, the span should run from the first child start through the last child end.
- XPath is secondary to offsets.
- For synthesized nodes, XPath may need to be stored as multiple values rather than a single value.

### Runtime DOM link

- The DOM link is runtime-only.
- It does not need to be serialized.
- Its purpose is to allow later pipeline steps to recover details from the original parsed document without reparsing or guessing.
- Downstream steps should not have access to these internal runtime references after flattening.

## Section Building

Section formation is a second pass over already projected semantic nodes, not over raw DOM text nodes.

### Section boundaries

Sections end at the next:

- heading (`<h1>` through `<h6>`)
- table
- horizontal rule (`<hr>`)

### Grouping behavior

- Adjacent projected narrative nodes should be merged into sections.
- A section may contain headings, paragraphs, lists, list items, and quotes.
- Sections without headings are valid.
- Headings belong to the section content rather than existing only as standalone boundary markers.
- `<hr>` creates a new section boundary even if no heading is present.
- `table` nodes remain standalone and are not merged into sections.

## Flattened Downstream View

The flattened downstream representation should come from the semantic tree rather than from a separate parsing service.

Initial downstream units should be:

- sections for prose extraction
- tables for table extraction

This gives downstream steps stable, task-oriented inputs while keeping the richer tree available inside the pipeline.

The exact flattened record schema can stay provisional for now, but it should be designed around records that include:

- node type
- stable serialized node ID such as `section-*` or `table-*`
- lineage
- serialized HTML
- linkage back to the semantic tree node

## What This Design Intentionally Does Not Do Yet

- no hidden-content filtering
- no publisher-specific pruning
- no attempt to serialize runtime DOM links
- no premature commitment to a final exhaustive set of node kinds
- no early flattening of inline nodes or table structure during projection

## Expected Benefits

- exact lineage against the original source HTML
- fewer fragile passes over partially interpreted data
- a cleaner service boundary inside the pipeline slice
- richer structural information preserved for later extraction work
- easier support for both prose and table extraction without reconstructive heuristics
- direct runtime access back to DOM nodes when later steps need omitted detail

## Migration Direction

The current `HtmlCleanup`, `DocumentBlockParser`, and `DocumentSegmentation` design should be replaced by a single semantic-tree service inside the pipeline slice.

That service becomes the new center of gravity for document understanding.

Downstream code should consume the service's generated outputs instead of depending on separate cleanup, parsing, or segmentation services.

## Recommended Next Step

Design the concrete schema for the semantic tree and the flattened downstream view before changing implementation code.

That schema work should answer:

- the initial semantic node kinds
- how runtime DOM links are represented internally
- the document-level metadata fields on the root node
- how flattened records reference semantic tree nodes
