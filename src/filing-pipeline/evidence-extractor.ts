import { createHash } from "node:crypto"

import * as OpenAiClient from "@effect/ai-openai-compat/OpenAiClient"
import * as Context from "effect/Context"
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient"
import { Config, Effect, Layer, Schema } from "effect"

import {
  buildLlmUsageEventFromOpenAiUsage,
  type LlmTokenPricing,
  LlmUsageEvent,
  sumLlmUsageEvents,
} from "../llm-usage.js"
import { PipelineLlmRequestLimiter } from "../llm-request-limiter.js"
import {
  EvidenceExtractorContractError,
  EvidenceExtractorInvocationError,
  EvidenceExtractorValidationError,
} from "./errors.js"
import type { EvidencePacket } from "./evidence-reconciler.js"
import {
  type ExtractedFact,
  type ExtractedFactCandidate,
  ExtractedFactCandidate as ExtractedFactCandidateSchema,
  type NarrativeItem,
  NarrativeItemCandidate as NarrativeItemCandidateSchema,
  type PacketExtractionRecord,
  PacketExtractionResponse,
  type SourceReference,
} from "./fact-schema.js"

const EXTRACTOR_RETRY_COUNT = 1
const defaultExtractorBaseUrl = "https://api.openai.com/v1"

const BlockKind = Schema.Literals(["section", "table"])
const BlockRole = Schema.Literals(["primary", "support", "context"])

export type EvidenceExtractorError =
  | EvidenceExtractorInvocationError
  | EvidenceExtractorValidationError
  | EvidenceExtractorContractError

export const ExtractorInputBlock = Schema.Struct({
  recordId: Schema.String,
  kind: BlockKind,
  role: BlockRole,
  text: Schema.String,
  markupHtml: Schema.String,
})

export type ExtractorInputBlock = typeof ExtractorInputBlock.Type

export const ExtractorInputPacket = Schema.Struct({
  packetId: Schema.String,
  primaryRecordId: Schema.String,
  primaryKind: BlockKind,
  usedFallback: Schema.Boolean,
  blocks: Schema.Array(ExtractorInputBlock),
})

export type ExtractorInputPacket = typeof ExtractorInputPacket.Type

export type PacketExtractionWithUsage = {
  readonly facts: ReadonlyArray<ExtractedFact>
  readonly narrative: ReadonlyArray<NarrativeItem>
  readonly usageEvents: ReadonlyArray<LlmUsageEvent>
}

export type PacketExtractionPrompt = {
  readonly input: ExtractorInputPacket
  readonly systemPrompt: string
  readonly userPrompt: string
}

export class EvidenceExtractor extends Context.Service<
  EvidenceExtractor,
  {
    readonly extractPacket: (packet: EvidencePacket) => Effect.Effect<PacketExtractionRecord>
    readonly extractPackets: (packets: ReadonlyArray<EvidencePacket>) => Effect.Effect<ReadonlyArray<PacketExtractionRecord>>
  }
>()("@stockstory/EvidenceExtractor") {}

