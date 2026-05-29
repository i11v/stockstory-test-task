# Semantic Tree Parser Hardening

## Goal

Harden the new semantic-tree parser against the full filing set so it produces consistently useful structure on real SEC HTML before any new pipeline stage is added.

This phase is not about changing the architectural direction again.

It is about improving the quality of the current semantic-tree projection while preserving the core redesign decisions already made.

## Why Hardening Is The Next Step

The semantic-tree redesign is now implemented and already produces materially better output than the old cleanup plus block plus segmentation flow.

However, the current parser is still intentionally conservative and that means real filings expose a second class of work:

- repeated noise patterns that are still preserved
- wrapper structures that are technically valid but not useful as semantic output
- section boundaries that are good enough but still uneven across filings
- lineage-rich output that now needs real-filing regression protection

The parser is now the center of gravity for document understanding.

That means the most valuable next move is to harden it against the real corpus rather than immediately introducing another pipeline stage.

## Current State

The codebase now has:

- one pipeline-owned semantic-tree service
- lineage anchored to original raw HTML
- document-level metadata on the root node
- section synthesis as an internal second pass
- flattened section and table outputs derived from the tree
- inspection tooling that can be run over the full corpus

The current implementation is good enough to evaluate across real filings, but not yet hardened enough to treat its output as a stable foundation.

## What Hardening Means In This Phase

Hardening means improving parser quality using evidence from real filing output while keeping the service boundary intact.

It should focus on:

- better structural usefulness on the current dataset
- better consistency across publishers and filing styles
- better regression protection
- better inspection and debugging loops

It should not mean reopening the redesign itself unless a real filing exposes a genuine architectural flaw.

## Hardening Principles

### Keep the single-service boundary

- Do not split the semantic-tree parser back into separate cleanup, parsing, or segmentation services.
- Improvements should land inside the existing semantic-tree service.

### Stay corpus-aware but not corpus-fragile

- Real filings should drive hardening decisions.
- But the parser should not drift into brittle publisher-specific filtering.
- Prefer rules that target repeated structural patterns rather than one-off document quirks.

### Preserve information unless there is repeated evidence that it is noise

- The redesign deliberately chose conservative preservation.
- Hardening should keep that bias.
- New pruning rules should be justified by repeated inspection output, not by aesthetic preference.

### Prefer targeted deny-list expansion over broad heuristics

- If a node class is consistently useless, expand the deny list narrowly.
- Avoid global "clean summary" heuristics that might delete information needed later.
- Do not add rules whose main effect is to make the tree look nicer for humans.

### Protect lineage correctness while improving structure

- Any structural improvement must preserve exact `startIndex` and `endIndex` behavior.
- Hardening must never trade away source verification for nicer grouping.

### Tune with regression coverage, not only by inspection

- Manual inspection is necessary to discover issues.
- But once an issue is understood, the expected behavior should move into tests.

## Main Hardening Problem Areas

### Residual SEC wrapper and transport markup

Real filings can contain wrapper structures such as SEC transport/document envelope markup that is parseable but not semantically meaningful for extraction.

Examples include:

- filing envelope tags like `document`, `type`, `sequence`, `filename`, and `description`
- tracking-related markup that leaks into semantic text
- raw transport-level fragments that become narrative sections only because they contain text

These should be evaluated as hardening candidates.

### Tracking and fallback noise

The current parser still preserves some nodes that are technically informative but practically useless.

Likely examples include:

- `noscript` tracking content
- hidden tracking images serialized as text-like content
- repeated SEC instrumentation fragments

These are strong candidates for targeted deny-list treatment if they recur across the corpus.

### Wrapper classification and flattening behavior

The parser already improved once by treating unknown wrappers more like containers than inline nodes.

This area still needs continued review because:

- some wrappers should survive projection but disappear before top-level output
- some wrappers should define grouping boundaries indirectly
- some wrappers should remain preserved because they carry real structure

The goal is not to remove wrappers blindly.

The goal is to reduce noisy wrappers without collapsing meaningful nested structure.

### Section quality on real filings

The current section pass is directionally right, but real filings still need to validate:

- where sections start and end in mixed-content documents
- how unheaded narrative content is grouped
- how headings interact with nearby wrappers
- whether repetitive page chrome becomes its own sections too often

