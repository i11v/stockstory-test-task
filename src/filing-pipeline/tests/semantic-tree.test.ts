import { describe, expect, test } from "bun:test"
import { Effect } from "effect"

import type { SemanticNode } from "../document-schema.js"
import {
  SemanticTreeProjector,
  semanticTreeProjectorLiveLayer,
} from "../semantic-tree.js"
import { resolveXPathHtmlSnippet } from "./xpath-resolution.js"

const buildDocument = (input: { readonly fileName: string; readonly html: string }) =>
  Effect.gen(function* () {
    const semanticTreeProjector = yield* SemanticTreeProjector
    return yield* semanticTreeProjector.build(input)
  }).pipe(Effect.provide(semanticTreeProjectorLiveLayer), Effect.runPromise)

const collectNodes = (node: SemanticNode): Array<SemanticNode> => {
  if (node.kind === "text") {
    return [node]
  }

  return [node, ...node.children.flatMap(collectNodes)]
}

const findNode = (root: SemanticNode, predicate: (node: SemanticNode) => boolean): SemanticNode => {
  const match = collectNodes(root).find(predicate)

  expect(match).toBeDefined()
  return match!
}

describe("SemanticTreeProjector", () => {
  test("builds sections, tables, metadata, and flattened outputs from raw HTML", async () => {
    const html = `<html><head><title>Q4 Results</title><meta name="description" content="Quarterly release"></head><body><div><p>Intro   text</p><h1>Financial <strong>Outlook</strong></h1><p>Revenue increased <strong>20%</strong> year over year.</p><table><tr><th>Metric</th><th>Value</th></tr><tr><td>Revenue</td><td>$100M</td></tr></table><hr><p>Unheaded   follow-up</p></div></body></html>`
    const document = await buildDocument({
      fileName: "sample.html",
      html,
    })

    expect(document.tree.metadata.title).toBe("Q4 Results")
    expect(document.tree.metadata.metaTags).toEqual([
      {
        name: "description",
        property: null,
        httpEquiv: null,
        content: "Quarterly release",
      },
    ])
    expect(document.tree.children.map((child) => child.kind)).toEqual([
      "section",
      "section",
      "table",
      "section",
    ])

    const introSection = document.tree.children[0]
    const financialSection = document.tree.children[1]
    const tableNode = document.tree.children[2]
    const followUpSection = document.tree.children[3]

    expect(introSection?.kind).toBe("section")
    expect(financialSection?.kind).toBe("section")
    expect(tableNode?.kind).toBe("table")
    expect(followUpSection?.kind).toBe("section")

    if (
      introSection?.kind !== "section" ||
      financialSection?.kind !== "section" ||
      tableNode?.kind !== "table" ||
      followUpSection?.kind !== "section"
    ) {
      throw new Error("Unexpected semantic tree shape")
    }

    expect(introSection.headingNodeIds).toEqual([])
    expect(financialSection.headingNodeIds).toHaveLength(1)
    expect(financialSection.children.map((child) => child.kind)).toEqual(["heading", "paragraph"])

    const headingNode = financialSection.children[0]
    expect(headingNode?.kind).toBe("heading")
    expect(headingNode?.lineage.xpaths).toEqual(["/html[1]/body[1]/div[1]/h1[1]"])
    expect(resolveXPathHtmlSnippet(html, headingNode!.lineage.xpaths[0]!)).toBe(
      "<h1>Financial <strong>Outlook</strong></h1>",
    )
    expect(html.slice(financialSection.lineage.startIndex, financialSection.lineage.endIndex)).toBe(
      "<h1>Financial <strong>Outlook</strong></h1><p>Revenue increased <strong>20%</strong> year over year.</p>",
    )

    const strongNode = findNode(financialSection, (node) =>
      node.kind !== "text" && "tagName" in node && node.tagName === "strong",
    )
    expect(strongNode.kind).toBe("inline")

    const tableDescendant = findNode(tableNode, (node) =>
      node.kind !== "text" && "tagName" in node && node.tagName === "tr",
    )
    expect(tableDescendant.kind).toBe("container")

    expect(document.flattened.map((record) => record.kind)).toEqual(["section", "section", "table", "section"])
    expect(document.flattened[0]?.text).toBe("Intro text")
    expect(document.flattened[1]?.text).toBe(
      "Financial Outlook\n\nRevenue increased 20% year over year.",
    )
    expect(document.flattened[2]?.html).toBe(
      "<table><tr><th>Metric</th><th>Value</th></tr><tr><td>Revenue</td><td>$100M</td></tr></table>",
    )
    expect(document.flattened[3]?.text).toBe("Unheaded follow-up")
  })

  test("drops denied nodes, uses hr as a section boundary, and keeps lineage on original HTML", async () => {
    const html = `<html><body><!--ignore--><p>Alpha</p><script>secret()</script><hr><p>Beta <br> value</p><style>.x{}</style></body></html>`
    const document = await buildDocument({
      fileName: "boundaries.html",
      html,
    })

    expect(document.tree.children.map((child) => child.kind)).toEqual(["section", "section"])
    expect(document.flattened.map((record) => record.text)).toEqual(["Alpha", "Beta value"])

    const allNodes = collectNodes(document.tree)
    expect(allNodes.some((node) => node.kind === "rule")).toBe(false)
    expect(allNodes.some((node) => node.kind === "text" && node.text.includes("secret"))).toBe(false)

    const secondSection = document.tree.children[1]
    expect(secondSection?.kind).toBe("section")

    if (secondSection?.kind !== "section") {
      throw new Error("Expected a second section")
    }

    expect(html.slice(secondSection.lineage.startIndex, secondSection.lineage.endIndex)).toBe(
      "<p>Beta <br> value</p>",
    )
  })

})
