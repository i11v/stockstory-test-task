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
          accountingBasis: "non-gaap",
          temporalKind: "actual",
          evidenceBlockIds: ["table-42", "section-41"],
          confidence: 0.98,
        },
      ],
    } satisfies typeof PacketExtractionResponse.Type,
  },
  {
    label: "section-guidance-fact",
    input: {
      packetId: "packet:section-71",
      primaryRecordId: "section-71",
      primaryKind: "section",
      usedFallback: false,
      blocks: [
        {
          recordId: "section-71",
          kind: "section",
          role: "primary",
          text: "For 2026, we expect revenue between $1.56 billion and $1.58 billion.",
          markupHtml: "<p>For 2026, we expect revenue between $1.56 billion and $1.58 billion.</p>",
        },
      ],
    } satisfies ExtractorInputPacket,
    output: {
      facts: [
        {
          factType: "revenue-guidance",
          metricName: "Revenue",
          value: {
            kind: "text",
            value: "$1.56 billion to $1.58 billion",
          },
          period: {
            label: "2026",
            fiscalPeriod: "FY",
            fiscalYear: 2026,
          },
          segmentName: null,
          accountingBasis: "gaap",
          temporalKind: "guidance",
          evidenceBlockIds: ["section-71"],
          confidence: 0.92,
        },
      ],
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
          accountingBasis: "non-gaap",
          temporalKind: "guidance",
          evidenceBlockIds: ["table-296"],
          confidence: 0.95,
        },
      ],
    } satisfies typeof PacketExtractionResponse.Type,
  },
  {
    label: "table-cash-flow-duplicate-end-date-columns",
    input: {
      packetId: "packet:table-2822",
      primaryRecordId: "table-2822",
      primaryKind: "table",
      usedFallback: false,
      blocks: [
        {
          recordId: "table-2822",
          kind: "table",
          role: "primary",
          text: "Statements of Cash Flows (Unaudited, in millions) Three Months Ended Year Ended December 31, 2025 December 31, 2025 Cash and cash equivalents at the end of the period $ 1,809 $ 1,809",
          markupHtml: "<table><tr><th></th><th>Three Months Ended December 31, 2025</th><th>Year Ended December 31, 2025</th></tr><tr><td>Cash and cash equivalents at the end of the period</td><td>$1,809</td><td>$1,809</td></tr></table>",
        },
      ],
    } satisfies ExtractorInputPacket,
    output: {
      facts: [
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
          accountingBasis: "gaap",
          temporalKind: "actual",
          evidenceBlockIds: ["table-2822"],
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
          accountingBasis: "gaap",
          temporalKind: "actual",
          evidenceBlockIds: ["table-2822"],
          confidence: 0.98,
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
    } satisfies typeof PacketExtractionResponse.Type,
  },
] as const

const extractorSystemPrompt = [
  "You extract structured financial facts from one evidence packet.",
  "Return JSON only with exactly this shape: {\"facts\": [...]}.",
  "Each fact must use only evidence from the provided packet.",
  "Every fact must include the packet primaryRecordId in evidenceBlockIds.",
  "Use packet block ids only. Do not output xpaths, source offsets, or invented citations.",
  "Return facts: [] when the packet does not directly support a structured fact.",
  "Use stable canonical factType names. For guidance on income from operations, use income-from-operations-guidance. For cash and cash equivalents at the end of the period, use cash-and-cash-equivalents-end-of-period.",
  "Do not infer missing currencies, units, periods, or values that are not explicit in the packet.",
  "When table headers make the period explicit, preserve the full header label and set fiscalPeriod when it is unambiguous, such as Q4 for Three Months Ended December 31, 2025 and FY for Year Ended December 31, 2025.",
  "Emit one fact per metric-column cell. If the same metric appears in both quarterly and annual columns with the same date, emit both facts separately.",
  "Support and context blocks may qualify a fact, but they cannot replace the primary evidence.",
  "Do not emit the same fact twice with different evidence permutations.",
  "Keep metric labels local when taxonomy is uncertain.",
].join("\n")