The parser should produce sections that are conservative but still meaningfully chunked.

### Inline preservation versus noise amplification

The parser intentionally preserves meaningful inline tags such as `<strong>`.

That should stay.

But hardening should still validate whether some inline-heavy markup patterns create unnecessary semantic clutter in real filings.

The question is not whether inline preservation was correct.

It was.

The question is where the current implementation should simplify wrapper-heavy inline structures without losing signal.

## Scope Of This Hardening Phase

### In scope

- reviewing semantic-tree output across the full current filing set
- identifying repeated noisy tag or wrapper patterns
- expanding the deny list where there is repeated justification
- refining wrapper classification and flattening behavior
- refining section synthesis behavior when real filings show weak grouping
- adding regression tests based on representative real filings
- improving inspection output so parser tuning becomes faster and safer

### Out of scope

- adding a new downstream extraction stage
- redesigning the semantic-tree service boundary
- introducing publisher-specific rule packs
- hidden-content filtering based on style heuristics
- changing lineage from raw-html string offsets
- broad relevance filtering intended to suppress investor-relations or legal content just because it looks unimportant

## Recommended Hardening Workflow

### 1. Inspect the full corpus regularly

- Use the inspection script against all files.
- Review top-level nodes and flattened records rather than isolated synthetic examples only.
- Capture repeated pathologies, not one-off oddities.

### 2. Convert repeated issues into named hardening categories

Examples:

- SEC envelope markup leaking into sections
- `noscript` tracking content surviving projection
- generic wrappers fragmenting section boundaries
- page chrome repeatedly emitted as standalone sections

Named categories make it easier to reason about whether a fix is local or systemic.

### 3. Fix one category at a time

- Make the smallest parser change that addresses the repeated pattern.
- Re-run the inspection output across the corpus.
- Check that the change improves multiple files, not just one.

### 4. Promote fixes into regression tests

- Once a hardening rule is accepted, create or extend tests so it stays protected.
- Prefer representative corpus-derived examples over synthetic-only coverage.

### 5. Keep inspection output useful as the parser evolves

- If debugging a category is slow, improve the inspection tool instead of guessing.
- The inspection tool is part of the hardening loop, not just an auxiliary script.

## Test Strategy For Hardening

The next testing layer should not rely only on small synthetic snippets.

It should add a compact regression set drawn from real filings.

### Regression test goals

- protect against obvious structural regressions
- protect against lineage regressions
- protect against reintroducing known noisy patterns

### What the first real-filing regression tests should verify

- expected table counts on representative filings
- expected section counts or at least bounded ranges where exact counts are too brittle
- preservation of important headings and inline tags
- absence of known noise patterns once those patterns are intentionally filtered
- sanity of top-level node kinds for selected filings

### Test design rules

- keep assertions coarse enough to survive legitimate parser improvements
- make assertions specific enough to catch regressions that matter
- avoid snapshotting giant trees verbatim
- prefer targeted structural assertions over large snapshot files

## Inspection Tooling Improvements

The current inspection tool is already useful, but hardening work will benefit from more targeted visibility.

Useful next improvements include:

- counts by node kind per file
- counts of repeated tag names or wrapper classes
- reporting of the longest sections by text length
- reporting of flattened table records with adjacent heading context
- optional printing of suspicious nodes such as `noscript`, transport wrappers, or raw image-like text

These improvements should help identify repeated issues faster without changing parser behavior directly.

## Exit Criteria For This Phase

The semantic-tree parser should be considered reasonably hardened for the current corpus when:

- the inspection output looks structurally stable across the full file set
- the most obvious repeated noise patterns are either filtered or intentionally justified
- section and table outputs are consistent enough that future pipeline work can rely on them
- a real-filing regression suite exists and passes
- new parser tuning can be done with confidence because the inspection and test loops are fast

This does not mean the parser is finished forever.

It means the parser is stable enough that future work can build on it instead of constantly rediscovering structural issues.

## Recommended Next Step

Start by reviewing the full-corpus inspection output and converting the repeated issues into a short hardening backlog.

The first hardening pass should focus on the highest-confidence noise categories:

- SEC envelope and transport markup that should not become narrative structure
- `noscript` and tracking-related content that should not survive projection
- wrapper behavior that still causes weak top-level grouping on real filings
