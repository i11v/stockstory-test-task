import { resolve } from "node:path"

import { Console, Effect, Layer } from "effect"

import { filingPipelineLiveLayer } from "./filing-pipeline/service.js"
import { FilingRunner, filingRunnerLiveLayer } from "./filing-runner/service.js"
import { pipelineLlmRequestLimiterLiveLayer } from "./llm-request-limiter.js"
import { formatUsageMetrics, sumUsageMetrics } from "./llm-usage.js"

const dataDirectory = resolve(process.cwd(), "data")

const appLayer = filingRunnerLiveLayer.pipe(
  Layer.provide(filingPipelineLiveLayer),
  Layer.provideMerge(pipelineLlmRequestLimiterLiveLayer),
)

const program = Effect.gen(function* () {
  const filingRunner = yield* FilingRunner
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
      yield* Console.log(
        `[success] ${result.fileName}: ${result.documentMetrics.semanticNodeCount} nodes, ${result.documentMetrics.sectionCount} sections, ${result.documentMetrics.tableCount} tables, ${result.facts.length} facts`,
      )
      continue
    }

    yield* Console.log(`[error] ${result.fileName}: ${result.message}`)
  }
}).pipe(Effect.provide(appLayer))

void Effect.runPromise(program)
