import { load } from "cheerio"
import type { AnyNode, Element } from "domhandler"

const XPATH_SEGMENT_PATTERN = /^(?<tagName>[a-z0-9_-]+)\[(?<index>\d+)\]$/i

const isElement = (node: AnyNode): node is Element => node.type === "tag"

const parseXPathSegment = (segment: string) => {
  const match = XPATH_SEGMENT_PATTERN.exec(segment)
  const tagName = match?.groups?.tagName
  const index = match?.groups?.index

  if (tagName === undefined || index === undefined) {
    throw new Error(`Unsupported XPath segment: ${segment}`)
  }

  return {
    tagName: tagName.toLowerCase(),
    index: Number.parseInt(index, 10),
  }
}

export const resolveXPathElement = (html: string, xpath: string): Element => {
  const $ = load(html, { sourceCodeLocationInfo: true })
  const segments = xpath.split("/").filter((segment) => segment.length > 0)
  let currentNodes = $.root().contents().toArray()
  let resolvedElement: Element | undefined

  for (const segment of segments) {
    const { tagName, index } = parseXPathSegment(segment)
    const matchingChildren = currentNodes.filter(
      (node): node is Element => isElement(node) && node.name.toLowerCase() === tagName,
    )

    resolvedElement = matchingChildren[index - 1]

    if (resolvedElement === undefined) {
      throw new Error(`XPath did not resolve: ${xpath}`)
    }

    currentNodes = resolvedElement.children
  }

  if (resolvedElement === undefined) {
    throw new Error(`XPath did not resolve: ${xpath}`)
  }

  return resolvedElement
}

export const resolveXPathHtmlSnippet = (html: string, xpath: string): string => {
  const element = resolveXPathElement(html, xpath)
  const location = element.sourceCodeLocation

  if (location === undefined || location === null) {
    throw new Error(`Resolved XPath has no source location: ${xpath}`)
  }

  return html.slice(location.startOffset, location.endOffset)
}
