import * as OpenAiClient from "@effect/ai-openai-compat/OpenAiClient"
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"

import { pipelineLlmRequestLimiterLayer } from "../../llm-request-limiter.js"
import type { BlockClassificationRecord, BlockClassificationResult } from "../evidence-classifier.js"
import {
  buildExtractorInputPacket,
  buildPacketExtractionPrompt,
  deriveNarrativeItemId,
  evidenceExtractorLayer,
  EvidenceExtractor,
  materializeNarrativeItems,
  materializePacketFacts,
} from "../evidence-extractor.js"
import type { EvidencePacket, EvidencePacketBlock } from "../evidence-reconciler.js"
import type { ExtractedFactCandidate, NarrativeItemCandidate } from "../fact-schema.js"
import { loadSnippetFixture, makeSnippetCandidate, makeSnippetPacket } from "./fact-observation-snippet-fixtures.js"

const makeClassificationResult = (overrides?: Partial<BlockClassificationResult>): BlockClassificationResult => ({
  usefulness: 2,
  supportScore: 0,
  targetBlockId: null,
  rationale: 'Current block is useful because "revenue increased 20%" states the fact directly.',
  ...overrides,
})

const makeClassificationRecord = (recordId: string, overrides?: Partial<BlockClassificationResult>): BlockClassificationRecord => ({
  context: {
    current: {
      blockId: recordId,
      kind: recordId.startsWith("table-") ? "table" : "section",
      markupHtml: `<div>${recordId}</div>`,
    },
    previous: null,
    next: null,
  },
  result: makeClassificationResult(overrides),
  usage: {
    inputTokens: 0,
    outputTokens: 0,
    totalCostUsd: 0,
  },
  usageEvents: [],
  usedFallback: false,
  errorMessage: null,
})

const makePacketBlock = (input: {
  readonly recordId: string
  readonly kind: EvidencePacketBlock["kind"]
  readonly role: EvidencePacketBlock["role"]
  readonly text: string
  readonly html: string
  readonly startIndex: number
  readonly endIndex: number
  readonly xpaths?: ReadonlyArray<string>
}): EvidencePacketBlock => ({
  recordId: input.recordId,
  kind: input.kind,
  role: input.role,
  text: input.text,
  html: input.html,
  lineage: {
    startIndex: input.startIndex,
    endIndex: input.endIndex,
    xpaths: [...(input.xpaths ?? [])],
  },
  classification: makeClassificationRecord(input.recordId),
})

const samplePacket: EvidencePacket = {
  packetId: "packet:table-2",
  primaryRecordId: "table-2",
  primaryKind: "table",
  blockIds: ["section-1", "table-2"],
  blocks: [
    makePacketBlock({
      recordId: "section-1",
      kind: "section",
      role: "support",
      text: "Financial Measures (Non-GAAP)",
      html: "<h2>Financial Measures (Non-GAAP)</h2>",
      startIndex: 0,
      endIndex: 38,
      xpaths: ["/html/body/h2[1]"],
    }),
    makePacketBlock({
      recordId: "table-2",
      kind: "table",
      role: "primary",
      text: "Adjusted EBITDA\n$92.3 million",
      html: "<table><tr><td>Adjusted EBITDA</td><td>$92.3 million</td></tr></table>",
      startIndex: 39,
      endIndex: 112,
      xpaths: ["/html/body/table[1]"],
    }),
  ],
  usedFallback: false,
}

const cashFlowStatementPacket: EvidencePacket = {
  packetId: "packet:table-10",
  primaryRecordId: "table-10",
  primaryKind: "table",
  blockIds: ["table-10"],
  blocks: [
    makePacketBlock({
      recordId: "table-10",
      kind: "table",
      role: "primary",
      text: "Condensed Consolidated Statements of Cash Flows (Unaudited, in millions) Net cash provided by operating activities $374 Net change in working capital $(274) Cash and cash equivalents at the end of the period $1,809",
      html: "<table></table>",
      startIndex: 0,
      endIndex: 200,
      xpaths: ["/html/body/table[2]"],
    }),
  ],
  usedFallback: false,
}

const subtotalCaptionPacket: EvidencePacket = {
  packetId: "packet:table-13407",
  primaryRecordId: "table-13407",
  primaryKind: "table",
  blockIds: ["table-13407"],
  blocks: [
    makePacketBlock({
      recordId: "table-13407",
      kind: "table",
      role: "primary",
      text: "Employee restricted shares Total equity 70,940,676 69,876,381 69,895,542",
      html: "<table><caption>Employee restricted shares</caption><tr><td>Total equity</td><td>70,940,676</td></tr></table>",
      startIndex: 0,
      endIndex: 100,
      xpaths: ["/html/body/table[3]"],
    }),
  ],
  usedFallback: false,
}

const inventedTotalDenseTablePacket: EvidencePacket = {
  packetId: "packet:table-13408",
  primaryRecordId: "table-13408",
  primaryKind: "table",
  blockIds: ["table-13408"],
  blocks: [
    makePacketBlock({
      recordId: "table-13408",
      kind: "table",
      role: "primary",
      text:
        "June 30, 2024 December 31, 2023 Additional paid-in capital 24,812,813 24,406,854 Employee restricted shares 1,441,055 783,883 70,940,676 69,876,381",
      html:
        "<table><tr><th>June 30, 2024</th><th>December 31, 2023</th></tr><tr><td>Additional paid-in capital</td><td>24,812,813</td><td>24,406,854</td></tr><tr><td>Employee restricted shares</td><td>1,441,055</td><td>783,883</td></tr><tr><td></td><td>70,940,676</td><td>69,876,381</td></tr></table>",
      startIndex: 0,
      endIndex: 180,
      xpaths: ["/html/body/table[4]"],
    }),
  ],
  usedFallback: false,
}

