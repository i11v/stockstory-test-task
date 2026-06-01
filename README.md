# stockstory-test-task

SEC EDGAR 8-K extraction pipeline that turns filing HTML into auditable structured JSON.

## Requirements

- Bun 1.3+
- Portkey pipeline API key from the assignment

## Setup

Install dependencies:

```bash
bun install
```

Create a local `.env` file with the pipeline credentials and pricing values:

```bash
PIPELINE_KEY=<your pipeline key>
PIPELINE_MODEL=gpt-5.4-mini
PIPELINE_LLM_BASE_URL=https://api.portkey.ai/v1/
PIPELINE_INPUT_COST_USD_PER_1M_TOKENS=<input token price>
PIPELINE_CACHED_INPUT_COST_USD_PER_1M_TOKENS=<cached input token price>
PIPELINE_OUTPUT_COST_USD_PER_1M_TOKENS=<output token price>
```

Notes:

- `PIPELINE_LLM_BASE_URL` should point to Portkey for this assignment.
- Pricing values are used for per-filing cost accounting in the output artifacts.

## Run The Full Corpus

```bash
bun run start
```

This processes all top-level HTML filings in `data/` and writes results to `out/`:

- `<filing>.json`: consolidated filing artifact
- `<filing>.review.json`: reviewer-oriented summary artifact

## Run A Single Filing

```bash
bun run run:filing data/TSM_2024_Q2.html
```

## Verification

Run tests:

```bash
bun test
```

Run type checking:

```bash
bun run typecheck
```

Run evals:

```bash
bun run eval:classifier
bun run eval:extractor
```
