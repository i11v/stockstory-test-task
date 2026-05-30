import { resolve } from "node:path"

import { Console, Effect, Layer } from "effect"

import {
  buildDocumentBlockClassifierContexts,
  classifyBlockContextWithFallback,
  evidenceClassifierLiveLayer,
} from "../src/filing-pipeline/evidence-classifier.js"
import {
  SemanticTreeProjector,
  semanticTreeProjectorLiveLayer,
} from "../src/filing-pipeline/semantic-tree.js"
import { FilingSource, filingSourceLiveLayer } from "../src/filing-runner/source.js"
import { pipelineLlmRequestLimiterLiveLayer } from "../src/llm-request-limiter.js"
import { sumUsageMetrics } from "../src/llm-usage.js"

const dataDirectory = resolve(import.meta.dir, "..", "data")
const defaultPreviewCount = 5

const [fileName, ...requestedBlockIds] = Bun.argv.slice(2)

const appLayer = evidenceClassifierLiveLayer.pipe(
  Layer.provideMerge(semanticTreeProjectorLiveLayer),
  Layer.provideMerge(filingSourceLiveLayer),
  Layer.provideMerge(pipelineLlmRequestLimiterLiveLayer),
)

const program = Effect.gen(function* () {
  if (fileName === undefined || fileName.length === 0) {
    yield* Console.error(
      'Usage: bun scripts/inspect-classifier.ts <fileName> [blockId ...]\nExample: bun scripts/inspect-classifier.ts WEAV_2025_Q4.html section-1 table-2',
    )
    return
  }

  const filingSource = yield* FilingSource
  const semanticTreeProjector = yield* SemanticTreeProjector

  const html = yield* filingSource.readFile(dataDirectory, fileName)
  const document = yield* semanticTreeProjector.build({ fileName, html })
  const contexts = buildDocumentBlockClassifierContexts(document)
  const selectedContexts =
    requestedBlockIds.length === 0
      ? contexts.slice(0, defaultPreviewCount)
      : contexts.filter((context) => requestedBlockIds.includes(context.current.blockId))

  const missingBlockIds = requestedBlockIds.filter(
    (blockId) => !selectedContexts.some((context) => context.current.blockId === blockId),
  )

  if (missingBlockIds.length > 0) {
    yield* Console.error(`Unknown block ids: ${missingBlockIds.join(", ")}`)
    return
  }

  const classifications = yield* Effect.forEach(selectedContexts, classifyBlockContextWithFallback, {
    concurrency: selectedContexts.length,
  })
  const totalUsage = sumUsageMetrics(classifications.map((classification) => classification.usage))

  yield* Console.log(
    JSON.stringify(
      {
        fileName,
        totalFlattenedRecords: document.flattened.length,
        selectedBlockIds: classifications.map((classification) => classification.context.current.blockId),
        usage: totalUsage,
        classifications,
      },
      null,
      2,
    ),
  )
}).pipe(Effect.provide(appLayer))

void Effect.runPromise(program)
