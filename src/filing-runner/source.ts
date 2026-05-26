import { readdir } from "node:fs/promises"
import { join } from "node:path"

import * as Context from "effect/Context"
import { Effect, Layer } from "effect"

import { FilingListError, FilingReadError } from "./errors.js"

export class FilingSource extends Context.Service<
  FilingSource,
  {
    readonly listTopLevelHtmlFiles: (
      directory: string,
    ) => Effect.Effect<ReadonlyArray<string>, FilingListError>
    readonly readFile: (
      directory: string,
      fileName: string,
    ) => Effect.Effect<string, FilingReadError>
  }
>()("@stockstory/FilingSource") {}

export const filingSourceLiveLayer = Layer.sync(FilingSource, () => {
  const listTopLevelHtmlFiles = Effect.fn("FilingSource.listTopLevelHtmlFiles")(
    (directory: string) =>
      Effect.tryPromise({
        try: async () => {
          const entries = await readdir(directory, { withFileTypes: true })

          return entries
            .filter((entry) => entry.isFile() && entry.name.endsWith(".html"))
            .map((entry) => entry.name)
            .sort((left, right) => left.localeCompare(right))
        },
        catch: (cause) => new FilingListError({ directory, cause }),
      }),
  )

  const readFile = Effect.fn("FilingSource.readFile")(
    (directory: string, fileName: string) =>
      Effect.tryPromise({
        try: () => Bun.file(join(directory, fileName)).text(),
        catch: (cause) => new FilingReadError({ directory, fileName, cause }),
      }),
  )

  return { listTopLevelHtmlFiles, readFile }
})
