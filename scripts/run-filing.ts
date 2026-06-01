import { mkdir } from "node:fs/promises"
import { basename, extname, resolve } from "node:path"

import { Console, Effect, Layer, Schema } from "effect"

import { buildFilingReview } from "../src/filing-pipeline/filing-review.js"
import { filingPipelineLiveLayer, FilingPipeline } from "../src/filing-pipeline/service.js"
import { pipelineLlmRequestLimiterLiveLayer } from "../src/llm-request-limiter.js"

class OutputDirectoryCreateError extends Schema.TaggedErrorClass<OutputDirectoryCreateError>()(
  "OutputDirectoryCreateError",
  {
    directory: Schema.String,
    cause: Schema.Defect,
  },
) {}

class FilingReadError extends Schema.TaggedErrorClass<FilingReadError>()("FilingReadError", {
  filePath: Schema.String,
  cause: Schema.Defect,
}) {}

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

const relativeFilePath = Bun.argv[2]
const outputDirectory = resolve(process.cwd(), "out")

const appLayer = filingPipelineLiveLayer.pipe(Layer.provideMerge(pipelineLlmRequestLimiterLiveLayer))

const toOutputFileName = (relativePath: string): string => `${basename(relativePath, extname(relativePath))}.consolidated.json`
const toReviewFileName = (relativePath: string): string => `${basename(relativePath, extname(relativePath))}.review.json`

const program = Effect.gen(function* () {
  if (relativeFilePath === undefined || relativeFilePath.length === 0) {
    yield* Console.error(
      "Usage: bun scripts/run-filing.ts <relative-file-path>\nExample: bun scripts/run-filing.ts data/TSM_2024_Q2.html",
    )
    return
  }

  const filePath = resolve(process.cwd(), relativeFilePath)
  const filingPipeline = yield* FilingPipeline
  const html = yield* Effect.tryPromise({
    try: () => Bun.file(filePath).text(),
    catch: (cause) => new FilingReadError({ filePath, cause }),
  })
  const result = yield* filingPipeline.run({
    fileName: relativeFilePath,
    html,
  })

  if (result.type === "error") {
    yield* Console.error(JSON.stringify(result, null, 2))
    return
  }

  yield* Effect.tryPromise({
    try: () => mkdir(outputDirectory, { recursive: true }),
    catch: (cause) => new OutputDirectoryCreateError({ directory: outputDirectory, cause }),
  })

  const outputPath = resolve(outputDirectory, toOutputFileName(relativeFilePath))
  const reviewOutputPath = resolve(outputDirectory, toReviewFileName(relativeFilePath))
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
    JSON.stringify(
      {
        filePath: relativeFilePath,
        outputPath,
        reviewOutputPath,
        filingId: result.consolidated.filingId,
        acceptedFactCount: result.consolidated.facts.length,
        conflictCount: result.consolidated.conflicts.length,
        usage: result.usage,
      },
      null,
      2,
    ),
  )
}).pipe(Effect.provide(appLayer))

void Effect.runPromise(program)