const denseHeaderPacket: EvidencePacket = {
  packetId: "packet:table-55987",
  primaryRecordId: "table-55987",
  primaryKind: "table",
  blockIds: ["table-55987"],
  blocks: [
    makePacketBlock({
      recordId: "table-55987",
      kind: "table",
      role: "primary",
      text: "Accumulated Investment in Mainland China as of June 30, 2024 Investment Amounts Authorized by Investment Commission, MOEA Upper Limit on Investment 49,461,079 1,596,000",
      html: "<table><caption>Accumulated Investment in Mainland China as of June 30, 2024</caption><tr><th>Investment Amounts Authorized by Investment Commission, MOEA</th><th>Upper Limit on Investment</th></tr><tr><td>49,461,079</td><td>1,596,000</td></tr></table>",
      startIndex: 0,
      endIndex: 180,
      xpaths: ["/html/body/table[4]"],
    }),
  ],
  usedFallback: false,
}

const api2023Q1ManagementCommentary =
  'SANTA CLARA, Calif., May 30, 2023 (GLOBE NEWSWIRE) -- Agora, Inc. (NASDAQ: API) (the “Company”), a pioneer and leader in real-time engagement technology, today announced its unaudited financial results for the first quarter ended March 31, 2023. “Over the past few months, we have worked diligently to streamline our organizational structure and improve our operational efficiency. Going forward, we will operate two independent divisions under separate brands and led by separate leadership teams. The U.S. and international business will operate under the Agora brand, and the China business will operate under the Shengwang brand,” said Tony Zhao, founder, chairman and CEO of Agora, Inc. “We believe that this strategic reorganization will allow us to optimally focus our resources on the priorities of each business - driving growth for the Agora business and competing more effectively for the Shengwang business - while taking into consideration the unique economic and product needs of customers in each market. This new organizational structure will also enable us to become more agile as new opportunities emerge.”'

const makeCandidate = (overrides?: Partial<ExtractedFactCandidate>): ExtractedFactCandidate => ({
  factType: "adjusted-ebitda",
  metricName: "Adjusted EBITDA",
  value: {
    kind: "money",
    amount: "92.3",
    currency: "USD",
    scale: "millions",
  },
  period: {
    label: "Q4 2025",
    fiscalPeriod: "Q4",
    fiscalYear: 2025,
  },
  segmentName: null,
  financialStatementAccount: null,
  counterparty: null,
  rowLabel: null,
  columnLabel: null,
  noteTopic: null,
  accountingBasis: "non-gaap",
  temporalKind: "actual",
  evidenceBlockIds: ["table-2", "section-1"],
  confidence: 0.98,
  ...overrides,
})

const makeNarrativeCandidate = (overrides?: Partial<NarrativeItemCandidate>): NarrativeItemCandidate => ({
  kind: "management-quote",
  text: "We are entering 2026 with strong demand and healthy momentum,",
  speakerName: "Jane Doe",
  speakerRole: "Chief Executive Officer",
  topic: "guidance",
  confidence: 0.95,
  evidenceBlockIds: ["section-1"],
  ...overrides,
})

const makeClientResponse = (
  content: string,
  usage?: OpenAiClient.CreateResponse200["usage"],
): OpenAiClient.CreateResponse200 => ({
  id: "cmpl-test",
  model: "test-model",
  created: 0,
  choices: [
    {
      index: 0,
      finish_reason: "stop",
      message: {
        role: "assistant",
        content,
      },
    },
  ],
  usage: usage ?? null,
})

const makeClientLayer = (
  createResponse: OpenAiClient.Service["createResponse"],
): Layer.Layer<OpenAiClient.OpenAiClient> =>
  Layer.succeed(OpenAiClient.OpenAiClient, {
    client: {} as OpenAiClient.Service["client"],
    createResponse,
    createResponseStream: () => Effect.die(new Error("Streaming is not used in this test")),
    createEmbedding: () => Effect.die(new Error("Embeddings are not used in this test")),
  })

const runExtractorEffect = <A>(
  effect: Effect.Effect<A, never, EvidenceExtractor>,
  clientLayer: Layer.Layer<OpenAiClient.OpenAiClient>,
): Promise<A> => {
  const extractorLayer = evidenceExtractorLayer({ model: "test-model" }).pipe(
    Layer.provideMerge(clientLayer),
    Layer.provideMerge(pipelineLlmRequestLimiterLayer()),
  )

  return effect.pipe(Effect.provide(extractorLayer), Effect.runPromise)
}