const extractorPromptExamples = [
  {
    label: "table-actual-fact",
    input: {
      packetId: "packet:table-42",
      primaryRecordId: "table-42",
      primaryKind: "table",
      usedFallback: false,
      blocks: [
        {
          recordId: "section-41",
          kind: "section",
          role: "support",
          text: "Financial Measures (Non-GAAP)",
          markupHtml: "<h2>Financial Measures (Non-GAAP)</h2>",
        },
        {
          recordId: "table-42",
          kind: "table",
          role: "primary",
          text: "Adjusted EBITDA\n$92.3 million",
          markupHtml: "<table><tr><th>Measure</th><th>Q4 2025</th></tr><tr><td>Adjusted EBITDA</td><td>$92.3 million</td></tr></table>",
        },
      ],
    } satisfies ExtractorInputPacket,
    output: {
      facts: [
        {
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
          evidenceBlockIds: ["table-42", "section-41"],
          confidence: 0.98,
        },
      ],
      narrative: [],
    } satisfies typeof PacketExtractionResponse.Type,
  },
  {
    label: "table-guidance-facts",
    input: {
      packetId: "packet:table-296",
      primaryRecordId: "table-296",
      primaryKind: "table",
      usedFallback: false,
      blocks: [
        {
          recordId: "section-5",
          kind: "section",
          role: "support",
          text: "Financial First Quarter and Full Year 2026 Outlook",
          markupHtml: "<h2>Financial First Quarter and Full Year 2026 Outlook</h2>",
        },
        {
          recordId: "table-296",
          kind: "table",
          role: "primary",
          text: "First Quarter Full Year (in millions) Total revenue $64.2 - $64.8 $273.0 - $276.0 Non-GAAP income from operations $1.0 - $2.0 $8.0 - $12.0",
          markupHtml: "<table><tr><th></th><th>First Quarter</th><th>Full Year</th></tr><tr><td>Total revenue</td><td>$64.2 - $64.8</td><td>$273.0 - $276.0</td></tr><tr><td>Non-GAAP income from operations</td><td>$1.0 - $2.0</td><td>$8.0 - $12.0</td></tr></table>",
        },
      ],
    } satisfies ExtractorInputPacket,
    output: {
      facts: [
        {
          factType: "revenue-guidance",
          metricName: "Total revenue",
          value: {
            kind: "text",
            value: "$64.2 - $64.8 million",
          },
          period: {
            label: "First Quarter",
            fiscalPeriod: "Q1",
            fiscalYear: 2026,
          },
          segmentName: null,
          financialStatementAccount: null,
          counterparty: null,
          rowLabel: null,
          columnLabel: null,
          noteTopic: null,
          accountingBasis: "gaap",
          temporalKind: "guidance",
          evidenceBlockIds: ["table-296", "section-5"],
          confidence: 0.96,
        },
        {
          factType: "income-from-operations-guidance",
          metricName: "Non-GAAP income from operations",
          value: {
            kind: "text",
            value: "$8.0 - $12.0 million",
          },
          period: {
            label: "Full Year",
            fiscalPeriod: "FY",
            fiscalYear: 2026,
          },
          segmentName: null,
          financialStatementAccount: null,
          counterparty: null,
          rowLabel: null,
          columnLabel: null,
          noteTopic: null,
          accountingBasis: "non-gaap",
          temporalKind: "guidance",
          evidenceBlockIds: ["table-296"],
          confidence: 0.95,
        },
      ],
      narrative: [],
    } satisfies typeof PacketExtractionResponse.Type,
  },
  {
    label: "table-cash-flow-headline-rows",
    input: {
      packetId: "packet:table-99",
      primaryRecordId: "table-99",
      primaryKind: "table",
      usedFallback: false,
      blocks: [
        {
          recordId: "table-99",
          kind: "table",
          role: "primary",
          text: "Statements of Cash Flows (Unaudited, in millions) Three Months Ended December 31, 2025 Year Ended December 31, 2025 Net cash provided by operating activities $ 374 $ 1,731 Net cash used in investing activities $ (527 ) $ (1,274 ) Net cash used in financing activities $ (53 ) $ (845 ) Cash and cash equivalents at the end of the period $ 1,809 $ 1,809",
          markupHtml:
            "<table><tr><th></th><th>Three Months Ended December 31, 2025</th><th>Year Ended December 31, 2025</th></tr><tr><td>Net cash provided by operating activities</td><td>$374</td><td>$1,731</td></tr><tr><td>Net cash used in investing activities</td><td>$(527)</td><td>$(1,274)</td></tr><tr><td>Net cash used in financing activities</td><td>$(53)</td><td>$(845)</td></tr><tr><td>Cash and cash equivalents at the end of the period</td><td>$1,809</td><td>$1,809</td></tr></table>",
        },
      ],
    } satisfies ExtractorInputPacket,
    output: {
      facts: [
        {
          factType: "net-cash-provided-by-operating-activities",
          metricName: "Net cash provided by operating activities",
          value: {
            kind: "money",
            amount: "374",
            currency: "USD",
            scale: "millions",
          },
          period: {
            label: "Three Months Ended December 31, 2025",
            fiscalPeriod: "Q4",
            fiscalYear: 2025,
          },
          segmentName: null,
          financialStatementAccount: null,
          counterparty: null,
          rowLabel: null,
          columnLabel: null,
          noteTopic: null,
          accountingBasis: "gaap",
          temporalKind: "actual",
          evidenceBlockIds: ["table-99"],
          confidence: 0.98,
        },
        {
          factType: "net-cash-provided-by-operating-activities",
          metricName: "Net cash provided by operating activities",
          value: {
            kind: "money",
            amount: "1,731",
            currency: "USD",
            scale: "millions",
          },
          period: {
            label: "Year Ended December 31, 2025",
            fiscalPeriod: "FY",
            fiscalYear: 2025,
          },
          segmentName: null,
          financialStatementAccount: null,
          counterparty: null,
          rowLabel: null,
          columnLabel: null,
          noteTopic: null,
          accountingBasis: "gaap",
          temporalKind: "actual",
          evidenceBlockIds: ["table-99"],
          confidence: 0.98,
        },
        {
          factType: "net-cash-used-in-investing-activities",
          metricName: "Net cash used in investing activities",
          value: {
            kind: "money",
            amount: "527",
            currency: "USD",
            scale: "millions",
          },
          period: {
            label: "Three Months Ended December 31, 2025",
            fiscalPeriod: "Q4",
            fiscalYear: 2025,
          },
          segmentName: null,
          financialStatementAccount: null,
          counterparty: null,
          rowLabel: null,
          columnLabel: null,
          noteTopic: null,
          accountingBasis: "gaap",
          temporalKind: "actual",
          evidenceBlockIds: ["table-99"],
          confidence: 0.98,
        },
        {
          factType: "net-cash-used-in-investing-activities",
          metricName: "Net cash used in investing activities",
          value: {
            kind: "money",
            amount: "1,274",
            currency: "USD",
            scale: "millions",
          },
          period: {
            label: "Year Ended December 31, 2025",
            fiscalPeriod: "FY",
            fiscalYear: 2025,
          },
          segmentName: null,
          financialStatementAccount: null,
          counterparty: null,
          rowLabel: null,
          columnLabel: null,
          noteTopic: null,
          accountingBasis: "gaap",
          temporalKind: "actual",
          evidenceBlockIds: ["table-99"],
          confidence: 0.98,
        },
        {
          factType: "net-cash-used-in-financing-activities",
          metricName: "Net cash used in financing activities",
          value: {
            kind: "money",
            amount: "53",
            currency: "USD",
            scale: "millions",
          },
          period: {
            label: "Three Months Ended December 31, 2025",
            fiscalPeriod: "Q4",
            fiscalYear: 2025,
          },
          segmentName: null,
          financialStatementAccount: null,
          counterparty: null,
          rowLabel: null,
          columnLabel: null,
          noteTopic: null,
          accountingBasis: "gaap",
          temporalKind: "actual",
          evidenceBlockIds: ["table-99"],
          confidence: 0.98,
        },
        {
          factType: "net-cash-used-in-financing-activities",
          metricName: "Net cash used in financing activities",
          value: {
            kind: "money",
            amount: "845",
            currency: "USD",
            scale: "millions",
          },
          period: {
            label: "Year Ended December 31, 2025",
            fiscalPeriod: "FY",
            fiscalYear: 2025,
          },
          segmentName: null,
          financialStatementAccount: null,
          counterparty: null,
          rowLabel: null,
          columnLabel: null,
          noteTopic: null,
          accountingBasis: "gaap",
          temporalKind: "actual",
          evidenceBlockIds: ["table-99"],
          confidence: 0.98,
        },
        {
          factType: "cash-and-cash-equivalents-end-of-period",
          metricName: "Cash and cash equivalents at the end of the period",
          value: {
            kind: "money",
            amount: "1,809",
            currency: "USD",
            scale: "millions",
          },
          period: {
            label: "Three Months Ended December 31, 2025",
            fiscalPeriod: "Q4",
            fiscalYear: 2025,
          },
          segmentName: null,
          financialStatementAccount: null,
          counterparty: null,
          rowLabel: null,
          columnLabel: null,
          noteTopic: null,
          accountingBasis: "gaap",
          temporalKind: "actual",
          evidenceBlockIds: ["table-99"],
          confidence: 0.98,
        },
        {
          factType: "cash-and-cash-equivalents-end-of-period",
          metricName: "Cash and cash equivalents at the end of the period",
          value: {
            kind: "money",
            amount: "1,809",
            currency: "USD",
            scale: "millions",
          },
          period: {
            label: "Year Ended December 31, 2025",
            fiscalPeriod: "FY",
            fiscalYear: 2025,
          },
          segmentName: null,
          financialStatementAccount: null,
          counterparty: null,
          rowLabel: null,
          columnLabel: null,
          noteTopic: null,
          accountingBasis: "gaap",
          temporalKind: "actual",
          evidenceBlockIds: ["table-99"],
          confidence: 0.98,
        },
      ],
      narrative: [],
    } satisfies typeof PacketExtractionResponse.Type,
  },
  {
    label: "table-marketable-securities-numeric-row-fact",
    input: {
      packetId: "packet:table-41505",
      primaryRecordId: "table-41505",
      primaryKind: "table",
      usedFallback: false,
      blocks: [
        {
          recordId: "table-41505",
          kind: "table",
          role: "primary",
          text: "Financial assets at amortized cost ANZ New Zealand (Int'l) Limited US$3,282 N/A US$3,252",
          markupHtml:
            "<table><caption>Financial assets at amortized cost</caption><tr><th>Issuer</th><th>Amortized Cost</th><th>Allowance</th><th>Fair Value</th></tr><tr><td>ANZ New Zealand (Int'l) Limited</td><td>US$3,282</td><td>N/A</td><td>US$3,252</td></tr></table>",
        },
      ],
    } satisfies ExtractorInputPacket,
    output: {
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
          segmentName: "ANZ New Zealand (Int'l) Limited",
          financialStatementAccount: "Financial assets at amortized cost",
          counterparty: "ANZ New Zealand (Int'l) Limited",
          rowLabel: "ANZ New Zealand (Int'l) Limited",
          columnLabel: "Fair Value",
          noteTopic: "Financial assets",
          accountingBasis: "gaap",
          temporalKind: "actual",
          evidenceBlockIds: ["table-41505"],
          confidence: 0.93,
        },
      ],
      narrative: [],
    } satisfies typeof PacketExtractionResponse.Type,
  },
  {
    label: "section-guidance-commentary",
    input: {
      packetId: "packet:section-6",
      primaryRecordId: "section-6",
      primaryKind: "section",
      usedFallback: false,
      blocks: [
        {
          recordId: "section-6",
          kind: "section",
          role: "primary",
          text:
            "Non-GAAP income (loss) from operations excludes estimates for, among other things, stock-based compensation expense, acquisition transaction costs, and amortization of acquisition-related intangible assets. A reconciliation of this non-GAAP financial guidance measure to a corresponding GAAP financial guidance measure is not available on a forward-looking basis because we do not provide guidance on GAAP income (loss) from operations and are not able to present the various reconciling cash and non-cash items between GAAP loss from operations and non-GAAP income (loss) from operations without unreasonable effort. In particular, stock-based compensation expense is impacted by our future hiring and retention needs, as well as the future fair market value of our common stock, all of which are difficult to predict and are subject to change.",
          markupHtml:
            "<p>Non-GAAP income (loss) from operations excludes estimates for, among other things, stock-based compensation expense, acquisition transaction costs, and amortization of acquisition-related intangible assets. A reconciliation of this non-GAAP financial guidance measure to a corresponding GAAP financial guidance measure is not available on a forward-looking basis because we do not provide guidance on GAAP income (loss) from operations and are not able to present the various reconciling cash and non-cash items between GAAP loss from operations and non-GAAP income (loss) from operations without unreasonable effort. In particular, stock-based compensation expense is impacted by our future hiring and retention needs, as well as the future fair market value of our common stock, all of which are difficult to predict and are subject to change.</p>",
        },
      ],
    } satisfies ExtractorInputPacket,
    output: {
      facts: [],
      narrative: [
        {
          kind: "guidance",
          text:
            "A reconciliation of this non-GAAP financial guidance measure to a corresponding GAAP financial guidance measure is not available on a forward-looking basis because we do not provide guidance on GAAP income (loss) from operations and are not able to present the various reconciling cash and non-cash items between GAAP loss from operations and non-GAAP income (loss) from operations without unreasonable effort. In particular, stock-based compensation expense is impacted by our future hiring and retention needs, as well as the future fair market value of our common stock, all of which are difficult to predict and are subject to change.",
          speakerName: null,
          speakerRole: null,
          topic: "guidance",
          confidence: 0.9,
          evidenceBlockIds: ["section-6"],
        },
      ],
    } satisfies typeof PacketExtractionResponse.Type,
  },
  {
    label: "section-risk-factor-prose",
    input: {
      packetId: "packet:section-7",
      primaryRecordId: "section-7",
      primaryKind: "section",
      usedFallback: false,
      blocks: [
        {
          recordId: "section-7",
          kind: "section",
          role: "primary",
          text:
            "These forward-looking statements involve risks and uncertainties. These risks and uncertainties include risks associated with: the ability of Weave to successfully integrate our acquisition of TrueLark and to achieve expected benefits from the acquisition; our ability to attract new customers, retain existing customers and increase our customers' use of our platform; our ability to manage our growth; the impact of unfavorable economic conditions and macroeconomic uncertainties on our company; and our ability to achieve profitability in any future period.",
          markupHtml:
            "<p>These forward-looking statements involve risks and uncertainties. These risks and uncertainties include risks associated with: the ability of Weave to successfully integrate our acquisition of TrueLark and to achieve expected benefits from the acquisition; our ability to attract new customers, retain existing customers and increase our customers' use of our platform; our ability to manage our growth; the impact of unfavorable economic conditions and macroeconomic uncertainties on our company; and our ability to achieve profitability in any future period.</p>",
        },
      ],
    } satisfies ExtractorInputPacket,
    output: {
      facts: [],
      narrative: [
        {
          kind: "risk",
          text:
            "These risks and uncertainties include risks associated with: the ability of Weave to successfully integrate our acquisition of TrueLark and to achieve expected benefits from the acquisition; our ability to attract new customers, retain existing customers and increase our customers' use of our platform; our ability to manage our growth; the impact of unfavorable economic conditions and macroeconomic uncertainties on our company; and our ability to achieve profitability in any future period.",
          speakerName: null,
          speakerRole: null,
          topic: "risk",
          confidence: 0.9,
          evidenceBlockIds: ["section-7"],
        },
      ],
    } satisfies typeof PacketExtractionResponse.Type,
  },
  {
    label: "context-only-packet",
    input: {
      packetId: "packet:section-88",
      primaryRecordId: "section-88",
      primaryKind: "section",
      usedFallback: false,
      blocks: [
        {
          recordId: "section-88",
          kind: "section",
          role: "primary",
          text: "See the reconciliation table below for additional detail.",
          markupHtml: "<p>See the reconciliation table below for additional detail.</p>",
        },
        {
          recordId: "table-89",
          kind: "table",
          role: "context",
          text: "Adjusted operating income\n$50M",
          markupHtml: "<table><tr><td>Adjusted operating income</td><td>$50M</td></tr></table>",
        },
      ],
    } satisfies ExtractorInputPacket,
    output: {
      facts: [],
      narrative: [],
    } satisfies typeof PacketExtractionResponse.Type,
  },
  {
    label: "section-adjacent-management-quotes",
    input: {
      packetId: "packet:section-3",
      primaryRecordId: "section-3",
      primaryKind: "section",
      usedFallback: false,
      blocks: [
        {
          recordId: "section-3",
          kind: "section",
          role: "primary",
          text:
            '"Over the past few months, we have worked diligently to streamline our organizational structure and improve our operational efficiency. Going forward, we will operate two independent divisions under separate brands and led by separate leadership teams. The U.S. and international business will operate under the Agora brand, and the China business will operate under the Shengwang brand," said Tony Zhao, founder, chairman and CEO of Agora, Inc. "We believe that this strategic reorganization will allow us to optimally focus our resources on the priorities of each business - driving growth for the Agora business and competing more effectively for the Shengwang business - while taking into consideration the unique economic and product needs of customers in each market. This new organizational structure will also enable us to become more agile as new opportunities emerge."',
          markupHtml:
            '<p>"Over the past few months, we have worked diligently to streamline our organizational structure and improve our operational efficiency. Going forward, we will operate two independent divisions under separate brands and led by separate leadership teams. The U.S. and international business will operate under the Agora brand, and the China business will operate under the Shengwang brand," said Tony Zhao, founder, chairman and CEO of Agora, Inc. "We believe that this strategic reorganization will allow us to optimally focus our resources on the priorities of each business - driving growth for the Agora business and competing more effectively for the Shengwang business - while taking into consideration the unique economic and product needs of customers in each market. This new organizational structure will also enable us to become more agile as new opportunities emerge."</p>',
        },
      ],
    } satisfies ExtractorInputPacket,
    output: {
      facts: [],
      narrative: [
        {
          kind: "management-quote",
          text:
            "Over the past few months, we have worked diligently to streamline our organizational structure and improve our operational efficiency. Going forward, we will operate two independent divisions under separate brands and led by separate leadership teams. The U.S. and international business will operate under the Agora brand, and the China business will operate under the Shengwang brand",
          speakerName: "Tony Zhao",
          speakerRole: "founder, chairman and CEO of Agora, Inc",
          topic: "strategy",
          confidence: 0.94,
          evidenceBlockIds: ["section-3"],
        },
        {
          kind: "management-quote",
          text:
            "We believe that this strategic reorganization will allow us to optimally focus our resources on the priorities of each business - driving growth for the Agora business and competing more effectively for the Shengwang business - while taking into consideration the unique economic and product needs of customers in each market. This new organizational structure will also enable us to become more agile as new opportunities emerge.",
          speakerName: "Tony Zhao",
          speakerRole: "founder, chairman and CEO of Agora, Inc",
          topic: "strategy",
          confidence: 0.94,
          evidenceBlockIds: ["section-3"],
        },
      ],
    } satisfies typeof PacketExtractionResponse.Type,
  },
] as const

