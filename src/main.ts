import { mkdir } from "node:fs/promises"
import { resolve } from "node:path"

import { Console, Effect, Layer, Schema } from "effect"

import { buildFilingReview } from "./filing-pipeline/filing-review.js"
import { filingPipelineLiveLayer } from "./filing-pipeline/service.js"
import { FilingRunner, filingRunnerLiveLayer } from "./filing-runner/service.js"
import { pipelineLlmRequestLimiterLiveLayer } from "./llm-request-limiter.js"
import { formatUsageMetrics, sumUsageMetrics } from "./llm-usage.js"

class OutputDirectoryCreateError extends Schema.TaggedErrorClass<OutputDirectoryCreateError>()(
  "OutputDirectoryCreateError",
  {
    directory: Schema.String,
    cause: Schema.Defect,
  },
) {}

class ConsolidatedArtifactWriteError extends Schema.TaggedErrorClass<ConsolidatedArtifactWriteError>()(
  "ConsolidatedArtifactWriteError",
  {
    outputPath: Schema.String,
    cause: Schema.Defect,
  },
) {}

class ReviewArtifactWriteError extends Schema.TaggedErrorClass<ReviewArtifactWriteError>()(
  "ReviewArtifactWriteError",
  {
    outputPath: Schema.String,
    cause: Schema.Defect,
  },
) {}

const dataDirectory = resolve(process.cwd(), "data")
const outputDirectory = resolve(process.cwd(), "out")

const appLayer = filingRunnerLiveLayer.pipe(
  Layer.provide(filingPipelineLiveLayer),
  Layer.provideMerge(pipelineLlmRequestLimiterLiveLayer),
)

const program = Effect.gen(function* () {
  const filingRunner = yield* FilingRunner
  yield* Effect.tryPromise({
    try: () => mkdir(outputDirectory, { recursive: true }),
    catch: (cause) => new OutputDirectoryCreateError({ directory: outputDirectory, cause }),
  })
  const results = yield* filingRunner.runDirectory(dataDirectory)

  const successfulResults = results.filter((result) => result.type === "success")
  const failedResults = results.filter((result) => result.type === "error")
  const totalUsage = sumUsageMetrics(successfulResults.map((result) => result.usage))

  yield* Console.log(
    `Processed ${results.length} filings: ${successfulResults.length} succeeded, ${failedResults.length} failed.`,
  )
  yield* Console.log(`LLM usage: ${formatUsageMetrics(totalUsage)}`)

  for (const result of results) {
    if (result.type === "success") {
      const outputPath = resolve(outputDirectory, `${toOutputFileStem(result.consolidated.filingId)}.json`)
      const reviewOutputPath = resolve(outputDirectory, `${toOutputFileStem(result.consolidated.filingId)}.review.json`)
      const review = buildFilingReview(result.consolidated)

      yield* Effect.tryPromise({
        try: () => Bun.write(outputPath, `${JSON.stringify(result.consolidated, null, 2)}\n`),
        catch: (cause) => new ConsolidatedArtifactWriteError({ outputPath, cause }),
      })
      yield* Effect.tryPromise({
        try: () => Bun.write(reviewOutputPath, `${JSON.stringify(review, null, 2)}\n`),
        catch: (cause) => new ReviewArtifactWriteError({ outputPath: reviewOutputPath, cause }),
      })
      yield* Console.log(
        `[success] ${result.fileName}: ${result.documentMetrics.semanticNodeCount} nodes, ${result.documentMetrics.sectionCount} sections, ${result.documentMetrics.tableCount} tables, ${result.facts.length} facts, wrote ${outputPath} and ${reviewOutputPath}`,
      )
      continue
    }

    yield* Console.log(`[error] ${result.fileName}: ${result.message}`)
  }
}).pipe(Effect.provide(appLayer))

const toOutputFileStem = (filingId: string): string =>
  filingId.replace(/[^A-Za-z0-9._-]+/g, "_")

void Effect.runPromise(program)