const decodePacketExtractionResponse = Schema.decodeUnknownEffect(Schema.fromJsonString(PacketExtractionResponse))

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
    case "money":
      return normalizeRequiredString({
        packetId: input.packet.packetId,
        rawResponse: input.rawResponse,
        usageEvents: input.usageEvents,
        fieldName: "money amount",
        value: input.candidate.value.amount,
      }).pipe(
        Effect.map((amount) => ({
          kind: "money" as const,
          amount,
          currency: canonicalizeOptionalString(input.candidate.value.currency),
          scale:
            input.candidate.value.scale !== null && packetMentionsScale(input.packet, input.candidate.value.scale)
              ? input.candidate.value.scale
              : null,
        })),
      )
    case "number":
      return normalizeRequiredString({
        packetId: input.packet.packetId,
        rawResponse: input.rawResponse,
        usageEvents: input.usageEvents,
        fieldName: "number value",
        value: input.candidate.value.value,
      }).pipe(
        Effect.map((value) => ({
          kind: "number" as const,
          value,
          unit: canonicalizeOptionalString(input.candidate.value.unit),
          scale:
            input.candidate.value.scale !== null && packetMentionsScale(input.packet, input.candidate.value.scale)
              ? input.candidate.value.scale
              : null,
        })),
      )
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
      yield* makeContractError({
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
      yield* makeContractError({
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
    accountingBasis: fact.candidate.accountingBasis,
    temporalKind: fact.candidate.temporalKind,
    evidenceBlockIds: [...fact.candidate.evidenceBlockIds],
  })

export const deriveFactId = (input: {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly candidate: ExtractedFactCandidate
}): string => `fact:${createHash("sha256").update(buildFactSignature(input)).digest("hex")}`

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

const isCashFlowStatementPacket = (packet: EvidencePacket): boolean => packetLooksLikeCashFlowStatement(packet)

const filterBoundedPacketFacts = (
  packet: EvidencePacket,
  facts: ReadonlyArray<ExtractedFact>,
): ReadonlyArray<ExtractedFact> => {
  if (!isCashFlowStatementPacket(packet)) {
    return facts
  }

  return facts.filter((fact) => headlineCashFlowMetricNames.has(normalizeComparableText(fact.metricName)))
}

export const materializePacketFacts = Effect.fn("materializePacketFacts")(
  function* (input: {
    readonly packet: EvidencePacket
    readonly response: typeof PacketExtractionResponse.Type
    readonly rawResponse: string
    readonly usageEvents?: ReadonlyArray<LlmUsageEvent>
  }): Effect.Effect<ReadonlyArray<ExtractedFact>, EvidenceExtractorContractError> {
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
        accountingBasis: normalizedCandidate.accountingBasis,
        temporalKind: normalizedCandidate.temporalKind,
        evidenceBlockIds: [...normalizedCandidate.evidenceBlockIds],
        sources: deriveSources(input.packet, normalizedCandidate.evidenceBlockIds),
        confidence: normalizedCandidate.confidence,
      })
    }

    return dedupeAndSortFacts(input.packet, filterBoundedPacketFacts(input.packet, facts))
  },
)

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
          decodePacketExtractionResponse(rawResponse).pipe(
            Effect.mapError(
              (cause) =>
                new EvidenceExtractorValidationError({
                  packetId: packet.packetId,
                  message: "Extractor response was not valid JSON for the expected schema",
                  rawResponse,
                  cause,
                  usageEvents: [...usageEvents],
                }),
            ),
            Effect.flatMap((response) =>
              materializePacketFacts({
                packet: packet,
                response,
                rawResponse,
                usageEvents,
              }).pipe(
                Effect.map((facts) => ({
                  facts,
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