const managementRolePattern =
  /\b(ceo|cfo|coo|cto|chief|president|founder|chair|chairman|chairwoman|director|vice president|vp|svp|evp|executive|general manager|managing director|officer)\b/i

const extractorSystemPrompt = [
  "You extract structured financial facts from one evidence packet.",
  'Return JSON only with exactly this shape: {"facts": [...], "narrative": [...]}',
  "Each fact must use only evidence from the provided packet.",
  "Every fact must include the packet primaryRecordId in evidenceBlockIds.",
  "Use packet block ids only. Do not output xpaths, source offsets, or invented citations.",
  "Return facts: [] when the packet does not directly support a structured fact, and return narrative: [] when the packet contains no qualifying prose outputs.",
  "Use stable canonical factType names. For guidance on income from operations, use income-from-operations-guidance. For cash and cash equivalents at the end of the period, use cash-and-cash-equivalents-end-of-period.",
  "Do not infer missing currencies, units, periods, or values that are not explicit in the packet.",
  "For value.scale, use only ones, thousands, millions, billions, or null. If the packet does not explicitly state one of those scales, return null.",
  "Populate financialStatementAccount, counterparty, rowLabel, columnLabel, and noteTopic when they are explicit in the packet; otherwise use null.",
  "When table headers make the period explicit, preserve the full header label and set fiscalPeriod when it is unambiguous, such as Q4 for Three Months Ended December 31, 2025 and FY for Year Ended December 31, 2025.",
  "Emit one fact per metric-column cell. If the same metric appears in both quarterly and annual columns with the same date, emit both facts separately.",
  "For dense tables with merged headers or adjacent numeric columns, bind each fact to one row label and one numeric cell. Do not turn a column header, subtotal header, or caption into a standalone fact when it only labels nearby numeric cells.",
  "For cash flow statement tables, extract the headline rows for net cash provided by operating activities, net cash used in investing activities, net cash used in financing activities, and cash and cash equivalents at the end of the period for every explicit period column when present.",
  "For marketable securities and investment schedule tables, prefer numeric cell facts such as fair value and ending balance over label-only facts such as Financial Statement Account when the row contains an explicit numeric value.",
  "When a row lists an issuer or counterparty and a repeated metric such as Ending Balance, use that issuer or counterparty as rowLabel and counterparty; keep the account caption or note topic in financialStatementAccount or noteTopic instead of replacing the row label.",
  "If a subtotal row such as Total equity appears inside a captioned note table, keep the row metric as the fact metric but preserve the surrounding caption or schedule topic in rowLabel or noteTopic when explicit.",
  "Support and context blocks may qualify a fact, but they cannot replace the primary evidence.",
  "Do not emit the same fact twice with different evidence permutations.",
  "Keep metric labels local when taxonomy is uncertain.",
  "Narrative items capture prose-derived outputs such as management quotes, guidance commentary, or risk statements.",
  "For narrative.kind, use only management-quote, guidance, or risk.",
  "Management-quote narrative items must be direct quoted statements copied exactly from the packet except remove surrounding quote marks.",
  "Guidance and risk narrative items must be direct contiguous prose spans copied exactly from the packet. Do not paraphrase or summarize.",
  "Only emit management-quote narrative items attributable to management or executive leadership such as CEO, CFO, president, founder, chairman, chief officers, or similar executive roles.",
  "Use guidance narrative items for substantive forward-looking commentary that is not already just a structured metric, such as qualitative outlook, assumptions, limitations, or reconciliation caveats tied to guidance.",
  "Use risk narrative items for substantive company-specific uncertainties or risk factors that could materially affect results.",
  "Do not emit generic safe-harbor boilerplate, lists of trigger words for forward-looking statements, SEC filing references, webcast logistics, or investor/media contact details as narrative items.",
  "Do not emit quotes from investor relations, media contacts, customers, analysts, or unattributed marketing copy.",
  "When one speaker is explicitly attributed and immediately continues across adjacent quoted spans in the same paragraph, attribute each quoted span to that same speaker.",
  "For narrative.topic, use only guidance, risk, results, strategy, or null.",
  "Every narrative item must include the packet primaryRecordId in evidenceBlockIds.",
  "Confidence must be a number between 0 and 1 for both facts and narrative.",
].join("\n")

const PacketExtractionResponseEnvelope = Schema.Struct({
  facts: Schema.Array(Schema.Unknown),
  narrative: Schema.Array(Schema.Unknown),
})

type PacketExtractionResponseEnvelope = typeof PacketExtractionResponseEnvelope.Type

const decodePacketExtractionResponseEnvelope = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PacketExtractionResponseEnvelope),
)

const decodeExtractedFactCandidate = Schema.decodeUnknownOption(ExtractedFactCandidateSchema)
const decodeNarrativeItemCandidate = Schema.decodeUnknownOption(NarrativeItemCandidateSchema)

const formatPromptExamples = (): string =>
  extractorPromptExamples
    .map((example) => {
      const formattedInput = JSON.stringify(example.input, null, 2)
      const formattedOutput = JSON.stringify(example.output, null, 2)

      return [`Example: ${example.label}`, "Input JSON:", formattedInput, "Output JSON:", formattedOutput].join("\n")
    })
    .join("\n\n")

const formatUnknownMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error))

const appendUsageEvents = (
  left: ReadonlyArray<LlmUsageEvent>,
  right: ReadonlyArray<LlmUsageEvent>,
): ReadonlyArray<LlmUsageEvent> => [...left, ...right]

const makeContractError = (input: {
  readonly packetId: string
  readonly rawResponse: string
  readonly usageEvents: ReadonlyArray<LlmUsageEvent>
  readonly message: string
}): EvidenceExtractorContractError =>
  new EvidenceExtractorContractError({
    packetId: input.packetId,
    message: input.message,
    rawResponse: input.rawResponse,
    usageEvents: [...input.usageEvents],
  })

const withExtractorErrorUsageEvents = (
  error: EvidenceExtractorError,
  usageEvents: ReadonlyArray<LlmUsageEvent>,
): EvidenceExtractorError => {
  switch (error._tag) {
    case "EvidenceExtractorInvocationError":
      return new EvidenceExtractorInvocationError({
        packetId: error.packetId,
        message: error.message,
        cause: error.cause,
        usageEvents: [...usageEvents],
      })
    case "EvidenceExtractorValidationError":
      return new EvidenceExtractorValidationError({
        packetId: error.packetId,
        message: error.message,
        rawResponse: error.rawResponse,
        cause: error.cause,
        usageEvents: [...usageEvents],
      })
    case "EvidenceExtractorContractError":
      return new EvidenceExtractorContractError({
        packetId: error.packetId,
        message: error.message,
        rawResponse: error.rawResponse,
        usageEvents: [...usageEvents],
      })
  }
}

