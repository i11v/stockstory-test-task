import { describe, expect, test } from "bun:test"
import { Effect } from "effect"

import {
  DocumentBlockParser,
  documentBlockParserLiveLayer,
} from "../document-block-parser.js"
import type { SourceReference } from "../fact-schema.js"
import { resolveXPathHtmlSnippet } from "./xpath-resolution.js"

const buildDocument = (input: { readonly fileName: string; readonly html: string }) =>
  Effect.gen(function* () {
    const documentBlockParser = yield* DocumentBlockParser
    return yield* documentBlockParser.build(input)
  }).pipe(Effect.provide(documentBlockParserLiveLayer), Effect.runPromise)

const getXPathSource = (sources: ReadonlyArray<SourceReference>) => {
  const source = sources.find(
    (candidate): candidate is Extract<SourceReference, { readonly type: "xpath" }> =>
      candidate.type === "xpath",
  )

  expect(source).toBeDefined()
  return source!
}

const getOffsetRangeSource = (sources: ReadonlyArray<SourceReference>) => {
  const source = sources.find(
    (candidate): candidate is Extract<SourceReference, { readonly type: "offset-range" }> =>
      candidate.type === "offset-range",
  )

  expect(source).toBeDefined()
  return source!
}

const expectLineage = (input: {
  readonly html: string
  readonly sources: ReadonlyArray<SourceReference>
  readonly xpath: string
  readonly snippet: string
}) => {
  const xpathSource = getXPathSource(input.sources)
  const offsetRangeSource = getOffsetRangeSource(input.sources)
  const expectedStartOffset = input.html.indexOf(input.snippet)

  expect(xpathSource.value).toBe(input.xpath)
  expect(expectedStartOffset).toBeGreaterThanOrEqual(0)
  expect(offsetRangeSource.startOffset).toBe(expectedStartOffset)
  expect(offsetRangeSource.endOffset).toBe(expectedStartOffset + input.snippet.length)
  expect(input.html.slice(offsetRangeSource.startOffset, offsetRangeSource.endOffset)).toBe(input.snippet)
  expect(resolveXPathHtmlSnippet(input.html, xpathSource.value)).toBe(input.snippet)
}

const expectOffsetOnlyLineage = (input: {
  readonly html: string
  readonly sources: ReadonlyArray<SourceReference>
  readonly snippets: ReadonlyArray<string>
}) => {
  const xpathSource = input.sources.find((source) => source.type === "xpath")
  const offsetSources = input.sources.filter(
    (source): source is Extract<SourceReference, { readonly type: "offset-range" }> =>
      source.type === "offset-range",
  )

  expect(xpathSource).toBeUndefined()
  expect(offsetSources).toHaveLength(input.snippets.length)

  for (const [index, snippet] of input.snippets.entries()) {
    const offsetSource = offsetSources[index]
    const expectedStartOffset = input.html.indexOf(snippet)

    expect(expectedStartOffset).toBeGreaterThanOrEqual(0)
    expect(offsetSource?.startOffset).toBe(expectedStartOffset)
    expect(offsetSource?.endOffset).toBe(expectedStartOffset + snippet.length)
    expect(input.html.slice(offsetSource!.startOffset, offsetSource!.endOffset)).toBe(snippet)
  }
}