describe("EvidenceExtractor", () => {
  test("builds extractor input and prompt with ordered packet blocks", () => {
    const inputPacket = buildExtractorInputPacket(samplePacket)
    const prompt = buildPacketExtractionPrompt(samplePacket)

    expect(inputPacket.packetId).toBe("packet:table-2")
    expect(inputPacket.blocks.map((block) => block.recordId)).toEqual(["section-1", "table-2"])
    expect(inputPacket.blocks.map((block) => block.role)).toEqual(["support", "primary"])
    expect(prompt.systemPrompt).toContain("Every fact must include the packet primaryRecordId")
    expect(prompt.systemPrompt).toContain("For cash flow statement tables, extract the headline rows")
    expect(prompt.systemPrompt).toContain("For marketable securities and investment schedule tables, prefer numeric cell facts")
    expect(prompt.systemPrompt).toContain("For dense tables with merged headers or adjacent numeric columns")
    expect(prompt.systemPrompt).toContain("If a subtotal row such as Total equity appears inside a captioned note table")
    expect(prompt.systemPrompt).toContain("For value.scale, use only ones, thousands, millions, billions, or null")
    expect(prompt.systemPrompt).toContain("If the packet does not explicitly state one of those scales, return null")
    expect(prompt.systemPrompt).toContain("Only emit management-quote narrative items attributable to management or executive leadership")
    expect(prompt.systemPrompt).toContain("Guidance and risk narrative items must be direct contiguous prose spans copied exactly from the packet")
    expect(prompt.systemPrompt).toContain("Do not emit generic safe-harbor boilerplate")
    expect(prompt.systemPrompt).toContain("When one speaker is explicitly attributed and immediately continues across adjacent quoted spans")
    expect(prompt.userPrompt).toContain("Example: table-actual-fact")
    expect(prompt.userPrompt).toContain("Example: table-cash-flow-headline-rows")
    expect(prompt.userPrompt).toContain("Example: table-marketable-securities-numeric-row-fact")
    expect(prompt.userPrompt).toContain("Example: section-guidance-commentary")
    expect(prompt.userPrompt).toContain("Example: section-risk-factor-prose")
    expect(prompt.userPrompt).toContain("Example: section-adjacent-management-quotes")
    expect(prompt.userPrompt).toContain('"packetId": "packet:table-2"')
  })

  test("builds snippet prompts from source-backed HTML excerpts", async () => {
    const fixture = await loadSnippetFixture("anz-cross-table-account-context")
    const packet = makeSnippetPacket(fixture.packets[0]!)
    const prompt = buildPacketExtractionPrompt(packet)

    expect(prompt.userPrompt).toContain("Financial assets at amortized cost")
    expect(prompt.userPrompt).toContain("ANZ New Zealand (Int'l) Limited")
    expect(prompt.userPrompt).toContain('"packetId": "packet:table-41505"')
  })

  test("materializes quotes from extractor output and filters non-management speakers", () => {
    const packet: EvidencePacket = {
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      primaryKind: "section",
      blockIds: ["section-1"],
      blocks: [
        makePacketBlock({
          recordId: "section-1",
          kind: "section",
          role: "primary",
          text:
            'Financial Outlook "We are entering 2026 with strong demand and healthy momentum," said Jane Doe, Chief Executive Officer.',
          html:
            '<h2>Financial Outlook</h2><p>"We are entering 2026 with strong demand and healthy momentum," said Jane Doe, Chief Executive Officer.</p>',
          startIndex: 10,
          endIndex: 120,
          xpaths: ["/html/body/p[1]"],
        }),
      ],
      usedFallback: false,
    }

    expect(
      materializeNarrativeItems({
        packet,
        response: {
          facts: [],
          narrative: [
            makeNarrativeCandidate(),
            makeNarrativeCandidate({
              text: "The product is well received.",
              speakerName: "Alex Roe",
              speakerRole: "Investor Relations",
              topic: "results",
              confidence: 0.8,
            }),
          ],
        },
      }),
    ).toEqual([
      {
        narrativeId: deriveNarrativeItemId({
          packetId: "packet:section-1",
          primaryRecordId: "section-1",
          kind: "management-quote",
          text: "We are entering 2026 with strong demand and healthy momentum",
          speakerName: "Jane Doe",
          speakerRole: "Chief Executive Officer",
        }),
        packetId: "packet:section-1",
        primaryRecordId: "section-1",
        kind: "management-quote",
        speakerName: "Jane Doe",
        speakerRole: "Chief Executive Officer",
        text: "We are entering 2026 with strong demand and healthy momentum",
        topic: "guidance",
        confidence: 0.95,
        evidenceBlockIds: ["section-1"],
        sources: [
          {
            type: "offset-range",
            startOffset: 10,
            endOffset: 120,
          },
          {
            type: "xpath",
            value: "/html/body/p[1]",
          },
        ],
      },
    ])
  })

  test("materializes adjacent API_2023_Q1 management quotes from unified extractor output", () => {
    const packet: EvidencePacket = {
      packetId: "packet:api-2023-q1-section-3",
      primaryRecordId: "section-3",
      primaryKind: "section",
      blockIds: ["section-3"],
      blocks: [
        makePacketBlock({
          recordId: "section-3",
          kind: "section",
          role: "primary",
          text: api2023Q1ManagementCommentary,
          html: `<p>${api2023Q1ManagementCommentary}</p>`,
          startIndex: 100,
          endIndex: 1700,
          xpaths: ["/html/body/div/p[2]"],
        }),
      ],
      usedFallback: false,
    }

    expect(
      materializeNarrativeItems({
        packet,
        response: {
          facts: [],
          narrative: [
            {
              kind: "management-quote",
              text:
                "Over the past few months, we have worked diligently to streamline our organizational structure and improve our operational efficiency. Going forward, we will operate two independent divisions under separate brands and led by separate leadership teams. The U.S. and international business will operate under the Agora brand, and the China business will operate under the Shengwang brand,",
              speakerName: "Tony Zhao",
              speakerRole: "founder, chairman and CEO of Agora, Inc.",
              topic: "strategy",
              confidence: 0.94,
              evidenceBlockIds: ["section-3", "missing-block"],
            },
            {
              kind: "management-quote",
              text:
                "We believe that this strategic reorganization will allow us to optimally focus our resources on the priorities of each business - driving growth for the Agora business and competing more effectively for the Shengwang business - while taking into consideration the unique economic and product needs of customers in each market. This new organizational structure will also enable us to become more agile as new opportunities emerge.",
              speakerName: "Tony Zhao",
              speakerRole: "founder, chairman and CEO of Agora, Inc.",
              topic: "strategy",
              confidence: 0.94,
              evidenceBlockIds: ["section-3"],
            },
          ],
        },
      }),
    ).toEqual([
      {
        narrativeId: deriveNarrativeItemId({
          packetId: "packet:api-2023-q1-section-3",
          primaryRecordId: "section-3",
          kind: "management-quote",
          text:
            "We believe that this strategic reorganization will allow us to optimally focus our resources on the priorities of each business - driving growth for the Agora business and competing more effectively for the Shengwang business - while taking into consideration the unique economic and product needs of customers in each market. This new organizational structure will also enable us to become more agile as new opportunities emerge.",
          speakerName: "Tony Zhao",
          speakerRole: "founder, chairman and CEO of Agora, Inc",
        }),
        packetId: "packet:api-2023-q1-section-3",
        primaryRecordId: "section-3",
        kind: "management-quote",
        speakerName: "Tony Zhao",
        speakerRole: "founder, chairman and CEO of Agora, Inc",
        text:
          "We believe that this strategic reorganization will allow us to optimally focus our resources on the priorities of each business - driving growth for the Agora business and competing more effectively for the Shengwang business - while taking into consideration the unique economic and product needs of customers in each market. This new organizational structure will also enable us to become more agile as new opportunities emerge.",
        topic: "strategy",
        confidence: 0.94,
        evidenceBlockIds: ["section-3"],
        sources: [
          {
            type: "offset-range",
            startOffset: 100,
            endOffset: 1700,
          },
          {
            type: "xpath",
            value: "/html/body/div/p[2]",
          },
        ],
      },
      {
        narrativeId: deriveNarrativeItemId({
          packetId: "packet:api-2023-q1-section-3",
          primaryRecordId: "section-3",
          kind: "management-quote",
          text:
            "Over the past few months, we have worked diligently to streamline our organizational structure and improve our operational efficiency. Going forward, we will operate two independent divisions under separate brands and led by separate leadership teams. The U.S. and international business will operate under the Agora brand, and the China business will operate under the Shengwang brand",
          speakerName: "Tony Zhao",
          speakerRole: "founder, chairman and CEO of Agora, Inc",
        }),
        packetId: "packet:api-2023-q1-section-3",
        primaryRecordId: "section-3",
        kind: "management-quote",
        speakerName: "Tony Zhao",
        speakerRole: "founder, chairman and CEO of Agora, Inc",
        text:
          "Over the past few months, we have worked diligently to streamline our organizational structure and improve our operational efficiency. Going forward, we will operate two independent divisions under separate brands and led by separate leadership teams. The U.S. and international business will operate under the Agora brand, and the China business will operate under the Shengwang brand",
        topic: "strategy",
        confidence: 0.94,
        evidenceBlockIds: ["section-3"],
        sources: [
          {
            type: "offset-range",
            startOffset: 100,
            endOffset: 1700,
          },
          {
            type: "xpath",
            value: "/html/body/div/p[2]",
          },
        ],
      },
    ])
  })

  test("materializes non-quote guidance and risk narrative items without speaker attribution", () => {
    const packet: EvidencePacket = {
      packetId: "packet:section-6",
      primaryRecordId: "section-6",
      primaryKind: "section",
      blockIds: ["section-6"],
      blocks: [
        makePacketBlock({
          recordId: "section-6",
          kind: "section",
          role: "primary",
          text:
            "A reconciliation of this non-GAAP financial guidance measure to a corresponding GAAP financial guidance measure is not available on a forward-looking basis because we do not provide guidance on GAAP income (loss) from operations without unreasonable effort. These risks and uncertainties include risks associated with our ability to attract new customers and manage our growth.",
          html:
            "<p>A reconciliation of this non-GAAP financial guidance measure to a corresponding GAAP financial guidance measure is not available on a forward-looking basis because we do not provide guidance on GAAP income (loss) from operations without unreasonable effort. These risks and uncertainties include risks associated with our ability to attract new customers and manage our growth.</p>",
          startIndex: 40,
          endIndex: 420,
          xpaths: ["/html/body/p[3]"],
        }),
      ],
      usedFallback: false,
    }

    const items = materializeNarrativeItems({
      packet,
      response: {
        narrative: [
          {
            kind: "guidance",
            text:
              "A reconciliation of this non-GAAP financial guidance measure to a corresponding GAAP financial guidance measure is not available on a forward-looking basis because we do not provide guidance on GAAP income (loss) from operations without unreasonable effort.",
            speakerName: "Jane Doe",
            speakerRole: "Chief Executive Officer",
            topic: "guidance",
            confidence: 0.84,
            evidenceBlockIds: ["section-6", "missing-block"],
          },
          {
            kind: "risk",
            text:
              "These risks and uncertainties include risks associated with our ability to attract new customers and manage our growth.",
            speakerName: "Jane Doe",
            speakerRole: "Chief Executive Officer",
            topic: "risk",
            confidence: 0.81,
            evidenceBlockIds: ["section-6"],
          },
        ],
      },
    })

    expect(items).toHaveLength(2)
    expect(items).toContainEqual({
      narrativeId: deriveNarrativeItemId({
        packetId: "packet:section-6",
        primaryRecordId: "section-6",
        kind: "guidance",
        text:
          "A reconciliation of this non-GAAP financial guidance measure to a corresponding GAAP financial guidance measure is not available on a forward-looking basis because we do not provide guidance on GAAP income (loss) from operations without unreasonable effort.",
        speakerName: null,
        speakerRole: null,
      }),
      packetId: "packet:section-6",
      primaryRecordId: "section-6",
      kind: "guidance",
      speakerName: null,
      speakerRole: null,
      text:
        "A reconciliation of this non-GAAP financial guidance measure to a corresponding GAAP financial guidance measure is not available on a forward-looking basis because we do not provide guidance on GAAP income (loss) from operations without unreasonable effort.",
      topic: "guidance",
      confidence: 0.84,
      evidenceBlockIds: ["section-6"],
      sources: [
        {
          type: "offset-range",
          startOffset: 40,
          endOffset: 420,
        },
        {
          type: "xpath",
          value: "/html/body/p[3]",
        },
      ],
    })
    expect(items).toContainEqual({
      narrativeId: deriveNarrativeItemId({
        packetId: "packet:section-6",
        primaryRecordId: "section-6",
        kind: "risk",
        text:
          "These risks and uncertainties include risks associated with our ability to attract new customers and manage our growth.",
        speakerName: null,
        speakerRole: null,
      }),
      packetId: "packet:section-6",
      primaryRecordId: "section-6",
      kind: "risk",
      speakerName: null,
      speakerRole: null,
      text:
        "These risks and uncertainties include risks associated with our ability to attract new customers and manage our growth.",
      topic: "risk",
      confidence: 0.81,
      evidenceBlockIds: ["section-6"],
      sources: [
        {
          type: "offset-range",
          startOffset: 40,
          endOffset: 420,
        },
        {
          type: "xpath",
          value: "/html/body/p[3]",
        },
      ],
    })
  })

  test("drops boilerplate non-quote narrative items for safe harbor and webcast logistics", () => {
    const packet: EvidencePacket = {
      packetId: "packet:section-8",
      primaryRecordId: "section-8",
      primaryKind: "section",
      blockIds: ["section-8"],
      blocks: [
        makePacketBlock({
          recordId: "section-8",
          kind: "section",
          role: "primary",
          text:
            "This press release contains forward-looking statements within the meaning of the Private Securities Litigation Reform Act of 1995. The company will host a conference call and webcast for analysts and investors tomorrow.",
          html:
            "<p>This press release contains forward-looking statements within the meaning of the Private Securities Litigation Reform Act of 1995. The company will host a conference call and webcast for analysts and investors tomorrow.</p>",
          startIndex: 0,
          endIndex: 220,
          xpaths: ["/html/body/p[8]"],
        }),
      ],
      usedFallback: false,
    }

    expect(
      materializeNarrativeItems({
        packet,
        response: {
          narrative: [
            {
              kind: "risk",
              text:
                "This press release contains forward-looking statements within the meaning of the Private Securities Litigation Reform Act of 1995.",
              speakerName: null,
              speakerRole: null,
              topic: "risk",
              confidence: 0.75,
              evidenceBlockIds: ["section-8"],
            },
            {
              kind: "guidance",
              text: "The company will host a conference call and webcast for analysts and investors tomorrow.",
              speakerName: null,
              speakerRole: null,
              topic: "guidance",
              confidence: 0.72,
              evidenceBlockIds: ["section-8"],
            },
          ],
        },
      }),
    ).toEqual([])
  })

  test("materializes packet facts with deterministic sources and stable ids", async () => {
    const rawResponse = JSON.stringify({ facts: [makeCandidate()], narrative: [] })

    const [leftFact] = await Effect.runPromise(
        materializePacketFacts({
          packet: samplePacket,
          response: { facts: [makeCandidate()], narrative: [] },
          rawResponse,
        }),
    )
    const [rightFact] = await Effect.runPromise(
        materializePacketFacts({
          packet: samplePacket,
          response: { facts: [makeCandidate()], narrative: [] },
          rawResponse,
        }),
    )

    expect(leftFact?.factId).toBe(rightFact?.factId)
    expect(leftFact?.sources).toEqual([
      {
        type: "offset-range",
        startOffset: 39,
        endOffset: 112,
      },
      {
        type: "xpath",
        value: "/html/body/table[1]",
      },
      {
        type: "offset-range",
        startOffset: 0,
        endOffset: 38,
      },
      {
        type: "xpath",
        value: "/html/body/h2[1]",
      },
    ])
  })

  test("rejects unknown packet block ids during deterministic post-processing", async () => {
    await expect(
      Effect.runPromise(
        materializePacketFacts({
          packet: samplePacket,
          response: {
            facts: [
              makeCandidate({
                evidenceBlockIds: ["table-2", "section-999"],
              }),
            ],
            narrative: [],
          },
          rawResponse: JSON.stringify({
            facts: [makeCandidate({ evidenceBlockIds: ["table-2", "section-999"] })],
            narrative: [],
          }),
        }),
      ),
    ).rejects.toMatchObject({
      _tag: "EvidenceExtractorContractError",
    })
  })

  test("rejects facts that omit the packet primary from evidenceBlockIds", async () => {
    await expect(
      Effect.runPromise(
        materializePacketFacts({
          packet: samplePacket,
          response: {
            facts: [
              makeCandidate({
                evidenceBlockIds: ["section-1"],
              }),
            ],
            narrative: [],
          },
          rawResponse: JSON.stringify({
            facts: [makeCandidate({ evidenceBlockIds: ["section-1"] })],
            narrative: [],
          }),
        }),
      ),
    ).rejects.toMatchObject({
      _tag: "EvidenceExtractorContractError",
    })
  })

  test("extracts multiple facts and deduplicates exact within-packet duplicates", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(
          JSON.stringify({
            facts: [
              makeCandidate(),
              makeCandidate(),
              makeCandidate({
                factType: "adjusted-ebitda-margin",
                metricName: "Adjusted EBITDA Margin",
                value: {
                  kind: "percent",
                  value: "24.5",
                },
                evidenceBlockIds: ["table-2"],
                confidence: 0.93,
              }),
            ],
            narrative: [],
          }),
          {
            prompt_tokens: 6,
            completion_tokens: 5,
            total_tokens: 11,
          },
        ),
        {} as never,
      ]),
    )

    const result = await runExtractorEffect(
      Effect.gen(function* () {
        const extractor = yield* EvidenceExtractor
        return yield* extractor.extractPacket(samplePacket)
      }),
      clientLayer,
    )

    expect(result.usedFallback).toBe(false)
    expect(result.errorMessage).toBeNull()
    expect(result.facts).toHaveLength(2)
    expect(result.facts.map((fact) => fact.factType)).toEqual(["adjusted-ebitda", "adjusted-ebitda-margin"])
    expect(result.usage).toEqual({
      inputTokens: 6,
      outputTokens: 5,
      totalCostUsd: 0,
    })
  })

  test("extracts snippet facts with financial statement account context", async () => {
    const fixture = await loadSnippetFixture("anz-cross-table-account-context")
    const packet = makeSnippetPacket(fixture.packets[0]!)
    const packetFacts = fixture.facts
      .filter((fact) => fact.packetId === packet.packetId)
      .map((fact) => makeSnippetCandidate(fact))
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(JSON.stringify({ facts: packetFacts, narrative: [] })),
        {} as never,
      ]),
    )

    const result = await runExtractorEffect(
      Effect.gen(function* () {
        const extractor = yield* EvidenceExtractor
        return yield* extractor.extractPacket(packet)
      }),
      clientLayer,
    )

    expect(result.usedFallback).toBe(false)
    expect(result.facts).toHaveLength(1)
    expect(result.facts[0]?.financialStatementAccount).toBe("Financial assets at amortized cost")
    expect(result.facts[0]?.counterparty).toBe("ANZ New Zealand (Int'l) Limited")
    expect(result.facts[0]?.rowLabel).toBe("ANZ New Zealand (Int'l) Limited")
    expect(result.facts[0]?.columnLabel).toBe("Fair Value")
  })

  test("extracts snippet facts with row-level counterparty identity", async () => {
    const fixture = await loadSnippetFixture("tsmc-note-schedule-row-identity")
    const packet = makeSnippetPacket(fixture.packets[0]!)
    const packetFacts = fixture.facts
      .filter((fact) => fact.packetId === packet.packetId)
      .map((fact) => makeSnippetCandidate(fact))
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(JSON.stringify({ facts: packetFacts, narrative: [] })),
        {} as never,
      ]),
    )

    const result = await runExtractorEffect(
      Effect.gen(function* () {
        const extractor = yield* EvidenceExtractor
        return yield* extractor.extractPacket(packet)
      }),
      clientLayer,
    )

    expect(result.usedFallback).toBe(false)
    expect(result.facts).toHaveLength(3)
    expect(result.facts.map((fact) => fact.counterparty).sort()).toEqual([
      "Daimler Trucks Finance North America LLC",
      "General Motors Financial Company, Inc.",
      "Sumitomo Mitsui Trust Bank, Limited",
    ])
    expect(result.facts.every((fact) => fact.segmentName === "TSMC Global")).toBe(true)
    expect(result.facts.every((fact) => fact.columnLabel === "Ending Balance")).toBe(true)
  })

  test("drops MOEA header-confusion facts from ambiguous investment schedule tables", async () => {
    const fixture = await loadSnippetFixture("tsm-moea-header-ambiguity")
    const packet = makeSnippetPacket(fixture.packets[0]!)

    const facts = await Effect.runPromise(
      materializePacketFacts({
        packet,
        response: {
          facts: [
            {
              factType: "investment-amount",
              metricName: "Investment Amounts Authorized by Investment Commission, MOEA",
              value: {
                kind: "money",
                amount: "1,596,000",
                currency: "USD",
                scale: "thousands",
              },
              period: {
                label: "June 30, 2024",
                fiscalPeriod: null,
                fiscalYear: 2024,
              },
              segmentName: null,
              financialStatementAccount: null,
              counterparty: null,
              rowLabel: null,
              columnLabel: null,
              noteTopic: null,
              accountingBasis: "gaap",
              temporalKind: "actual",
              evidenceBlockIds: [packet.primaryRecordId],
              confidence: 0.82,
            },
            {
              factType: "investment-amount",
              metricName: "Investment Amounts Authorized by Investment Commission, MOEA",
              value: {
                kind: "money",
                amount: "49,461,079",
                currency: "USD",
                scale: "thousands",
              },
              period: {
                label: "June 30, 2024",
                fiscalPeriod: null,
                fiscalYear: 2024,
              },
              segmentName: null,
              financialStatementAccount: null,
              counterparty: null,
              rowLabel: null,
              columnLabel: null,
              noteTopic: null,
              accountingBasis: "gaap",
              temporalKind: "actual",
              evidenceBlockIds: [packet.primaryRecordId],
              confidence: 0.82,
            },
          ],
          narrative: [],
        },
        rawResponse: JSON.stringify({ facts: [], narrative: [] }),
      }),
    )

    expect(facts).toEqual([])
  })

  test("infers caption context for subtotal rows inside note tables", async () => {
    const [fact] = await Effect.runPromise(
      materializePacketFacts({
        packet: subtotalCaptionPacket,
        response: {
          facts: [
            makeCandidate({
              factType: "total-equity",
              metricName: "Total equity",
              value: {
                kind: "money",
                amount: "70,940,676",
                currency: "USD",
                scale: null,
              },
              period: {
                label: "June 30, 2024",
                fiscalPeriod: null,
                fiscalYear: 2024,
              },
              rowLabel: null,
              noteTopic: null,
              evidenceBlockIds: ["table-13407"],
              confidence: 0.81,
            }),
          ],
          narrative: [],
        },
        rawResponse: JSON.stringify({ facts: [], narrative: [] }),
      }),
    )

    expect(fact?.rowLabel).toBe("Employee restricted shares")
    expect(fact?.noteTopic).toBe("Employee restricted shares")
  })

  test("fills dense-table security context from row and caption when the candidate omits it", async () => {
    const fixture = await loadSnippetFixture("anz-cross-table-account-context")
    const packet = makeSnippetPacket(fixture.packets[0]!)

    const [fact] = await Effect.runPromise(
      materializePacketFacts({
        packet,
        response: {
          facts: [
            {
              factType: "marketable-securities-fair-value",
              metricName: "Fair Value",
              value: {
                kind: "money",
                amount: "3,252",
                currency: "USD",
                scale: "thousands",
              },
              period: {
                label: "June 30, 2024",
                fiscalPeriod: null,
                fiscalYear: 2024,
              },
              segmentName: null,
              financialStatementAccount: null,
              counterparty: null,
              rowLabel: "ANZ New Zealand (Int'l) Limited",
              columnLabel: null,
              noteTopic: null,
              accountingBasis: "gaap",
              temporalKind: "actual",
              evidenceBlockIds: [packet.primaryRecordId],
              confidence: 0.93,
            },
          ],
          narrative: [],
        },
        rawResponse: JSON.stringify({ facts: [], narrative: [] }),
      }),
    )

    expect(fact).toMatchObject({
      financialStatementAccount: "Financial assets at amortized cost",
      counterparty: "ANZ New Zealand (Int'l) Limited",
      rowLabel: "ANZ New Zealand (Int'l) Limited",
      columnLabel: "Fair Value",
      noteTopic: "Financial assets",
    })
  })

  test("drops header-derived facts from dense numeric tables even without the MOEA special case", async () => {
    const facts = await Effect.runPromise(
      materializePacketFacts({
        packet: denseHeaderPacket,
        response: {
          facts: [
            {
              factType: "investment-amount",
              metricName: "Upper Limit on Investment",
              value: {
                kind: "money",
                amount: "1,596,000",
                currency: "USD",
                scale: null,
              },
              period: {
                label: "June 30, 2024",
                fiscalPeriod: null,
                fiscalYear: 2024,
              },
              segmentName: null,
              financialStatementAccount: null,
              counterparty: null,
              rowLabel: null,
              columnLabel: null,
              noteTopic: null,
              accountingBasis: "gaap",
              temporalKind: "actual",
              evidenceBlockIds: [denseHeaderPacket.primaryRecordId],
              confidence: 0.82,
            },
          ],
          narrative: [],
        },
        rawResponse: JSON.stringify({ facts: [], narrative: [] }),
      }),
    )

    expect(facts).toEqual([])
  })

  test("drops invented bare total facts from dense tables when the packet never labels them as total", async () => {
    const facts = await Effect.runPromise(
      materializePacketFacts({
        packet: inventedTotalDenseTablePacket,
        response: {
          facts: [
            makeCandidate({
              factType: "additional-paid-in-capital",
              metricName: "Total",
              value: {
                kind: "money",
                amount: "70,940,676",
                currency: "USD",
                scale: null,
              },
              period: {
                label: "June 30, 2024",
                fiscalPeriod: null,
                fiscalYear: 2024,
              },
              financialStatementAccount: "Additional paid-in capital",
              rowLabel: "Total",
              evidenceBlockIds: ["table-13408"],
              confidence: 0.84,
            }),
          ],
          narrative: [],
        },
        rawResponse: JSON.stringify({ facts: [], narrative: [] }),
      }),
    )

    expect(facts).toEqual([])
  })

  test("canonicalizes known fact type aliases during post-processing", async () => {
    const facts = await Effect.runPromise(
      materializePacketFacts({
        packet: samplePacket,
        response: {
          facts: [
            makeCandidate({
              factType: "operating-income-guidance",
              metricName: "Non-GAAP income from operations",
              value: {
                kind: "text",
                value: "$1.0 - $2.0 million",
              },
              period: {
                label: "First Quarter",
                fiscalPeriod: "Q1",
                fiscalYear: 2026,
              },
              accountingBasis: "non-gaap",
              temporalKind: "guidance",
            }),
            makeCandidate({
              factType: "cash-and-cash-equivalents-end",
              metricName: "Cash and cash equivalents at the end of the period",
            }),
          ],
          narrative: [],
        },
        rawResponse: JSON.stringify({ facts: [], narrative: [] }),
      }),
    )

    expect(facts.map((fact) => fact.factType).sort()).toEqual([
      "cash-and-cash-equivalents-end-of-period",
      "income-from-operations-guidance",
    ])
  })

  test("infers fiscal periods conservatively from period labels", async () => {
    const guidanceFacts = await Effect.runPromise(
      materializePacketFacts({
        packet: samplePacket,
        response: {
          facts: [
            makeCandidate({
              factType: "revenue-guidance",
              metricName: "Revenue",
              value: {
                kind: "text",
                value: "$10 - $12 million",
              },
              temporalKind: "guidance",
              period: {
                label: "First Quarter",
                fiscalPeriod: null,
              fiscalYear: 2026,
              },
            }),
          ],
          narrative: [],
        },
        rawResponse: JSON.stringify({ facts: [], narrative: [] }),
      }),
    )

    const cashFlowFacts = await Effect.runPromise(
      materializePacketFacts({
        packet: cashFlowStatementPacket,
        response: {
          facts: [
            makeCandidate({
              factType: "net-cash-provided-by-operating-activities",
              metricName: "Net cash provided by operating activities",
              period: {
                label: "Three Months Ended December 31, 2025",
                fiscalPeriod: null,
                fiscalYear: null,
              },
              evidenceBlockIds: ["table-10"],
            }),
            makeCandidate({
              factType: "cash-and-cash-equivalents-end-of-period",
              metricName: "Cash and cash equivalents at the end of the period",
              period: {
                label: "December 31, 2025",
                fiscalPeriod: "FY",
                fiscalYear: null,
              },
              evidenceBlockIds: ["table-10"],
            }),
          ],
          narrative: [],
        },
        rawResponse: JSON.stringify({ facts: [], narrative: [] }),
      }),
    )

    expect(guidanceFacts[0]?.period).toEqual({
      label: "First Quarter",
      fiscalPeriod: "Q1",
      fiscalYear: 2026,
    })
    expect(cashFlowFacts.map((fact) => fact.period).sort((left, right) => (left?.label ?? "").localeCompare(right?.label ?? ""))).toEqual([
      {
        label: "Three Months Ended December 31, 2025",
        fiscalPeriod: "Q4",
        fiscalYear: 2025,
      },
      {
        label: "Year Ended December 31, 2025",
        fiscalPeriod: "FY",
        fiscalYear: 2025,
      },
    ])
  })

  test("drops unsupported inferred scales when the packet does not state them", async () => {
    const [fact] = await Effect.runPromise(
      materializePacketFacts({
        packet: samplePacket,
        response: {
          facts: [
            makeCandidate({
              factType: "free-cash-flow",
              metricName: "Free cash flow",
              value: {
                kind: "money",
                amount: "12,860",
                currency: "USD",
              scale: "billions",
              },
            }),
          ],
          narrative: [],
        },
        rawResponse: JSON.stringify({ facts: [], narrative: [] }),
      }),
    )

    expect(fact?.value).toEqual({
      kind: "money",
      amount: "12,860",
      currency: "USD",
      scale: null,
    })
  })

  test("keeps only headline facts for cash flow statement packets", async () => {
    const facts = await Effect.runPromise(
      materializePacketFacts({
        packet: cashFlowStatementPacket,
        response: {
          facts: [
            makeCandidate({
              factType: "net-cash-provided-by-operating-activities",
              metricName: "Net cash provided by operating activities",
              evidenceBlockIds: ["table-10"],
            }),
            makeCandidate({
              factType: "net-change-in-working-capital",
              metricName: "Net change in working capital",
              evidenceBlockIds: ["table-10"],
            }),
            makeCandidate({
              factType: "cash-and-cash-equivalents-end-of-period",
              metricName: "Cash and cash equivalents at the end of the period",
              evidenceBlockIds: ["table-10"],
            }),
          ],
          narrative: [],
        },
        rawResponse: JSON.stringify({ facts: [], narrative: [] }),
      }),
    )

    expect(facts.map((fact) => fact.metricName).sort()).toEqual([
      "Cash and cash equivalents at the end of the period",
      "Net cash provided by operating activities",
    ])
  })

  test("normalizes negative presentation for net cash used facts", async () => {
    const [fact] = await Effect.runPromise(
      materializePacketFacts({
        packet: cashFlowStatementPacket,
        response: {
          facts: [
            makeCandidate({
              factType: "net-cash-used-in-investing-activities",
              metricName: "Net cash used in investing activities",
              value: {
                kind: "money",
                amount: "(527)",
                currency: "USD",
                scale: "millions",
              },
              evidenceBlockIds: ["table-10"],
            }),
          ],
          narrative: [],
        },
        rawResponse: JSON.stringify({ facts: [], narrative: [] }),
      }),
    )

    expect(fact?.value).toEqual({
      kind: "money",
      amount: "527",
      currency: "USD",
      scale: "millions",
    })
  })

  test("falls back locally when the provider returns malformed JSON", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse("not-json", {
          prompt_tokens: 4,
          completion_tokens: 2,
          total_tokens: 6,
        }),
        {} as never,
      ]),
    )

    const result = await runExtractorEffect(
      Effect.gen(function* () {
        const extractor = yield* EvidenceExtractor
        return yield* extractor.extractPacket(samplePacket)
      }),
      clientLayer,
    )

    expect(result.packetId).toBe("packet:table-2")
    expect(result.facts).toEqual([])
    expect(result.usedFallback).toBe(true)
    expect(result.errorMessage).toContain("Extractor response did not match the expected JSON schema")
    expect(result.errorMessage).toContain("JSON")
    expect(result.usage).toEqual({
      inputTokens: 8,
      outputTokens: 4,
      totalCostUsd: 0,
    })
  })

  test("drops malformed fact candidates without falling back the packet", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(
          JSON.stringify({
            facts: [
              makeCandidate({
                value: {
                  kind: "money",
                  amount: "92.3",
                  currency: "USD",
                  scale: "units" as never,
                },
              }),
            ],
            narrative: [],
          }),
          {
            prompt_tokens: 4,
            completion_tokens: 2,
            total_tokens: 6,
          },
        ),
        {} as never,
      ]),
    )

    const result = await runExtractorEffect(
      Effect.gen(function* () {
        const extractor = yield* EvidenceExtractor
        return yield* extractor.extractPacket(samplePacket)
      }),
      clientLayer,
    )

    expect(result.packetId).toBe("packet:table-2")
    expect(result.facts).toEqual([])
    expect(result.narrative).toEqual([])
    expect(result.usedFallback).toBe(false)
    expect(result.errorMessage).toBeNull()
  })

  test("drops contract-invalid fact candidates without falling back the packet", async () => {
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(
          JSON.stringify({
            facts: [
              makeCandidate({
                evidenceBlockIds: ["table-2", "section-999"],
              }),
            ],
            narrative: [],
          }),
          {
            prompt_tokens: 5,
            completion_tokens: 3,
            total_tokens: 8,
          },
        ),
        {} as never,
      ]),
    )

    const result = await runExtractorEffect(
      Effect.gen(function* () {
        const extractor = yield* EvidenceExtractor
        return yield* extractor.extractPacket(samplePacket)
      }),
      clientLayer,
    )

    expect(result.packetId).toBe("packet:table-2")
    expect(result.facts).toEqual([])
    expect(result.narrative).toEqual([])
    expect(result.usedFallback).toBe(false)
    expect(result.errorMessage).toBeNull()
    expect(result.usage).toEqual({
      inputTokens: 5,
      outputTokens: 3,
      totalCostUsd: 0,
    })
  })

  test("keeps valid quotes when malformed fact candidates are present in the same response", async () => {
    const quotePacket: EvidencePacket = {
      packetId: "packet:section-1",
      primaryRecordId: "section-1",
      primaryKind: "section",
      blockIds: ["section-1"],
      blocks: [
        makePacketBlock({
          recordId: "section-1",
          kind: "section",
          role: "primary",
          text:
            'Financial Outlook "We are entering 2026 with strong demand and healthy momentum," said Jane Doe, Chief Executive Officer.',
          html:
            '<h2>Financial Outlook</h2><p>"We are entering 2026 with strong demand and healthy momentum," said Jane Doe, Chief Executive Officer.</p>',
          startIndex: 10,
          endIndex: 120,
          xpaths: ["/html/body/p[1]"],
        }),
      ],
      usedFallback: false,
    }
    const clientLayer = makeClientLayer(() =>
      Effect.succeed([
        makeClientResponse(
          JSON.stringify({
            facts: [
              {
                factType: "revenue-guidance",
                metricName: "Revenue guidance",
                value: {
                  kind: "text",
                },
                period: null,
                segmentName: null,
                financialStatementAccount: null,
                counterparty: null,
                rowLabel: null,
                columnLabel: null,
                noteTopic: null,
                accountingBasis: "unknown",
                temporalKind: "guidance",
                evidenceBlockIds: ["section-1"],
                confidence: 0.8,
              },
            ],
            narrative: [
              {
                kind: "management-quote",
                text: "We are entering 2026 with strong demand and healthy momentum",
                speakerName: "Jane Doe",
                speakerRole: "Chief Executive Officer",
                topic: "guidance",
                confidence: 0.95,
                evidenceBlockIds: ["section-1"],
              },
            ],
          }),
        ),
        {} as never,
      ]),
    )

    const result = await runExtractorEffect(
      Effect.gen(function* () {
        const extractor = yield* EvidenceExtractor
        return yield* extractor.extractPacket(quotePacket)
      }),
      clientLayer,
    )

    expect(result.usedFallback).toBe(false)
    expect(result.errorMessage).toBeNull()
    expect(result.facts).toEqual([])
    expect(result.narrative).toEqual([
      expect.objectContaining({
        packetId: "packet:section-1",
        primaryRecordId: "section-1",
        kind: "management-quote",
        speakerName: "Jane Doe",
        speakerRole: "Chief Executive Officer",
        topic: "guidance",
      }),
    ])
  })
})