const canonicalizeOptionalString = (value: string | null): string | null => {
  if (value === null) {
    return null
  }

  const trimmed = value.trim()

  return trimmed.length > 0 ? trimmed : null
}

const normalizeQuotePresentationText = (value: string): string =>
  value
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim()

const canonicalizeNarrativeOptionalString = (value: string | null): string | null => {
  if (value === null) {
    return null
  }

  const trimmed = normalizeQuotePresentationText(value).replace(/[\s,;:.]+$/g, "")

  return trimmed.length > 0 ? trimmed : null
}

const canonicalizeNarrativeText = (value: string): string | null => {
  const trimmed = normalizeQuotePresentationText(value).replace(/^["']+|["']+$/g, "").replace(/[\s,;:]+$/g, "")

  return trimmed.length > 0 ? trimmed : null
}

const stripMarkupTags = (value: string): string =>
  value
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')

const extractPrimaryTableMarkup = (packet: EvidencePacket): string | null => {
  const primaryBlock = packet.blocks.find((block) => block.recordId === packet.primaryRecordId)

  if (primaryBlock?.kind !== "table") {
    return null
  }

  return primaryBlock.html
}

const extractPrimaryTableCaption = (packet: EvidencePacket): string | null => {
  const markup = extractPrimaryTableMarkup(packet)

  if (markup === null) {
    return null
  }

  const match = markup.match(/<caption[^>]*>([\s\S]*?)<\/caption>/i)

  return canonicalizeOptionalString(match === null ? null : stripMarkupTags(match[1] ?? ""))
}

const extractPrimaryTableHeaderLabels = (packet: EvidencePacket): ReadonlyArray<string> => {
  const markup = extractPrimaryTableMarkup(packet)

  if (markup === null) {
    return []
  }

  return [...markup.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)]
    .map((match) => canonicalizeOptionalString(stripMarkupTags(match[1] ?? "")))
    .filter((label): label is string => label !== null)
}

const extractPrimaryTableDataCells = (packet: EvidencePacket): ReadonlyArray<string> => {
  const markup = extractPrimaryTableMarkup(packet)

  if (markup === null) {
    return []
  }

  return [...markup.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)]
    .map((match) => canonicalizeOptionalString(stripMarkupTags(match[1] ?? "")))
    .filter((value): value is string => value !== null)
}

const normalizeComparableTexts = (values: ReadonlyArray<string>): ReadonlyArray<string> =>
  values.map(normalizeComparableText)

const packetLooksLikeDenseNumericTable = (packet: EvidencePacket): boolean => {
  const headerLabels = extractPrimaryTableHeaderLabels(packet)
  const numericCellCount = extractPrimaryTableDataCells(packet).filter((value) => /\d/.test(value)).length

  return headerLabels.length >= 2 && numericCellCount >= 2
}

const packetLooksLikeNumericScheduleTable = (packet: EvidencePacket): boolean =>
  packet.primaryKind === "table" && extractPrimaryTableDataCells(packet).filter((value) => /\d/.test(value)).length >= 4

const marketableSecurityColumnLabelsByFactType = new Map<string, string>([
  ["marketable-securities-fair-value", "Fair Value"],
  ["marketable-securities-carrying-value", "Carrying Value"],
  ["marketable-securities-ending-balance", "Ending Balance"],
])

const deriveDenseTableContext = (input: {
  readonly packet: EvidencePacket
  readonly candidate: ExtractedFactCandidate
  readonly canonicalFactType: string
}): Pick<
  ExtractedFactCandidate,
  "financialStatementAccount" | "counterparty" | "rowLabel" | "columnLabel" | "noteTopic"
> => {
  const caption = extractPrimaryTableCaption(input.packet)
  const normalizedCaption = caption === null ? null : normalizeComparableText(caption)
  const normalizedMetricName = normalizeComparableText(input.candidate.metricName)
  const rowLabel = canonicalizeOptionalString(input.candidate.rowLabel)
  const columnLabel = canonicalizeOptionalString(input.candidate.columnLabel)
  const counterparty = canonicalizeOptionalString(input.candidate.counterparty)
  const noteTopic = canonicalizeOptionalString(input.candidate.noteTopic)
  const financialStatementAccount = canonicalizeOptionalString(input.candidate.financialStatementAccount)

  if (input.canonicalFactType === "total-equity" && rowLabel === null && caption !== null && normalizedCaption !== normalizedMetricName) {
    return {
      financialStatementAccount,
      counterparty,
      rowLabel: caption,
      columnLabel,
      noteTopic: noteTopic ?? caption,
    }
  }

  if (!input.canonicalFactType.startsWith("marketable-securities-")) {
    return {
      financialStatementAccount,
      counterparty,
      rowLabel,
      columnLabel,
      noteTopic,
    }
  }

  return {
    financialStatementAccount:
      financialStatementAccount ??
      (caption !== null && normalizedCaption?.startsWith("financial assets") === true ? caption : null),
    counterparty: counterparty ?? rowLabel,
    rowLabel: rowLabel ?? counterparty,
    columnLabel: columnLabel ?? marketableSecurityColumnLabelsByFactType.get(input.canonicalFactType) ?? null,
    noteTopic:
      noteTopic ??
      (normalizedCaption?.includes("marketable securities") === true
        ? "Marketable securities"
        : normalizedCaption?.startsWith("financial assets") === true
          ? "Financial assets"
          : null),
  }
}

const normalizeComparableText = (value: string): string => value.trim().replace(/\s+/g, " ").toLowerCase()

const normalizeFactTypeKey = (value: string): string =>
  normalizeComparableText(value)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

const canonicalizeFactType = (input: {
  readonly factType: string
  readonly metricName: string
  readonly accountingBasis: ExtractedFactCandidate["accountingBasis"]
  readonly temporalKind: ExtractedFactCandidate["temporalKind"]
}): string => {
  const normalizedMetricName = normalizeComparableText(input.metricName)
  const factTypeKey = normalizeFactTypeKey(input.factType)

  if (input.temporalKind === "guidance") {
    if (normalizedMetricName === "revenue" || normalizedMetricName === "total revenue") {
      return "revenue-guidance"
    }

    if (
      normalizedMetricName === "income from operations" ||
      normalizedMetricName === "non-gaap income from operations"
    ) {
      return "income-from-operations-guidance"
    }
  }

  if (normalizedMetricName === "cash and cash equivalents at the end of the period") {
    return "cash-and-cash-equivalents-end-of-period"
  }

  switch (factTypeKey) {
    case "operating-income-guidance":
    case "non-gaap-income-from-operations-guidance":
      return "income-from-operations-guidance"
    case "cash-and-cash-equivalents-end":
      return "cash-and-cash-equivalents-end-of-period"
    default:
      return input.factType
  }
}

const packetLooksLikeCashFlowStatement = (packet: EvidencePacket): boolean =>
  normalizeComparableText(packet.blocks.find((block) => block.recordId === packet.primaryRecordId)?.text ?? "").includes(
    "statements of cash flows",
  )

const inferFiscalPeriodFromLabel = (input: {
  readonly packet: EvidencePacket
  readonly label: string | null
}): ExtractedFactCandidate["period"] extends infer T
  ? T extends { readonly fiscalPeriod: infer P }
    ? P
    : never
  : never => {
  if (input.label === null) {
    return null
  }

  const normalizedLabel = normalizeComparableText(input.label)

  if (normalizedLabel.includes("full year")) {
    return "FY"
  }

  if (normalizedLabel.includes("first quarter") || normalizedLabel.includes("q1")) {
    return "Q1"
  }

  if (normalizedLabel.includes("second quarter") || normalizedLabel.includes("q2")) {
    return "Q2"
  }

  if (normalizedLabel.includes("third quarter") || normalizedLabel.includes("q3")) {
    return "Q3"
  }

  if (normalizedLabel.includes("fourth quarter") || normalizedLabel.includes("q4")) {
    return "Q4"
  }

  if (packetLooksLikeCashFlowStatement(input.packet)) {
    if (normalizedLabel.includes("year ended")) {
      return "FY"
    }

    if (normalizedLabel.includes("three months ended march")) {
      return "Q1"
    }

    if (normalizedLabel.includes("three months ended june")) {
      return "Q2"
    }

    if (normalizedLabel.includes("three months ended september")) {
      return "Q3"
    }

    if (normalizedLabel.includes("three months ended december")) {
      return "Q4"
    }
  }

  return null
}

const inferFiscalYearFromLabel = (label: string | null): number | null => {
  if (label === null) {
    return null
  }

  const matches = label.match(/\b(19|20)\d{2}\b/g)

  if (matches === null || matches.length === 0) {
    return null
  }

  return Number(matches[matches.length - 1])
}

const packetMentionsScale = (packet: EvidencePacket, scale: NonNullable<ExtractedFactCandidate["value"] extends infer T
  ? T extends { readonly scale: infer S }
    ? S
    : never
  : never>): boolean => {
  const packetText = normalizeComparableText(packet.blocks.map((block) => block.text).join(" "))

  switch (scale) {
    case "ones":
      return /\b(in )?ones\b/.test(packetText)
    case "thousands":
      return /\b(in )?thousands\b/.test(packetText)
    case "millions":
      return /\b(in )?millions\b|\bmillion\b/.test(packetText)
    case "billions":
      return /\b(in )?billions\b|\bbillion\b/.test(packetText)
  }
}

