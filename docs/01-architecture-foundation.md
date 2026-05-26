# Architecture Foundation

## Goal

This repo is for an SEC EDGAR 8-K press-release extraction system. The current phase is about finalizing the backbone before building real extraction logic.

## Core Architectural Decisions

### Runner and pipeline are separate concerns

- The runner is intentionally minimal.
- The pipeline is the real unit of work.
- From the runner's point of view, a pipeline should behave like a pure function over file content, even if it performs internal side effects.
- The runner should coordinate pipelines, not absorb pipeline logic.

### The system must not be designed around large raw LLM contexts

- The user explicitly rejected an approach that depends on feeding whole filings into large LLM context windows.
- The backbone must support a future pipeline that can do its own cleanup, chunking, extraction, and other internal processing while keeping the runner simple.

### Use Effect seriously from the start

- Use Effect services and layers, not just plain functions with Effect sprinkled in.
- Use Effect Schema for core pipeline contracts.
- Use tagged errors at service boundaries instead of generic untyped errors.

### Prefer vertical slicing

- The user explicitly rejected horizontal slicing like `services/`, `errors/`, `utils/` as the primary structure.
- Code should be organized by boundary / slice ownership.
- Current slices are runner and pipeline.
- New code should follow the same ownership model unless there is a very strong reason not to.

## Scope Decisions For The Backbone Phase

### In scope

- A runner that processes all top-level filings in `data/`
- Hardcoded parallelism using `Effect.forEach(..., { concurrency: 4 })`
- A pipeline that accepts file content plus `fileName`
- A cleanup step using Cheerio
- Cleanup behavior:
  - remove all `<script>` tags
  - remove all `style` attributes
  - preserve other attributes like `onclick`
- A structured pipeline result schema
- Per-file error capture inside the pipeline flow so one bad file does not stop the batch
- Summary-oriented console output
- Cleanup unit tests using synthetic HTML

### Explicitly out of scope for now

- Persistence of results to disk
- CLI flags or a more elaborate CLI surface
- Skipping already-processed files
- Recursive file discovery
- Real extraction logic
- LLM usage and prompt design
- XPath lineage
- Confidence scoring
- Token/cost accounting

These are not missing by accident; they were intentionally deferred.

## Behavioral Decisions

- Process all top-level HTML files for now.
- Order of results does not matter.
- Always recompute.
- If a file fails internally, continue processing the rest.
- `fileName` should be the basename.
- The pipeline should always return a structured result rather than fail outward to the runner.
- Cleaned output should remain HTML, not plain text.
- Cheerio's serialized output is acceptable even if normalization changes formatting or increases size.

## Current Direction The Next Agent Should Follow

The backbone direction is now:

- keep the runner thin
- keep the pipeline as the center of gravity
- keep ownership local to slices
- avoid introducing generic shared folders too early
- harden the architecture before expanding functionality

The next agent should treat this as the intended shape of the system, not as a temporary implementation detail.

## Current State

The codebase already has:

- a vertically sliced runner boundary
- a vertically sliced pipeline boundary
- a pipeline result schema with success and error outcomes
- a cleanup step implemented as part of the pipeline slice
- tagged errors for runner and pipeline service boundaries
- basic cleanup tests

The current backbone is functional and verified, but the user still considers backbone hardening active work and wants that finalized before phase 2 extraction work begins.

## Important Ownership Rules

- Runner-owned I/O concerns belong in the runner slice.
- Pipeline-owned transformation concerns belong in the pipeline slice.
- Do not blur runner and pipeline responsibilities.
- Do not move back toward horizontal technical grouping.
- Be conservative about introducing `shared` or other cross-cutting folders unless something is truly shared.

## What The User Cares About Most Right Now

- clear architecture
- explicit boundaries
- a backbone that can scale into a real extraction system
- avoiding premature complexity in the wrong places

## Recommended Next Step

Do not jump straight into extraction.

Continue by hardening the backbone in one of these directions:

1. make pipeline internal step composition more explicit
2. tighten naming and service boundaries further
3. improve runner testability / tests
4. refine operational behavior like logging and error reporting

Only after the user is satisfied with the backbone should work move into real extraction design.
