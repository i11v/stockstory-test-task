import { resolve } from "node:path"

import { Console, Effect, Layer } from "effect"

import { htmlCleanupLiveLayer } from "./filing-pipeline/html-cleanup.js"
import { filingPipelineLiveLayer } from "./filing-pipeline/service.js"
import { FilingRunner, filingRunnerLiveLayer } from "./filing-runner/service.js"
import { filingSourceLiveLayer } from "./filing-runner/source.js"

const dataDirectory = resolve(process.cwd(), "data")

const appLayer = filingRunnerLiveLayer.pipe(
  Layer.provide(filingPipelineLiveLayer),
  Layer.provide(filingSourceLiveLayer),
  Layer.provide(htmlCleanupLiveLayer),
)

const program = Effect.gen(function* () {
  const filingRunner = yield* FilingRunner
  const results = yield* filingRunner.runDirectory(dataDirectory)

  const successfulResults = results.filter((result) => result.type === "success")
  const failedResults = results.filter((result) => result.type === "error")

  yield* Console.log(
    `Processed ${results.length} filings: ${successfulResults.length} succeeded, ${failedResults.length} failed.`,
  )

  for (const result of results) {
    if (result.type === "success") {
      yield* Console.log(
        `[success] ${result.fileName}: ${result.originalLength} -> ${result.cleanedLength}`,
      )
      continue
    }

    yield* Console.log(`[error] ${result.fileName}: ${result.message}`)
  }
}).pipe(Effect.provide(appLayer))

void Effect.runPromise(program)