const stripNegativePresentation = (value: string): string => {
  const trimmed = value.trim()
  const parenthesizedMatch = trimmed.match(/^\((.*)\)$/)

  if (parenthesizedMatch !== null) {
    return parenthesizedMatch[1]!.trim()
  }

  return trimmed.replace(/^-/, "").trim()
}

const normalizeValueForCanonicalFactType = (input: {
  readonly factType: string
  readonly value: ExtractedFactCandidate["value"]
}): ExtractedFactCandidate["value"] => {
  if (input.value.kind !== "money") {
    return input.value
  }

  switch (input.factType) {
    case "net-cash-used-in-investing-activities":
    case "net-cash-used-in-financing-activities":
      return {
        ...input.value,
        amount: stripNegativePresentation(input.value.amount),
      }
    default:
      return input.value
  }
}

const maybeExpandDateOnlyPeriodLabel = (input: {
  readonly label: string | null
  readonly fiscalPeriod: ExtractedFactCandidate["period"] extends infer T
    ? T extends { readonly fiscalPeriod: infer P }
      ? P
      : never
    : never
}): string | null => {
  if (input.label === null || !/^[A-Za-z]+ \d{1,2}, \d{4}$/.test(input.label)) {
    return input.label
  }

  switch (input.fiscalPeriod) {
    case "FY":
      return `Year Ended ${input.label}`
    case "Q1":
    case "Q2":
    case "Q3":
    case "Q4":
      return `Three Months Ended ${input.label}`
    default:
      return input.label
  }
}

const retainExplicitFiscalPeriod = (input: {
  readonly packet: EvidencePacket
  readonly label: string | null
  readonly fiscalPeriod: ExtractedFactCandidate["period"] extends infer T
    ? T extends { readonly fiscalPeriod: infer P }
      ? P
      : never
    : never
}): ExtractedFactCandidate["period"] extends infer T
  ? T extends { readonly fiscalPeriod: infer P }
    ? P
    : never
  : never => {
  if (input.fiscalPeriod === null || input.label === null) {
    return input.fiscalPeriod
  }

  const normalizedLabel = normalizeComparableText(input.label)

  if (
    normalizedLabel.includes("full year") ||
    normalizedLabel.includes("first quarter") ||
    normalizedLabel.includes("second quarter") ||
    normalizedLabel.includes("third quarter") ||
    normalizedLabel.includes("fourth quarter") ||
    normalizedLabel.includes("q1") ||
    normalizedLabel.includes("q2") ||
    normalizedLabel.includes("q3") ||
    normalizedLabel.includes("q4")
  ) {
    return input.fiscalPeriod
  }

  if (
    packetLooksLikeCashFlowStatement(input.packet) &&
    (
      normalizedLabel.includes("year ended") ||
      normalizedLabel.includes("three months ended") ||
      /^[a-z]+ \d{1,2}, \d{4}$/.test(normalizedLabel)
    )
  ) {
    return input.fiscalPeriod
  }

  return null
}

const normalizePeriod = (input: {
  readonly packet: EvidencePacket
  readonly period: ExtractedFactCandidate["period"]
}): ExtractedFactCandidate["period"] => {
  const period = input.period

  if (period === null) {
    return null
  }

  const label = canonicalizeOptionalString(period.label)
  const inferredFiscalPeriod = period.fiscalPeriod ?? inferFiscalPeriodFromLabel({
    packet: input.packet,
    label,
  })
  const fiscalPeriod = retainExplicitFiscalPeriod({
    packet: input.packet,
    label,
    fiscalPeriod: inferredFiscalPeriod,
  })
  const fiscalYear = period.fiscalYear ?? inferFiscalYearFromLabel(label)

  return {
    label: maybeExpandDateOnlyPeriodLabel({
      label,
      fiscalPeriod,
    }),
    fiscalPeriod,
    fiscalYear,
  }
}

const normalizeRequiredString = (input: {
  readonly packetId: string
  readonly rawResponse: string
  readonly usageEvents: ReadonlyArray<LlmUsageEvent>
  readonly fieldName: string
  readonly value: string
}): Effect.Effect<string, EvidenceExtractorContractError> => {
  const trimmed = input.value.trim()

  if (trimmed.length > 0) {
    return Effect.succeed(trimmed)
  }

  return Effect.fail(
    makeContractError({
      packetId: input.packetId,
      rawResponse: input.rawResponse,
      usageEvents: input.usageEvents,
      message: `Extractor response must provide a non-empty ${input.fieldName}`,
    }),
  )
}

const normalizeFactValue = (input: {
  readonly packet: EvidencePacket
  readonly rawResponse: string
  readonly usageEvents: ReadonlyArray<LlmUsageEvent>
  readonly candidate: ExtractedFactCandidate
}): Effect.Effect<ExtractedFactCandidate["value"], EvidenceExtractorContractError> => {
  switch (input.candidate.value.kind) {
    case "money": {
      const moneyValue = input.candidate.value

      return normalizeRequiredString({
        packetId: input.packet.packetId,
        rawResponse: input.rawResponse,
        usageEvents: input.usageEvents,
        fieldName: "money amount",
        value: moneyValue.amount,
      }).pipe(
        Effect.map((amount) => ({
          kind: "money" as const,
          amount,
          currency: canonicalizeOptionalString(moneyValue.currency),
          scale: moneyValue.scale !== null && packetMentionsScale(input.packet, moneyValue.scale) ? moneyValue.scale : null,
        })),
      )
    }
    case "number": {
      const numberValue = input.candidate.value

      return normalizeRequiredString({
        packetId: input.packet.packetId,
        rawResponse: input.rawResponse,
        usageEvents: input.usageEvents,
        fieldName: "number value",
        value: numberValue.value,
      }).pipe(
        Effect.map((value) => ({
          kind: "number" as const,
          value,
          unit: canonicalizeOptionalString(numberValue.unit),
          scale:
            numberValue.scale !== null && packetMentionsScale(input.packet, numberValue.scale)
              ? numberValue.scale
              : null,
        })),
      )
    }
    case "percent":
      return normalizeRequiredString({
        packetId: input.packet.packetId,
        rawResponse: input.rawResponse,
        usageEvents: input.usageEvents,
        fieldName: "percent value",
        value: input.candidate.value.value,
      }).pipe(Effect.map((value) => ({ kind: "percent" as const, value })))
    case "text":
      return normalizeRequiredString({
        packetId: input.packet.packetId,
        rawResponse: input.rawResponse,
        usageEvents: input.usageEvents,
        fieldName: "text value",
        value: input.candidate.value.value,
      }).pipe(Effect.map((value) => ({ kind: "text" as const, value })))
  }
}

const normalizeEvidenceBlockIds = (input: {
  readonly packet: EvidencePacket
  readonly rawResponse: string
  readonly usageEvents: ReadonlyArray<LlmUsageEvent>
  readonly candidate: ExtractedFactCandidate
}): Effect.Effect<ReadonlyArray<string>, EvidenceExtractorContractError> => {
  const packetBlockIds = new Set(input.packet.blockIds)
  const seen = new Set<string>()
  const normalizedBlockIds: Array<string> = []

  for (const blockId of input.candidate.evidenceBlockIds) {
    const normalizedBlockId = blockId.trim()

    if (normalizedBlockId.length === 0) {
      return Effect.fail(
        makeContractError({
          packetId: input.packet.packetId,
          rawResponse: input.rawResponse,
          usageEvents: input.usageEvents,
          message: "Extractor response included an empty evidenceBlockIds entry",
        }),
      )
    }

    if (seen.has(normalizedBlockId)) {
      return Effect.fail(
        makeContractError({
          packetId: input.packet.packetId,
          rawResponse: input.rawResponse,
          usageEvents: input.usageEvents,
          message: `Extractor response duplicated evidence block id ${normalizedBlockId}`,
        }),
      )
    }

    if (!packetBlockIds.has(normalizedBlockId)) {
      return Effect.fail(
        makeContractError({
          packetId: input.packet.packetId,
          rawResponse: input.rawResponse,
          usageEvents: input.usageEvents,
          message: `Extractor response referenced unknown packet block id ${normalizedBlockId}`,
        }),
      )
    }

    seen.add(normalizedBlockId)
    normalizedBlockIds.push(normalizedBlockId)
  }

  if (normalizedBlockIds.length === 0) {
    return Effect.fail(
      makeContractError({
        packetId: input.packet.packetId,
        rawResponse: input.rawResponse,
        usageEvents: input.usageEvents,
        message: "Extractor response must include at least one evidence block id per fact",
      }),
    )
  }

  if (!seen.has(input.packet.primaryRecordId)) {
    return Effect.fail(
      makeContractError({
        packetId: input.packet.packetId,
        rawResponse: input.rawResponse,
        usageEvents: input.usageEvents,
        message: `Extractor response must include the packet primary record ${input.packet.primaryRecordId} in evidenceBlockIds`,
      }),
    )
  }

  return Effect.succeed(normalizedBlockIds)
}