describe("DocumentBlockParser", () => {
  test("builds ordered blocks with multiple source reference types", async () => {
    const html = `
      <html>
        <body>
          <h1>Quarterly Results</h1>
          <p>Revenue increased 20% year over year.</p>
          <table>
            <tr><th>Metric</th><th>Value</th></tr>
            <tr><td>Revenue</td><td>$100M</td></tr>
          </table>
        </body>
      </html>
    `
    const document = await buildDocument({
      fileName: "sample.html",
      html,
    })

    expect(document.blocks.map((block) => block.kind)).toEqual(["heading", "paragraph", "table"])
    expect(document.blocks[0]?.text).toBe("Quarterly Results")
    expect(document.blocks[1]?.text).toBe("Revenue increased 20% year over year.")
    expectLineage({
      html,
      sources: document.blocks[0]!.sources,
      xpath: "/html[1]/body[1]/h1[1]",
      snippet: "<h1>Quarterly Results</h1>",
    })
    expectLineage({
      html,
      sources: document.blocks[1]!.sources,
      xpath: "/html[1]/body[1]/p[1]",
      snippet: "<p>Revenue increased 20% year over year.</p>",
    })
    expectLineage({
      html,
      sources: document.blocks[2]!.sources,
      xpath: "/html[1]/body[1]/table[1]",
      snippet: `<table>
            <tr><th>Metric</th><th>Value</th></tr>
            <tr><td>Revenue</td><td>$100M</td></tr>
          </table>`,
    })
  })

  test("does not emit narrative blocks for elements nested inside tables", async () => {
    const document = await buildDocument({
      fileName: "nested-table.html",
      html: `
        <html>
          <body>
            <table>
              <tr>
                <td><p>Revenue</p></td>
                <td><p>$100M</p></td>
              </tr>
            </table>
          </body>
        </html>
      `,
    })

    expect(document.blocks).toHaveLength(1)
    expect(document.blocks[0]?.text).toContain("Revenue")
  })

  test("preserves publisher-like chrome and contact blocks for later classification", async () => {
    const document = await buildDocument({
      fileName: "publisher-chrome.html",
      html: `
        <html>
          <body>
            <h2>Services & Solutions</h2>
            <h1>Quarterly Results</h1>
            <div class="ui-kit-press-release-contacts">
              <h2>Contacts</h2>
              <p>Investor Relations: ir@example.com</p>
            </div>
            <p>Revenue increased 20% year over year.</p>
          </body>
        </html>
      `,
    })

    expect(document.blocks.map((block) => block.text)).toEqual([
      "Services & Solutions",
      "Quarterly Results",
      "Contacts",
      "Investor Relations: ir@example.com",
      "Revenue increased 20% year over year.",
    ])
  })

  test("preserves all tables instead of classifying them away", async () => {
    const document = await buildDocument({
      fileName: "presentation-table.html",
      html: `
        <html>
          <body>
            <table>
              <tr>
                <td>Investor Relations</td>
                <td>ir@example.com</td>
                <td>(555) 123-4567</td>
              </tr>
            </table>
          </body>
        </html>
      `,
    })

    expect(document.blocks).toHaveLength(1)
    expect(document.blocks[0]?.kind).toBe("table")
    expect(document.blocks[0]?.text).toContain("Investor Relations")
  })

  test("keeps structured numeric tables as table blocks", async () => {
    const document = await buildDocument({
      fileName: "data-table.html",
      html: `
        <html>
          <body>
            <table>
              <tr><th>Metric</th><th>Q4 2025</th><th>Q4 2024</th></tr>
              <tr><td>Revenue</td><td>$100</td><td>$90</td></tr>
              <tr><td>Net income</td><td>$20</td><td>$10</td></tr>
            </table>
          </body>
        </html>
      `,
    })

    expect(document.blocks).toHaveLength(1)
    expect(document.blocks[0]?.kind).toBe("table")
  })

  test("preserves blocks that previously looked like cutoff markers", async () => {
    const document = await buildDocument({
      fileName: "cutoff.html",
      html: `
        <html>
          <body>
            <h1>Main Release</h1>
            <p>Revenue increased 20% year over year.</p>
            <h2>Privacy Preference Center</h2>
            <p>These cookies are necessary for the website to function.</p>
          </body>
        </html>
      `,
    })

    expect(document.blocks.map((block) => block.text)).toEqual([
      "Main Release",
      "Revenue increased 20% year over year.",
      "Privacy Preference Center",
      "These cookies are necessary for the website to function.",
    ])
  })

  test("preserves content after generic div blocks instead of truncating the document", async () => {
    const document = await buildDocument({
      fileName: "cutoff-div.html",
      html: `
        <html>
          <body>
            <h1>Main Release</h1>
            <p>Revenue increased 20% year over year.</p>
            <div>More News From Example Corp.</div>
            <h2>Follow-on Article</h2>
            <p>Should not be included.</p>
          </body>
        </html>
      `,
    })

    expect(document.blocks.map((block) => block.text)).toEqual([
      "Main Release",
      "Revenue increased 20% year over year.",
      "More News From Example Corp.",
      "Follow-on Article",
      "Should not be included.",
    ])
  })

  test("emits generic leaf containers as paragraph blocks", async () => {
    const html = `
      <html>
        <body>
          <div><span>Summary text in a div.</span></div>
        </body>
      </html>
    `
    const document = await buildDocument({
      fileName: "generic-div.html",
      html,
    })

    expect(document.blocks).toHaveLength(1)
    expect(document.blocks[0]?.kind).toBe("paragraph")
    expect(document.blocks[0]?.text).toBe("Summary text in a div.")
    expectLineage({
      html,
      sources: document.blocks[0]!.sources,
      xpath: "/html[1]/body[1]/div[1]",
      snippet: "<div><span>Summary text in a div.</span></div>",
    })
  })

  test("preserves mixed container text around nested blocks without duplicating child content", async () => {
    const html = `
      <html>
        <body>
          <div>Intro <span>summary</span><p>Detailed paragraph.</p>Outro <strong>note</strong></div>
        </body>
      </html>
    `
    const document = await buildDocument({
      fileName: "mixed-container.html",
      html,
    })

    expect(document.blocks.map((block) => ({ kind: block.kind, text: block.text }))).toEqual([
      { kind: "paragraph", text: "Intro summary" },
      { kind: "paragraph", text: "Detailed paragraph." },
      { kind: "paragraph", text: "Outro note" },
    ])
    expectOffsetOnlyLineage({
      html,
      sources: document.blocks[0]!.sources,
      snippets: ["Intro ", "summary"],
    })
    expectLineage({
      html,
      sources: document.blocks[1]!.sources,
      xpath: "/html[1]/body[1]/div[1]/p[1]",
      snippet: "<p>Detailed paragraph.</p>",
    })
    expectOffsetOnlyLineage({
      html,
      sources: document.blocks[2]!.sources,
      snippets: ["Outro ", "note"],
    })
  })
})
