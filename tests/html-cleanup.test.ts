import { describe, expect, test } from "bun:test"
import { Effect } from "effect"

import { HtmlCleanup, htmlCleanupLiveLayer } from "../src/filing-pipeline/html-cleanup.js"

const runCleanup = (html: string) =>
  Effect.gen(function* () {
    const htmlCleanup = yield* HtmlCleanup
    return yield* htmlCleanup.cleanup(html)
  }).pipe(Effect.provide(htmlCleanupLiveLayer), Effect.runPromise)

describe("HtmlCleanup", () => {
  test("removes script tags and style attributes", async () => {
    const cleanedHtml = await runCleanup(`
      <div style="color: red">
        <script>console.log("secret")</script>
        <p style="font-weight: bold">Hello</p>
      </div>
    `)

    expect(cleanedHtml).not.toContain("<script")
    expect(cleanedHtml).not.toContain("style=")
    expect(cleanedHtml).toContain("<div>")
    expect(cleanedHtml).toContain("<p>Hello</p>")
  })

  test("keeps non-style attributes intact", async () => {
    const cleanedHtml = await runCleanup(`
      <button class="primary" onclick="submitForm()" style="display:none">Run</button>
    `)

    expect(cleanedHtml).toContain('class="primary"')
    expect(cleanedHtml).toContain('onclick="submitForm()"')
    expect(cleanedHtml).not.toContain("style=")
  })
})