const normalizeCandidate = (input: {
  readonly packet: EvidencePacket
  readonly rawResponse: string
  readonly usageEvents: ReadonlyArray<LlmUsageEvent>
  readonly candidate: ExtractedFactCandidate
}): Effect.Effect<ExtractedFactCandidate, EvidenceExtractorContractError> =>
  Effect.gen(function* () {
    const factType = yield* normalizeRequiredString({
      packetId: input.packet.packetId,
      rawResponse: input.rawResponse,
      usageEvents: input.usageEvents,
      fieldName: "factType",
      value: input.candidate.factType,
    })
    const metricName = yield* normalizeRequiredString({
      packetId: input.packet.packetId,
      rawResponse: input.rawResponse,
      usageEvents: input.usageEvents,
      fieldName: "metricName",
      value: input.candidate.metricName,
    })

    if (!Number.isFinite(input.candidate.confidence) || input.candidate.confidence < 0 || input.candidate.confidence > 1) {
      return yield* makeContractError({
        packetId: input.packet.packetId,
        rawResponse: input.rawResponse,
        usageEvents: input.usageEvents,
        message: "Extractor response confidence must be a finite number between 0 and 1",
      })
    }

    const value = yield* normalizeFactValue(input)
    const evidenceBlockIds = yield* normalizeEvidenceBlockIds(input)
    const period = normalizePeriod({
      packet: input.packet,
      period: input.candidate.period,
    })

    if (period !== null && period.fiscalYear !== null && !Number.isInteger(period.fiscalYear)) {
      return yield* makeContractError({
        packetId: input.packet.packetId,
        rawResponse: input.rawResponse,
        usageEvents: input.usageEvents,
        message: "Extractor response fiscalYear must be an integer when provided",
      })
    }

    const canonicalFactType = canonicalizeFactType({
      factType,
      metricName,
      accountingBasis: input.candidate.accountingBasis,
      temporalKind: input.candidate.temporalKind,
    })
    const denseTableContext = deriveDenseTableContext({
      packet: input.packet,
      candidate: input.candidate,
      canonicalFactType,
    })

    return {
      ...input.candidate,
      factType: canonicalFactType,
      metricName,
      value: normalizeValueForCanonicalFactType({
        factType: canonicalFactType,
        value,
      }),
      period,
      segmentName: canonicalizeOptionalString(input.candidate.segmentName),
      financialStatementAccount: denseTableContext.financialStatementAccount,
      counterparty: denseTableContext.counterparty,
      rowLabel: denseTableContext.rowLabel,
      columnLabel: denseTableContext.columnLabel,
      noteTopic: denseTableContext.noteTopic,
      evidenceBlockIds,
      confidence: input.candidate.confidence,
    }
  })

const buildSourceReferenceKey = (source: SourceReference): string => {
  switch (source.type) {
    case "offset-range":
      return `${source.type}:${source.startOffset}:${source.endOffset}`
    case "xpath":
      return `${source.type}:${source.value}`
  }
}

const deriveSources = (packet: EvidencePacket, evidenceBlockIds: ReadonlyArray<string>): ReadonlyArray<SourceReference> => {
  const packetBlockById = new Map(packet.blocks.map((block) => [block.recordId, block] as const))
  const sources: Array<SourceReference> = []
  const seen = new Set<string>()

  for (const blockId of evidenceBlockIds) {
    const block = packetBlockById.get(blockId)

    if (block === undefined) {
      throw new Error(`Packet ${packet.packetId} is missing block ${blockId} during source derivation`)
    }

    const blockSources: Array<SourceReference> = [
      {
        type: "offset-range",
        startOffset: block.lineage.startIndex,
        endOffset: block.lineage.endIndex,
      },
      ...block.lineage.xpaths.map(
        (xpath) =>
          ({
            type: "xpath",
            value: xpath,
          }) satisfies SourceReference,
      ),
    ]

    for (const source of blockSources) {
      const key = buildSourceReferenceKey(source)

      if (seen.has(key)) {
        continue
      }

      seen.add(key)
      sources.push(source)
    }
  }

  return sources
}

const buildFactSignature = (fact: {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly candidate: ExtractedFactCandidate
}): string =>
  JSON.stringify({
    packetId: fact.packetId,
    primaryRecordId: fact.primaryRecordId,
    factType: fact.candidate.factType,
    metricName: fact.candidate.metricName,
    value: fact.candidate.value,
    period: fact.candidate.period,
    segmentName: fact.candidate.segmentName,
    financialStatementAccount: fact.candidate.financialStatementAccount,
    counterparty: fact.candidate.counterparty,
    rowLabel: fact.candidate.rowLabel,
    columnLabel: fact.candidate.columnLabel,
    noteTopic: fact.candidate.noteTopic,
    accountingBasis: fact.candidate.accountingBasis,
    temporalKind: fact.candidate.temporalKind,
    evidenceBlockIds: [...fact.candidate.evidenceBlockIds],
  })

export const deriveFactId = (input: {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly candidate: ExtractedFactCandidate
}): string => `fact:${createHash("sha256").update(buildFactSignature(input)).digest("hex")}`

const buildNarrativeSignature = (input: {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly kind: NarrativeItem["kind"]
  readonly text: string
  readonly speakerName: string | null
  readonly speakerRole: string | null
}): string =>
  JSON.stringify({
    packetId: input.packetId,
    primaryRecordId: input.primaryRecordId,
    kind: input.kind,
    text: normalizeComparableText(input.text),
    speakerName: input.speakerName === null ? null : normalizeComparableText(input.speakerName),
    speakerRole: input.speakerRole === null ? null : normalizeComparableText(input.speakerRole),
  })

export const deriveNarrativeItemId = (input: {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly kind: NarrativeItem["kind"]
  readonly text: string
  readonly speakerName: string | null
  readonly speakerRole: string | null
}): string => `narrative:${createHash("sha256").update(buildNarrativeSignature(input)).digest("hex")}`

const buildNarrativeGroupingKey = (item: Pick<NarrativeItem, "kind" | "text" | "speakerName" | "speakerRole">): string =>
  JSON.stringify({
    kind: item.kind,
    text: normalizeComparableText(item.text),
    speakerName: item.speakerName === null ? null : normalizeComparableText(item.speakerName),
    speakerRole: item.speakerRole === null ? null : normalizeComparableText(item.speakerRole),
  })

const getEarliestEvidenceBlockIndex = (packet: EvidencePacket, evidenceBlockIds: ReadonlyArray<string>): number => {
  const indexByBlockId = new Map(packet.blocks.map((block, index) => [block.recordId, index] as const))
  let earliestIndex = Number.POSITIVE_INFINITY

  for (const blockId of evidenceBlockIds) {
    const blockIndex = indexByBlockId.get(blockId)

    if (blockIndex === undefined) {
      throw new Error(`Packet ${packet.packetId} is missing block ${blockId} during fact ordering`)
    }

    earliestIndex = Math.min(earliestIndex, blockIndex)
  }

  return earliestIndex
}

const dedupeAndSortFacts = (packet: EvidencePacket, facts: ReadonlyArray<ExtractedFact>): ReadonlyArray<ExtractedFact> => {
  const dedupedByFactId = new Map<string, ExtractedFact>()

  for (const fact of facts) {
    if (!dedupedByFactId.has(fact.factId)) {
      dedupedByFactId.set(fact.factId, fact)
    }
  }

  return [...dedupedByFactId.values()].sort((left, right) => {
    const leftIndex = getEarliestEvidenceBlockIndex(packet, left.evidenceBlockIds)
    const rightIndex = getEarliestEvidenceBlockIndex(packet, right.evidenceBlockIds)

    if (leftIndex !== rightIndex) {
      return leftIndex - rightIndex
    }

    return left.factId.localeCompare(right.factId)
  })
}

const headlineCashFlowMetricNames = new Set([
  normalizeComparableText("Net cash provided by operating activities"),
  normalizeComparableText("Net cash used in investing activities"),
  normalizeComparableText("Net cash used in financing activities"),
  normalizeComparableText("Cash and cash equivalents at the end of the period"),
])

const moeaHeaderMetricName = normalizeComparableText("Investment Amounts Authorized by Investment Commission, MOEA")

const isCashFlowStatementPacket = (packet: EvidencePacket): boolean => packetLooksLikeCashFlowStatement(packet)

const isMoeaHeaderAmbiguityFact = (packet: EvidencePacket, fact: ExtractedFact): boolean => {
  const packetText = normalizeComparableText(packet.blocks.map((block) => block.text).join(" "))

  if (
    !packetText.includes(moeaHeaderMetricName) ||
    !packetText.includes(normalizeComparableText("Upper Limit on Investment"))
  ) {
    return false
  }

  return normalizeComparableText(fact.metricName) === moeaHeaderMetricName
}

const isHeaderConfusionFact = (packet: EvidencePacket, fact: ExtractedFact): boolean => {
  if (packet.primaryKind !== "table" || !packetLooksLikeDenseNumericTable(packet)) {
    return false
  }

  if (
    fact.rowLabel !== null ||
    fact.counterparty !== null ||
    fact.columnLabel !== null ||
    fact.noteTopic !== null
  ) {
    return false
  }

  const headerLabels = new Set(normalizeComparableTexts(extractPrimaryTableHeaderLabels(packet)))

  return headerLabels.has(normalizeComparableText(fact.metricName))
}

const isInventedDenseTableTotalFact = (packet: EvidencePacket, fact: ExtractedFact): boolean => {
  if (!packetLooksLikeNumericScheduleTable(packet)) {
    return false
  }

  const normalizedMetricName = normalizeComparableText(fact.metricName)
  const normalizedRowLabel = fact.rowLabel === null ? null : normalizeComparableText(fact.rowLabel)

  if (normalizedMetricName !== "total" && normalizedRowLabel !== "total") {
    return false
  }

  const packetText = normalizeComparableText(packet.blocks.map((block) => block.text).join(" "))
  const packetMarkup = normalizeComparableText(packet.blocks.map((block) => block.html).join(" "))

  return !/\btotal\b/.test(packetText) && !/\btotal\b/.test(packetMarkup)
}

