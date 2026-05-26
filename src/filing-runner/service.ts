import * as Context from "effect/Context"
import { Effect, Layer } from "effect"

import {
  type PipelineResult,
  formatUnknownError,
  makePipelineError,
} from "../filing-pipeline/pipeline-schema.js"
import { FilingPipeline } from "../filing-pipeline/service.js"
import { FilingSource, filingSourceLiveLayer } from "./source.js"

const RUNNER_CONCURRENCY = 4

export class FilingRunner extends Context.Service<
  FilingRunner,
  {
    readonly runDirectory: (
      directory: string,
    ) => Effect.Effect<ReadonlyArray<PipelineResult>, Error>
  }
>()("@stockstory/FilingRunner") {}

export const filingRunnerLiveLayer = Layer.effect(
  FilingRunner,
  Effect.gen(function* () {
    const filingSource = yield* FilingSource
    const filingPipeline = yield* FilingPipeline

    const runDirectory = Effect.fn("FilingRunner.runDirectory")(
      function* (directory: string) {
        const fileNames = yield* filingSource.listTopLevelHtmlFiles(directory)

        return yield* Effect.forEach(
          fileNames,
          (fileName) =>
            filingSource.readFile(directory, fileName).pipe(
              Effect.map((html) => ({ fileName, html })),
              Effect.flatMap((input) => filingPipeline.run(input)),
              Effect.catch((error: unknown) =>
                Effect.succeed(
                  makePipelineError({
                    fileName,
                    message: formatUnknownError(error),
                  }),
                ),
              ),
            ),
          { concurrency: RUNNER_CONCURRENCY },
        )
      },
    )

    return { runDirectory }
  }),
).pipe(Layer.provide(filingSourceLiveLayer))
