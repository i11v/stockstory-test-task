import * as Context from "effect/Context"
import { Effect, Layer } from "effect"
import { load } from "cheerio"

import { HtmlCleanupError } from "./errors.js"

export class HtmlCleanup extends Context.Service<
  HtmlCleanup,
  {
    readonly cleanup: (html: string) => Effect.Effect<string, HtmlCleanupError>
  }
>()("@stockstory/HtmlCleanup") {}

export const htmlCleanupLiveLayer = Layer.sync(HtmlCleanup, () => {
  const cleanup = Effect.fn("HtmlCleanup.cleanup")((html: string) =>
    Effect.try({
      try: () => {
        const $ = load(html)

        $("script").remove()
        $("[style]").removeAttr("style")

        return $.html()
      },
      catch: (cause) => new HtmlCleanupError({ message: "Failed to clean HTML", cause }),
    }),
  )

  return { cleanup }
})