const filterBoundedPacketFacts = (
  packet: EvidencePacket,
  facts: ReadonlyArray<ExtractedFact>,
): ReadonlyArray<ExtractedFact> => {
  if (!isCashFlowStatementPacket(packet)) {
    return facts.filter(
      (fact) =>
        !isMoeaHeaderAmbiguityFact(packet, fact) &&
        !isHeaderConfusionFact(packet, fact) &&
        !isInventedDenseTableTotalFact(packet, fact),
    )
  }

  return facts.filter(
    (fact) =>
      headlineCashFlowMetricNames.has(normalizeComparableText(fact.metricName)) &&
      !isMoeaHeaderAmbiguityFact(packet, fact) &&
      !isHeaderConfusionFact(packet, fact) &&
      !isInventedDenseTableTotalFact(packet, fact),
  )
}

export const materializePacketFacts = Effect.fn("materializePacketFacts")(function* (input: {
    readonly packet: EvidencePacket
    readonly response: typeof PacketExtractionResponse.Type
    readonly rawResponse: string
    readonly usageEvents?: ReadonlyArray<LlmUsageEvent>
  }) {
    const usageEvents = input.usageEvents ?? []
    const facts: Array<ExtractedFact> = []

    for (const candidate of input.response.facts) {
      const normalizedCandidate = yield* normalizeCandidate({
        packet: input.packet,
        candidate,
        rawResponse: input.rawResponse,
        usageEvents,
      })

      facts.push({
        factId: deriveFactId({
          packetId: input.packet.packetId,
          primaryRecordId: input.packet.primaryRecordId,
          candidate: normalizedCandidate,
        }),
        packetId: input.packet.packetId,
        primaryRecordId: input.packet.primaryRecordId,
        factType: normalizedCandidate.factType,
        metricName: normalizedCandidate.metricName,
        value: normalizedCandidate.value,
        period: normalizedCandidate.period,
        segmentName: normalizedCandidate.segmentName,
        financialStatementAccount: normalizedCandidate.financialStatementAccount,
        counterparty: normalizedCandidate.counterparty,
        rowLabel: normalizedCandidate.rowLabel,
        columnLabel: normalizedCandidate.columnLabel,
        noteTopic: normalizedCandidate.noteTopic,
        accountingBasis: normalizedCandidate.accountingBasis,
        temporalKind: normalizedCandidate.temporalKind,
        evidenceBlockIds: [...normalizedCandidate.evidenceBlockIds],
        sources: deriveSources(input.packet, normalizedCandidate.evidenceBlockIds),
        confidence: normalizedCandidate.confidence,
      })
    }

    return dedupeAndSortFacts(input.packet, filterBoundedPacketFacts(input.packet, facts))
  })

const materializePacketFactsLenient = Effect.fn("materializePacketFactsLenient")(function* (input: {
    readonly packet: EvidencePacket
    readonly response: PacketExtractionResponseEnvelope
    readonly rawResponse: string
    readonly usageEvents?: ReadonlyArray<LlmUsageEvent>
  }) {
    const usageEvents = input.usageEvents ?? []
    const facts: Array<ExtractedFact> = []

    for (const candidate of input.response.facts) {
      const decodedCandidate = decodeExtractedFactCandidate(candidate)

      if (decodedCandidate._tag === "None") {
        continue
      }

      const normalizedCandidate = yield* normalizeCandidate({
        packet: input.packet,
        candidate: decodedCandidate.value,
        rawResponse: input.rawResponse,
        usageEvents,
      }).pipe(Effect.catchTag("EvidenceExtractorContractError", () => Effect.succeed(null)))

      if (normalizedCandidate === null) {
        continue
      }

      facts.push({
        factId: deriveFactId({
          packetId: input.packet.packetId,
          primaryRecordId: input.packet.primaryRecordId,
          candidate: normalizedCandidate,
        }),
        packetId: input.packet.packetId,
        primaryRecordId: input.packet.primaryRecordId,
        factType: normalizedCandidate.factType,
        metricName: normalizedCandidate.metricName,
        value: normalizedCandidate.value,
        period: normalizedCandidate.period,
        segmentName: normalizedCandidate.segmentName,
        financialStatementAccount: normalizedCandidate.financialStatementAccount,
        counterparty: normalizedCandidate.counterparty,
        rowLabel: normalizedCandidate.rowLabel,
        columnLabel: normalizedCandidate.columnLabel,
        noteTopic: normalizedCandidate.noteTopic,
        accountingBasis: normalizedCandidate.accountingBasis,
        temporalKind: normalizedCandidate.temporalKind,
        evidenceBlockIds: [...normalizedCandidate.evidenceBlockIds],
        sources: deriveSources(input.packet, normalizedCandidate.evidenceBlockIds),
        confidence: normalizedCandidate.confidence,
      })
    }

    return dedupeAndSortFacts(input.packet, filterBoundedPacketFacts(input.packet, facts))
  })

const isManagementRole = (speakerRole: string | null): boolean =>
  speakerRole !== null && managementRolePattern.test(speakerRole) && !/investor relations/i.test(speakerRole)

const normalizeNarrativeComparisonText = (value: string): string =>
  normalizeComparableText(value)
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")

const narrativeContactOrLogisticsPattern =
  /\b(conference call|webcast|webcast replay|replay of the conference call|investor relations page|investor relations|media contact|press contact|for more information|available at|www\.sec\.gov|mailto:|@[^\s]+\.[a-z]{2,}|phone|fax)\b/i

const genericSafeHarborPattern =
  /\b(this (press release|release|news release).{0,120}forward-looking statements|words such as|speak only as of the date|except as required by law|does not undertake any obligation to update|do not place undue reliance|which are available on the sec's website|risk factors? therein)\b/i

const substantiveGuidancePattern =
  /\b(guidance measure|not available on a forward-looking basis|without unreasonable effort|future hiring and retention needs|difficult to predict|future gaap financial results|current estimates of|full year \d{4} revenue|non-gaap income|outlook)\b/i

const substantiveRiskPattern =
  /\b(risks and uncertainties include|factors that could cause|could differ materially|including risks associated with|ability to|macroeconomic uncertainties|competition|profitability|cybersecurity|tariffs|trade wars|supply chain|acquisition)\b/i

const isBoilerplateNarrativeItem = (input: {
  readonly kind: NarrativeItem["kind"]
  readonly text: string
}): boolean => {
  const normalizedText = normalizeNarrativeComparisonText(input.text)
  const hasSubstantiveGuidance = substantiveGuidancePattern.test(normalizedText)
  const hasSubstantiveRisk = substantiveRiskPattern.test(normalizedText)

  if (
    narrativeContactOrLogisticsPattern.test(normalizedText) &&
    !((input.kind === "guidance" && hasSubstantiveGuidance) || (input.kind === "risk" && hasSubstantiveRisk))
  ) {
    return true
  }

  if (input.kind === "guidance") {
    return /\bforward-looking statements\b/i.test(normalizedText) && !hasSubstantiveGuidance
  }

  if (input.kind === "risk") {
    return genericSafeHarborPattern.test(normalizedText) && !hasSubstantiveRisk
  }

  return false
}

const getEarliestNarrativeOffset = (item: NarrativeItem): number => {
  let earliest = Number.POSITIVE_INFINITY

  for (const source of item.sources) {
    if (source.type === "offset-range") {
      earliest = Math.min(earliest, source.startOffset)
    }
  }

  return earliest
}

const compareNarrativeItems = (left: NarrativeItem, right: NarrativeItem): number => {
  const leftOffset = getEarliestNarrativeOffset(left)
  const rightOffset = getEarliestNarrativeOffset(right)

  if (leftOffset !== rightOffset) {
    return leftOffset - rightOffset
  }

  return left.narrativeId.localeCompare(right.narrativeId)
}

export const materializeNarrativeItems = (input: {
  readonly packet: EvidencePacket
  readonly response: {
    readonly facts?: ReadonlyArray<unknown>
    readonly narrative: ReadonlyArray<unknown>
  }
}): ReadonlyArray<NarrativeItem> => {
  const validBlockIds = new Set(input.packet.blocks.map((block) => block.recordId))
  const deduped = new Map<string, NarrativeItem>()

  for (const candidate of input.response.narrative) {
    const decodedCandidate = decodeNarrativeItemCandidate(candidate)

    if (decodedCandidate._tag === "None") {
      continue
    }

    const candidateValue = decodedCandidate.value
    const text = canonicalizeNarrativeText(candidateValue.text)
    const speakerName =
      candidateValue.kind === "management-quote" ? canonicalizeNarrativeOptionalString(candidateValue.speakerName) : null
    const speakerRole =
      candidateValue.kind === "management-quote" ? canonicalizeNarrativeOptionalString(candidateValue.speakerRole) : null

    if (text === null) {
      continue
    }

    if (candidateValue.kind !== "management-quote" && isBoilerplateNarrativeItem({ kind: candidateValue.kind, text })) {
      continue
    }

    if (candidateValue.kind === "management-quote" && (speakerRole === null || !isManagementRole(speakerRole))) {
      continue
    }

    const evidenceBlockIds = new Set<string>([input.packet.primaryRecordId])

    for (const blockId of candidateValue.evidenceBlockIds) {
      if (validBlockIds.has(blockId)) {
        evidenceBlockIds.add(blockId)
      }
    }

    const materializedEvidenceBlockIds = [...evidenceBlockIds].sort((left, right) => left.localeCompare(right))
    const item = {
      narrativeId: deriveNarrativeItemId({
        packetId: input.packet.packetId,
        primaryRecordId: input.packet.primaryRecordId,
        kind: candidateValue.kind,
        text,
        speakerName,
        speakerRole,
      }),
      packetId: input.packet.packetId,
      primaryRecordId: input.packet.primaryRecordId,
      kind: candidateValue.kind,
      speakerName,
      speakerRole,
      text,
      topic: candidateValue.topic ?? null,
      confidence: Math.max(0, Math.min(1, candidateValue.confidence)),
      evidenceBlockIds: materializedEvidenceBlockIds,
      sources: deriveSources(input.packet, materializedEvidenceBlockIds),
    } satisfies NarrativeItem

    const groupingKey = buildNarrativeGroupingKey(item)

    if (!deduped.has(groupingKey)) {
      deduped.set(groupingKey, item)
    }
  }

  return [...deduped.values()].sort(compareNarrativeItems)
}

const extractPacketResponseText = (input: {
  readonly packetId: string
  readonly response: OpenAiClient.CreateResponse200
  readonly usageEvents: ReadonlyArray<LlmUsageEvent>
}): Effect.Effect<string, EvidenceExtractorInvocationError> => {
  const content = input.response.choices[0]?.message?.content?.trim()

  if (content !== undefined && content !== null && content.length > 0) {
    return Effect.succeed(content)
  }

  return Effect.fail(
    new EvidenceExtractorInvocationError({
      packetId: input.packetId,
      message: "Extractor response did not include assistant message content",
      cause: new Error("Missing assistant message content"),
      usageEvents: [...input.usageEvents],
    }),
  )
}

export const buildExtractorInputPacket = (packet: EvidencePacket): ExtractorInputPacket => ({
  packetId: packet.packetId,
  primaryRecordId: packet.primaryRecordId,
  primaryKind: packet.primaryKind,
  usedFallback: packet.usedFallback,
  blocks: packet.blocks.map((block) => ({
    recordId: block.recordId,
    kind: block.kind,
    role: block.role,
    text: block.text,
    markupHtml: block.html,
  })),
})

export const buildPacketExtractionPrompt = (packet: EvidencePacket): PacketExtractionPrompt => {
  const input = buildExtractorInputPacket(packet)

  return {
    input,
    systemPrompt: extractorSystemPrompt,
    userPrompt: [
      "Extract structured financial facts from the following evidence packet.",
      formatPromptExamples(),
      "Input JSON:",
      JSON.stringify(input, null, 2),
    ].join("\n\n"),
  }
}

const makeFallbackPacketExtractionRecord = (input: {
  readonly packet: EvidencePacket
  readonly usageEvents: ReadonlyArray<LlmUsageEvent>
  readonly errorMessage: string
}): PacketExtractionRecord => ({
  packetId: input.packet.packetId,
  facts: [],
  narrative: [],
  usage: sumLlmUsageEvents(input.usageEvents),
  usedFallback: true,
  errorMessage: input.errorMessage,
})

const makeEvidenceExtractorService = (input: {
  readonly model: string
  readonly pricing: LlmTokenPricing
}) =>
  Effect.gen(function* () {
    const client = yield* OpenAiClient.OpenAiClient
    const requestLimiter = yield* PipelineLlmRequestLimiter

    const extractOnce = (packet: EvidencePacket): Effect.Effect<PacketExtractionWithUsage, EvidenceExtractorError> => {
      const prompt = buildPacketExtractionPrompt(packet)
      const request: OpenAiClient.CreateResponseRequestJson = {
        model: input.model,
        temperature: 0,
        response_format: {
          type: "json_object",
        },
        messages: [
          {
            role: "system",
            content: prompt.systemPrompt,
          },
          {
            role: "user",
            content: prompt.userPrompt,
          },
        ],
      }

      return requestLimiter.withPermit(client.createResponse(request)).pipe(
        Effect.map(([response]) => ({
          response,
          usageEvents: [
            buildLlmUsageEventFromOpenAiUsage({
              operation: "evidence-extractor",
              model: response.model,
              usage: response.usage,
              pricing: input.pricing,
            }),
          ],
        })),
        Effect.mapError(
          (cause) =>
            new EvidenceExtractorInvocationError({
              packetId: packet.packetId,
              message: `Extractor request failed: ${formatUnknownMessage(cause)}`,
              cause,
              usageEvents: [],
            }),
        ),
        Effect.flatMap((responseEnvelope) =>
          extractPacketResponseText({
            packetId: packet.packetId,
            response: responseEnvelope.response,
            usageEvents: responseEnvelope.usageEvents,
          }).pipe(
            Effect.map((rawResponse) => ({
              rawResponse,
              usageEvents: responseEnvelope.usageEvents,
            })),
          ),
        ),
        Effect.flatMap(({ rawResponse, usageEvents }) =>
          decodePacketExtractionResponseEnvelope(rawResponse).pipe(
            Effect.mapError(
              (cause) =>
                new EvidenceExtractorValidationError({
                  packetId: packet.packetId,
                  message: `Extractor response did not match the expected JSON schema: ${formatUnknownMessage(cause)}`,
                  rawResponse,
                  cause,
                  usageEvents: [...usageEvents],
                }),
            ),
            Effect.flatMap((response) =>
              materializePacketFactsLenient({
                packet: packet,
                response,
                rawResponse,
                usageEvents,
              }).pipe(
                Effect.map((facts) => ({
                  facts,
                  narrative: materializeNarrativeItems({
                    packet,
                    response,
                  }),
                  usageEvents,
                })),
              ),
            ),
          ),
        ),
      )
    }

    const extractPacketWithUsage = Effect.fn("EvidenceExtractor.extractPacketWithUsage")(
      (packet: EvidencePacket): Effect.Effect<PacketExtractionWithUsage, EvidenceExtractorError> => {
        const runAttempt = (
          attempt: number,
          accumulatedUsageEvents: ReadonlyArray<LlmUsageEvent>,
        ): Effect.Effect<PacketExtractionWithUsage, EvidenceExtractorError> =>
          extractOnce(packet).pipe(
            Effect.map((extraction) => ({
              facts: extraction.facts,
              narrative: extraction.narrative,
              usageEvents: appendUsageEvents(accumulatedUsageEvents, extraction.usageEvents),
            })),
            Effect.catch((error) => {
              const nextUsageEvents = appendUsageEvents(accumulatedUsageEvents, error.usageEvents)

              if (attempt < EXTRACTOR_RETRY_COUNT) {
                return runAttempt(attempt + 1, nextUsageEvents)
              }

              return Effect.fail(withExtractorErrorUsageEvents(error, nextUsageEvents))
            }),
          )

        return runAttempt(0, [])
      },
    )

    const extractPacket = Effect.fn("EvidenceExtractor.extractPacket")((packet: EvidencePacket) =>
      extractPacketWithUsage(packet).pipe(
        Effect.map(
          (extraction) =>
            ({
              packetId: packet.packetId,
              facts: extraction.facts,
              narrative: extraction.narrative,
              usage: sumLlmUsageEvents(extraction.usageEvents),
              usedFallback: false,
              errorMessage: null,
            }) satisfies PacketExtractionRecord,
        ),
        Effect.catchTags({
          EvidenceExtractorInvocationError: (error) =>
            Effect.succeed(
              makeFallbackPacketExtractionRecord({
                packet,
                usageEvents: error.usageEvents,
                errorMessage: formatUnknownMessage(error),
              }),
            ),
          EvidenceExtractorValidationError: (error) =>
            Effect.succeed(
              makeFallbackPacketExtractionRecord({
                packet,
                usageEvents: error.usageEvents,
                errorMessage: formatUnknownMessage(error),
              }),
            ),
          EvidenceExtractorContractError: (error) =>
            Effect.succeed(
              makeFallbackPacketExtractionRecord({
                packet,
                usageEvents: error.usageEvents,
                errorMessage: formatUnknownMessage(error),
              }),
            ),
        }),
      ),
    )

    const extractPackets = Effect.fn("EvidenceExtractor.extractPackets")(
      function* (packets: ReadonlyArray<EvidencePacket>) {
        return yield* Effect.forEach(packets, (packet) => extractPacket(packet), {
          concurrency: packets.length || 1,
        })
      },
    )

    return { extractPacket, extractPackets }
  })

const extractorClientLayer = OpenAiClient.layerConfig({
  apiKey: Config.redacted("PIPELINE_KEY"),
  apiUrl: Config.string("PIPELINE_LLM_BASE_URL").pipe(Config.withDefault(defaultExtractorBaseUrl)),
})

export const evidenceExtractorLayer = (options: {
  readonly model: string
  readonly pricing?: LlmTokenPricing
}): Layer.Layer<EvidenceExtractor, never, OpenAiClient.OpenAiClient | PipelineLlmRequestLimiter> =>
  Layer.effect(
    EvidenceExtractor,
    makeEvidenceExtractorService({
      model: options.model,
      pricing: options.pricing ?? {
        inputCostUsdPerMillionTokens: 0,
        cachedInputCostUsdPerMillionTokens: 0,
        outputCostUsdPerMillionTokens: 0,
      },
    }),
  )

export const evidenceExtractorLiveLayer = Layer.effect(
  EvidenceExtractor,
  Effect.gen(function* () {
    const model = yield* Config.string("PIPELINE_MODEL")
    const inputCostUsdPerMillionTokens = yield* Config.number("PIPELINE_INPUT_COST_USD_PER_1M_TOKENS")
    const cachedInputCostUsdPerMillionTokens = yield* Config.number(
      "PIPELINE_CACHED_INPUT_COST_USD_PER_1M_TOKENS",
    )
    const outputCostUsdPerMillionTokens = yield* Config.number("PIPELINE_OUTPUT_COST_USD_PER_1M_TOKENS")

    return yield* makeEvidenceExtractorService({
      model,
      pricing: {
        inputCostUsdPerMillionTokens,
        cachedInputCostUsdPerMillionTokens,
        outputCostUsdPerMillionTokens,
      },
    })
  }),
).pipe(Layer.provideMerge(extractorClientLayer), Layer.provideMerge(FetchHttpClient.layer))
