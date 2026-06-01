import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { createScorer, evalite } from "evalite"
import { Effect, Layer } from "effect"

import {
  classifyBlocksWithFallback,
  EvidenceClassifier,
  evidenceClassifierLiveLayer,
} from "../src/filing-pipeline/evidence-classifier.js"
import {
  EvidenceExtractor,
  evidenceExtractorLiveLayer,
} from "../src/filing-pipeline/evidence-extractor.js"
import {
  EvidenceReconciler,
  evidenceReconcilerLiveLayer,
  type EvidencePacket,
} from "../src/filing-pipeline/evidence-reconciler.js"
import { type FactPeriod, type FactValue, type UsageMetrics } from "../src/filing-pipeline/fact-schema.js"
import {
  SemanticTreeProjector,
  semanticTreeProjectorLiveLayer,
} from "../src/filing-pipeline/semantic-tree.js"
import { FilingSource, filingSourceLiveLayer } from "../src/filing-runner/source.js"
import { pipelineLlmRequestLimiterLiveLayer } from "../src/llm-request-limiter.js"

type ExtractorEvalInput = {
  readonly caseId: string
  readonly fileName: string
  readonly packetId: string
}

type ExpectedFactSummary = {
  readonly factType: string
  readonly metricName: string
  readonly valueKind: FactValue["kind"]
  readonly valueText: string
  readonly periodLabel: string | null
  readonly fiscalPeriod: FactPeriod["fiscalPeriod"]
  readonly fiscalYear: number | null
  readonly financialStatementAccount?: string | null
  readonly counterparty?: string | null
  readonly rowLabel?: string | null
  readonly columnLabel?: string | null
  readonly noteTopic?: string | null
}

type ExtractorEvalExpected = {
  readonly usedFallback: boolean
  readonly exactFactCount: number | null
  readonly expectedFacts: ReadonlyArray<ExpectedFactSummary>
  readonly forbiddenFacts?: ReadonlyArray<ExpectedFactSummary>
  readonly exactNarrativeCount?: number | null
  readonly expectedNarrative?: ReadonlyArray<ExpectedNarrativeSummary>
  readonly forbiddenNarrative?: ReadonlyArray<ExpectedNarrativeSummary>
}

type ExpectedNarrativeSummary = {
  readonly kind: "management-quote" | "guidance" | "risk"
  readonly text: string
  readonly speakerName: string | null
  readonly speakerRole?: string | null
  readonly topic?: string | null
}

type ExtractorEvalFactSummary = ExpectedFactSummary & {
  readonly factId: string
  readonly evidenceBlockIds: ReadonlyArray<string>
  readonly sourceCount: number
}

type ExtractorEvalOutput = {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly blockIds: ReadonlyArray<string>
  readonly usedFallback: boolean
  readonly errorMessage: string | null
  readonly facts: ReadonlyArray<ExtractorEvalFactSummary>
  readonly narrative: ReadonlyArray<ExtractorEvalNarrativeSummary>
  readonly usage: UsageMetrics
}

type ExtractorEvalNarrativeSummary = ExpectedNarrativeSummary & {
  readonly narrativeId: string
  readonly evidenceBlockIds: ReadonlyArray<string>
  readonly sourceCount: number
}

const dataDirectory = resolve(fileURLToPath(new URL("../data", import.meta.url)))

const extractorEvalSupportLayer = Layer.mergeAll(
  semanticTreeProjectorLiveLayer,
  filingSourceLiveLayer,
  pipelineLlmRequestLimiterLiveLayer,
  evidenceReconcilerLiveLayer,
)

const classifierEvalLayer = evidenceClassifierLiveLayer.pipe(Layer.provideMerge(extractorEvalSupportLayer))
const extractorEvalLayer = evidenceExtractorLiveLayer.pipe(Layer.provideMerge(extractorEvalSupportLayer))
const packetLoaderLayer = Layer.mergeAll(extractorEvalSupportLayer, classifierEvalLayer, extractorEvalLayer)

const packetCache = new Map<string, Promise<Map<string, EvidencePacket>>>()

const extractorEvalCases: Array<{
  readonly input: ExtractorEvalInput
  readonly expected: ExtractorEvalExpected
}> = [
  {
    input: {
      caseId: "weav-narrative-packet-returns-no-facts",
      fileName: "WEAV_2025_Q4.html",
      packetId: "packet:section-4",
    },
    expected: {
      usedFallback: false,
      exactFactCount: 0,
      expectedFacts: [],
      forbiddenFacts: [],
      exactNarrativeCount: 0,
      expectedNarrative: [],
      forbiddenNarrative: [],
    },
  },
  {
    input: {
      caseId: "weav-guidance-table-extracts-four-guidance-facts",
      fileName: "WEAV_2025_Q4.html",
      packetId: "packet:table-296",
    },
    expected: {
      usedFallback: false,
      exactFactCount: 4,
      expectedFacts: [
        {
          factType: "revenue-guidance",
          metricName: "Total revenue",
          valueKind: "text",
          valueText: "$273.0 - $276.0 million",
          periodLabel: "Full Year",
          fiscalPeriod: "FY",
          fiscalYear: 2026,
        },
        {
          factType: "revenue-guidance",
          metricName: "Total revenue",
          valueKind: "text",
          valueText: "$64.2 - $64.8 million",
          periodLabel: "First Quarter",
          fiscalPeriod: "Q1",
          fiscalYear: 2026,
        },
        {
          factType: "income-from-operations-guidance",
          metricName: "Non-GAAP income from operations",
          valueKind: "text",
          valueText: "$1.0 - $2.0 million",
          periodLabel: "First Quarter",
          fiscalPeriod: "Q1",
          fiscalYear: 2026,
        },
        {
          factType: "income-from-operations-guidance",
          metricName: "Non-GAAP income from operations",
          valueKind: "text",
          valueText: "$8.0 - $12.0 million",
          periodLabel: "Full Year",
          fiscalPeriod: "FY",
          fiscalYear: 2026,
        },
      ],
      forbiddenFacts: [],
    },
  },
  {
    input: {
      caseId: "weav-supplemental-kpis-table-extracts-adjusted-ebitda-and-fcf",
      fileName: "WEAV_2025_Q4.html",
      packetId: "packet:table-4237",
    },
    expected: {
      usedFallback: false,
      exactFactCount: 8,
      expectedFacts: [
        {
          factType: "adjusted-ebitda",
          metricName: "Adjusted EBITDA",
          valueKind: "money",
          valueText: "8,055|USD|",
          periodLabel: "Year Ended December 31, 2025",
          fiscalPeriod: null,
          fiscalYear: 2025,
        },
        {
          factType: "free-cash-flow",
          metricName: "Free cash flow",
          valueKind: "money",
          valueText: "12,860|USD|",
          periodLabel: "Year Ended December 31, 2025",
          fiscalPeriod: null,
          fiscalYear: 2025,
        },
      ],
      forbiddenFacts: [],
    },
  },
  {
    input: {
      caseId: "gfs-cash-flow-table-extracts-quarterly-and-annual-cash-facts",
      fileName: "GFS_2025_Q4.html",
      packetId: "packet:table-2822",
    },
    expected: {
      usedFallback: false,
      exactFactCount: 16,
      expectedFacts: [
        {
          factType: "net-cash-provided-by-operating-activities",
          metricName: "Net cash provided by operating activities",
          valueKind: "money",
          valueText: "1,731|USD|millions",
          periodLabel: "Year Ended December 31, 2025",
          fiscalPeriod: "FY",
          fiscalYear: 2025,
        },
        {
          factType: "cash-and-cash-equivalents-end-of-period",
          metricName: "Cash and cash equivalents at the end of the period",
          valueKind: "money",
          valueText: "1,809|USD|millions",
          periodLabel: "Year Ended December 31, 2025",
          fiscalPeriod: "FY",
          fiscalYear: 2025,
        },
        {
          factType: "net-cash-used-in-investing-activities",
          metricName: "Net cash used in investing activities",
          valueKind: "money",
          valueText: "527|USD|millions",
          periodLabel: "Three Months Ended December 31, 2025",
          fiscalPeriod: "Q4",
          fiscalYear: 2025,
        },
      ],
      forbiddenFacts: [],
    },
  },
  {
    input: {
      caseId: "tsm-amortized-cost-table-keeps-financial-statement-account-context",
      fileName: "TSM_2024_Q2.html",
      packetId: "packet:table-41505",
    },
    expected: {
      usedFallback: false,
      exactFactCount: null,
      expectedFacts: [
        {
          factType: "marketable-securities-fair-value",
          metricName: "Fair Value",
          valueKind: "money",
          valueText: "3,252|USD|thousands",
          periodLabel: "June 30, 2024",
          fiscalPeriod: null,
          fiscalYear: 2024,
          financialStatementAccount: "Financial assets at amortized cost",
          counterparty: "ANZ New Zealand (Int'l) Limited",
          rowLabel: "ANZ New Zealand (Int'l) Limited",
          columnLabel: "Fair Value",
        },
      ],
      forbiddenFacts: [],
    },
  },
  {
    input: {
      caseId: "tsm-note-schedule-table-keeps-row-level-counterparty-context",
      fileName: "TSM_2024_Q2.html",
      packetId: "packet:table-50675",
    },
    expected: {
      usedFallback: false,
      exactFactCount: null,
      expectedFacts: [
        {
          factType: "marketable-securities-ending-balance",
          metricName: "Ending Balance",
          valueKind: "money",
          valueText: "27,308|USD|thousands",
          periodLabel: null,
          fiscalPeriod: null,
          fiscalYear: null,
          counterparty: "Sumitomo Mitsui Trust Bank, Limited",
          rowLabel: "Sumitomo Mitsui Trust Bank, Limited",
          columnLabel: "Ending Balance (Note)",
          noteTopic: "Marketable Securities",
        },
        {
          factType: "marketable-securities-ending-balance",
          metricName: "Ending Balance",
          valueKind: "money",
          valueText: "17,489|USD|thousands",
          periodLabel: null,
          fiscalPeriod: null,
          fiscalYear: null,
          counterparty: "General Motors Financial Company, Inc.",
          rowLabel: "General Motors Financial Company, Inc.",
          columnLabel: "Ending Balance (Note)",
          noteTopic: "Marketable Securities",
        },
      ],
      forbiddenFacts: [],
    },
  },
  {
    input: {
      caseId: "api-management-commentary-extracts-adjacent-tony-zhao-quotes",
      fileName: "API_2023_Q1.html",
      packetId: "packet:section-3",
    },
    expected: {
      usedFallback: false,
      exactFactCount: null,
      expectedFacts: [],
      forbiddenFacts: [],
      exactNarrativeCount: 2,
      expectedNarrative: [
        {
          kind: "management-quote",
          text:
            "Over the past few months, we have worked diligently to streamline our organizational structure and improve our operational efficiency. Going forward, we will operate two independent divisions under separate brands and led by separate leadership teams. The U.S. and international business will operate under the Agora brand, and the China business will operate under the Shengwang brand",
          speakerName: "Tony Zhao",
          speakerRole: "founder, chairman and CEO of Agora, Inc",
          topic: "strategy",
        },
        {
          kind: "management-quote",
          text:
            "We believe that this strategic reorganization will allow us to optimally focus our resources on the priorities of each business - driving growth for the Agora business and competing more effectively for the Shengwang business - while taking into consideration the unique economic and product needs of customers in each market. This new organizational structure will also enable us to become more agile as new opportunities emerge.",
          speakerName: "Tony Zhao",
          speakerRole: "founder, chairman and CEO of Agora, Inc",
          topic: "strategy",
        },
      ],
      forbiddenNarrative: [],
    },
  },
  {
    input: {
      caseId: "weav-forward-looking-section-extracts-guidance-and-risk-narrative",
      fileName: "WEAV_2025_Q4.html",
      packetId: "packet:section-6",
    },
    expected: {
      usedFallback: false,
      exactFactCount: null,
      expectedFacts: [],
      forbiddenFacts: [],
      exactNarrativeCount: null,
      expectedNarrative: [
        {
          kind: "guidance",
          text:
            "A reconciliation of this non-GAAP financial guidance measure to a corresponding GAAP financial guidance measure is not available on a forward-looking basis because we do not provide guidance on GAAP income (loss) from operations and are not able to present the various reconciling cash and non-cash items between GAAP loss from operations and non-GAAP income (loss) from operations without unreasonable effort. In particular, stock-based compensation expense is impacted by our future hiring and retention needs, as well as the future fair market value of our common stock, all of which are difficult to predict and are subject to change.",
          speakerName: null,
          topic: "guidance",
        },
        {
          kind: "risk",
          text:
            "These risks and uncertainties include risks associated with: the ability of Weave to successfully integrate our acquisition of TrueLark and to achieve expected benefits from the acquisition; our ability to attract new customers, retain existing customers and increase our customers' use of our platform; our ability to manage our growth; the impact of unfavorable economic conditions and macroeconomic uncertainties on our company; our ability to maintain and enhance our brand and increase market awareness of our company, platform and products; customer adoption of our platform and products and enhancements thereto; customer acquisition costs and sales and marketing strategies; our ability to achieve profitability in any future period; competition; our ability to enhance our platform and products, including timely introducing our voice-enabled AI Receptionist across all vertical markets; interruptions in service; and the risks described in the filings we make from time to time with the Securities and Exchange Commission ('SEC'), including the risks described under the heading 'Risk Factors' in our Quarterly Report on Form 10-Q for the quarter ended September 30, 2025, filed with the SEC on November 6, 2025, which should be read in conjunction with our financial results and forward-looking statements and is available on the SEC Filings section of the Investor Relations page of our website at investors.getweave.com.",
          speakerName: null,
          topic: "risk",
        },
      ],
      forbiddenNarrative: [
        {
          kind: "guidance",
          text: "The company will host a conference call and webcast for analysts and investors on Thursday, February 19, 2026, beginning at 4:30 p.m. EST.",
          speakerName: null,
          topic: "guidance",
        },
      ],
    },
  },
  {
    input: {
      caseId: "tsm-moea-table-does-not-emit-known-header-confusion-values",
      fileName: "TSM_2024_Q2.html",
      packetId: "packet:table-55987",
    },
    expected: {
      usedFallback: false,
      exactFactCount: null,
      expectedFacts: [],
      forbiddenFacts: [
        {
          factType: "investment-amount",
          metricName: "Investment Amounts Authorized by Investment Commission, MOEA",
          valueKind: "money",
          valueText: "1,596,000|USD|thousands",
          periodLabel: "June 30, 2024",
          fiscalPeriod: null,
          fiscalYear: 2024,
        },
        {
          factType: "investment-amount",
          metricName: "Investment Amounts Authorized by Investment Commission, MOEA",
          valueKind: "money",
          valueText: "49,461,079|USD|thousands",
          periodLabel: "June 30, 2024",
          fiscalPeriod: null,
          fiscalYear: 2024,
        },
      ],
    },
  },
  {
    input: {
      caseId: "tsm-balance-sheet-table-extracts-real-total-equity",
      fileName: "TSM_2024_Q2.html",
      packetId: "packet:table-1557",
    },
    expected: {
      usedFallback: false,
      exactFactCount: null,
      expectedFacts: [
        {
          factType: "total-equity",
          metricName: "Total equity",
          valueKind: "money",
          valueText: "3,820,148,205|TWD|thousands",
          periodLabel: "June 30, 2024",
          fiscalPeriod: null,
          fiscalYear: 2024,
        },
      ],
      forbiddenFacts: [],
    },
  },
  {
    input: {
      caseId: "tsm-equity-schedule-table-does-not-emit-spurious-total-equity",
      fileName: "TSM_2024_Q2.html",
      packetId: "packet:table-13407",
    },
    expected: {
      usedFallback: false,
      exactFactCount: null,
      expectedFacts: [],
      forbiddenFacts: [
        {
          factType: "total-equity",
          metricName: "Total equity",
          valueKind: "money",
          valueText: "70,940,676|USD|",
          periodLabel: "June 30, 2024",
          fiscalPeriod: null,
          fiscalYear: 2024,
        },
      ],
    },
  },
]

const matchesExpectedFact = (
  actualFact: ExtractorEvalFactSummary,
  expectedFact: ExpectedFactSummary,
): boolean =>
  actualFact.factType === expectedFact.factType &&
  actualFact.metricName === expectedFact.metricName &&
  actualFact.valueKind === expectedFact.valueKind &&
  actualFact.valueText === expectedFact.valueText &&
  actualFact.periodLabel === expectedFact.periodLabel &&
  actualFact.fiscalPeriod === expectedFact.fiscalPeriod &&
  actualFact.fiscalYear === expectedFact.fiscalYear &&
  (expectedFact.financialStatementAccount === undefined ||
    actualFact.financialStatementAccount === expectedFact.financialStatementAccount) &&
  (expectedFact.counterparty === undefined || actualFact.counterparty === expectedFact.counterparty) &&
  (expectedFact.rowLabel === undefined || actualFact.rowLabel === expectedFact.rowLabel) &&
  (expectedFact.columnLabel === undefined || actualFact.columnLabel === expectedFact.columnLabel) &&
  (expectedFact.noteTopic === undefined || actualFact.noteTopic === expectedFact.noteTopic)

const normalizeComparableNarrativeText = (value: string): string =>
  value
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim()

const matchesExpectedNarrative = (
  actualNarrative: ExtractorEvalNarrativeSummary,
  expectedNarrative: ExpectedNarrativeSummary,
): boolean =>
  actualNarrative.kind === expectedNarrative.kind &&
  normalizeComparableNarrativeText(actualNarrative.text) === normalizeComparableNarrativeText(expectedNarrative.text) &&
  actualNarrative.speakerName === expectedNarrative.speakerName &&
  (expectedNarrative.speakerRole === undefined || actualNarrative.speakerRole === expectedNarrative.speakerRole) &&
  (expectedNarrative.topic === undefined || actualNarrative.topic === expectedNarrative.topic)

const formatComparableValue = (value: FactValue): string => {
  switch (value.kind) {
    case "money":
      return `${value.amount}|${value.currency ?? ""}|${value.scale ?? ""}`
    case "number":
      return `${value.value}|${value.unit ?? ""}|${value.scale ?? ""}`
    case "percent":
      return value.value
    case "text":
      return value.value
  }
}

const toFactSummary = (fact: ExtractorEvalOutput["facts"][number] | any): ExtractorEvalFactSummary => ({
  factId: fact.factId,
  factType: fact.factType,
  metricName: fact.metricName,
  valueKind: fact.value.kind,
  valueText: formatComparableValue(fact.value),
  periodLabel: fact.period?.label ?? null,
  fiscalPeriod: fact.period?.fiscalPeriod ?? null,
  fiscalYear: fact.period?.fiscalYear ?? null,
  financialStatementAccount: fact.financialStatementAccount ?? null,
  counterparty: fact.counterparty ?? null,
  rowLabel: fact.rowLabel ?? null,
  columnLabel: fact.columnLabel ?? null,
  noteTopic: fact.noteTopic ?? null,
  evidenceBlockIds: [...fact.evidenceBlockIds],
  sourceCount: fact.sources.length,
})

const toNarrativeSummary = (item: any): ExtractorEvalNarrativeSummary => ({
  narrativeId: item.narrativeId,
  kind: item.kind,
  text: item.text,
  speakerName: item.speakerName ?? null,
  speakerRole: item.speakerRole ?? null,
  topic: item.topic ?? null,
  evidenceBlockIds: [...item.evidenceBlockIds],
  sourceCount: item.sources.length,
})

const loadPacketIndex = async (fileName: string): Promise<Map<string, EvidencePacket>> => {
  const cached = packetCache.get(fileName)

  if (cached !== undefined) {
    return cached
  }

  const pending = Effect.gen(function* () {
    const filingSource = yield* FilingSource
    const semanticTreeProjector = yield* SemanticTreeProjector
    const evidenceClassifier = yield* EvidenceClassifier
    const evidenceReconciler = yield* EvidenceReconciler

    const html = yield* filingSource.readFile(dataDirectory, fileName)
    const document = yield* semanticTreeProjector.build({ fileName, html })
    const blockClassifications = yield* classifyBlocksWithFallback(document.flattened).pipe(
      Effect.provideService(EvidenceClassifier, evidenceClassifier),
    )
    const packets = yield* evidenceReconciler.reconcile(document, blockClassifications)

    return new Map(packets.map((packet) => [packet.packetId, packet] as const))
  }).pipe(Effect.provide(packetLoaderLayer), Effect.runPromise)

  packetCache.set(fileName, pending)
  return pending
}

const fallbackExact = createScorer<ExtractorEvalInput, ExtractorEvalOutput, ExtractorEvalExpected>({
  name: "Fallback Exact",
  description: "Checks whether extraction used packet-local fallback exactly as expected.",
  scorer: ({ expected, output }) => ({
    score: output.usedFallback === expected!.usedFallback ? 1 : 0,
    metadata: {
      expected: expected!.usedFallback,
      actual: output.usedFallback,
      errorMessage: output.errorMessage,
    },
  }),
})

const exactFactCount = createScorer<ExtractorEvalInput, ExtractorEvalOutput, ExtractorEvalExpected>({
  name: "Fact Count Exact",
  description: "Checks the extracted fact count exactly.",
  scorer: ({ expected, output }) => {
    if (expected!.exactFactCount === null) {
      return {
        score: 1,
        metadata: {
          skipped: true,
          actual: output.facts.length,
          factTypes: output.facts.map((fact) => fact.factType),
        },
      }
    }

    return {
      score: output.facts.length === expected!.exactFactCount ? 1 : 0,
      metadata: {
        expected: expected!.exactFactCount,
        actual: output.facts.length,
        factTypes: output.facts.map((fact) => fact.factType),
      },
    }
  },
})

const exactNarrativeCount = createScorer<ExtractorEvalInput, ExtractorEvalOutput, ExtractorEvalExpected>({
  name: "Narrative Count Exact",
  description: "Checks the extracted narrative item count exactly.",
  scorer: ({ expected, output }) => {
    const exactCount = expected!.exactNarrativeCount ?? null

    if (exactCount === null) {
      return {
        score: 1,
        metadata: {
          skipped: true,
          actual: output.narrative.length,
          narrativeIds: output.narrative.map((item) => item.narrativeId),
        },
      }
    }

    return {
      score: output.narrative.length === exactCount ? 1 : 0,
      metadata: {
        expected: exactCount,
        actual: output.narrative.length,
        narrativeIds: output.narrative.map((item) => item.narrativeId),
      },
    }
  },
})

const expectedFactsPresent = createScorer<ExtractorEvalInput, ExtractorEvalOutput, ExtractorEvalExpected>({
  name: "Expected Facts Present",
  description: "Checks whether the expected subset of extracted facts is present.",
  scorer: ({ expected, output }) => {
    const matchedFacts = expected!.expectedFacts.filter((expectedFact) =>
      output.facts.some((actualFact) => matchesExpectedFact(actualFact, expectedFact)),
    )

    return {
      score:
        expected!.expectedFacts.length === 0
          ? 1
          : matchedFacts.length / expected!.expectedFacts.length,
      metadata: {
        expectedFacts: expected!.expectedFacts,
        matchedFacts,
        actualFacts: output.facts,
      },
    }
  },
})

const forbiddenFactsAbsent = createScorer<ExtractorEvalInput, ExtractorEvalOutput, ExtractorEvalExpected>({
  name: "Forbidden Facts Absent",
  description: "Checks whether known-bad extracted facts are absent.",
  scorer: ({ expected, output }) => {
    const forbiddenFacts = expected!.forbiddenFacts ?? []
    const matchedForbiddenFacts = forbiddenFacts.filter((forbiddenFact) =>
      output.facts.some((actualFact) => matchesExpectedFact(actualFact, forbiddenFact)),
    )

    return {
      score:
        forbiddenFacts.length === 0
          ? 1
          : (forbiddenFacts.length - matchedForbiddenFacts.length) / forbiddenFacts.length,
      metadata: {
        forbiddenFacts,
        matchedForbiddenFacts,
        actualFacts: output.facts,
      },
    }
  },
})

const expectedNarrativePresent = createScorer<ExtractorEvalInput, ExtractorEvalOutput, ExtractorEvalExpected>({
  name: "Expected Narrative Present",
  description: "Checks whether the expected subset of extracted narrative items is present.",
  scorer: ({ expected, output }) => {
    const expectedNarrative = expected!.expectedNarrative ?? []
    const matchedNarrative = expectedNarrative.filter((expectedItem) =>
      output.narrative.some((actualItem) => matchesExpectedNarrative(actualItem, expectedItem)),
    )

    return {
      score: expectedNarrative.length === 0 ? 1 : matchedNarrative.length / expectedNarrative.length,
      metadata: {
        expectedNarrative,
        matchedNarrative,
        actualNarrative: output.narrative,
      },
    }
  },
})

const forbiddenNarrativeAbsent = createScorer<ExtractorEvalInput, ExtractorEvalOutput, ExtractorEvalExpected>({
  name: "Forbidden Narrative Absent",
  description: "Checks whether known-bad narrative items are absent.",
  scorer: ({ expected, output }) => {
    const forbiddenNarrative = expected!.forbiddenNarrative ?? []
    const matchedForbiddenNarrative = forbiddenNarrative.filter((forbiddenItem) =>
      output.narrative.some((actualItem) => matchesExpectedNarrative(actualItem, forbiddenItem)),
    )

    return {
      score:
        forbiddenNarrative.length === 0
          ? 1
          : (forbiddenNarrative.length - matchedForbiddenNarrative.length) / forbiddenNarrative.length,
      metadata: {
        forbiddenNarrative,
        matchedForbiddenNarrative,
        actualNarrative: output.narrative,
      },
    }
  },
})

const extractorContract = createScorer<ExtractorEvalInput, ExtractorEvalOutput, ExtractorEvalExpected>({
  name: "Extractor Contract",
  description: "Checks packet anchoring, provenance, and source invariants.",
  scorer: ({ output }) => {
    const errors: Array<string> = []
    const factIds = new Set<string>()

    for (const fact of output.facts) {
      if (factIds.has(fact.factId)) {
        errors.push(`duplicate factId ${fact.factId}`)
      }

      factIds.add(fact.factId)

      if (!fact.evidenceBlockIds.includes(output.primaryRecordId)) {
        errors.push(`fact ${fact.factId} omitted primaryRecordId ${output.primaryRecordId}`)
      }

      if (!fact.evidenceBlockIds.every((blockId) => output.blockIds.includes(blockId))) {
        errors.push(`fact ${fact.factId} referenced evidence outside the packet`)
      }

      if (fact.sourceCount <= 0) {
        errors.push(`fact ${fact.factId} did not derive any sources`)
      }
    }

    const narrativeIds = new Set<string>()

    for (const item of output.narrative) {
      if (narrativeIds.has(item.narrativeId)) {
        errors.push(`duplicate narrativeId ${item.narrativeId}`)
      }

      narrativeIds.add(item.narrativeId)

      if (!item.evidenceBlockIds.includes(output.primaryRecordId)) {
        errors.push(`narrative item ${item.narrativeId} omitted primaryRecordId ${output.primaryRecordId}`)
      }

      if (!item.evidenceBlockIds.every((blockId) => output.blockIds.includes(blockId))) {
        errors.push(`narrative item ${item.narrativeId} referenced evidence outside the packet`)
      }

      if (item.sourceCount <= 0) {
        errors.push(`narrative item ${item.narrativeId} did not derive any sources`)
      }
    }

    return {
      score: errors.length === 0 ? 1 : 0,
      metadata: {
        packetId: output.packetId,
        primaryRecordId: output.primaryRecordId,
        blockIds: output.blockIds,
        errorMessage: output.errorMessage,
        errors,
      },
    }
  },
})

evalite("EvidenceExtractor real packet eval", {
  data: extractorEvalCases,
  task: async (input) => {
    const packetIndex = await loadPacketIndex(input.fileName)
    const packet = packetIndex.get(input.packetId)

    if (packet === undefined) {
      throw new Error(`Unknown packet id ${input.packetId} for ${input.fileName}`)
    }

    return Effect.gen(function* () {
      const extractor = yield* EvidenceExtractor
      const extraction = yield* extractor.extractPacket(packet)

      return {
        packetId: packet.packetId,
        primaryRecordId: packet.primaryRecordId,
        blockIds: [...packet.blockIds],
        usedFallback: extraction.usedFallback,
        errorMessage: extraction.errorMessage,
        facts: extraction.facts.map(toFactSummary),
        narrative: extraction.narrative.map(toNarrativeSummary),
        usage: extraction.usage,
      } satisfies ExtractorEvalOutput
    }).pipe(Effect.provide(packetLoaderLayer), Effect.runPromise)
  },
  scorers: [
    fallbackExact,
    exactFactCount,
    expectedFactsPresent,
    forbiddenFactsAbsent,
    exactNarrativeCount,
    expectedNarrativePresent,
    forbiddenNarrativeAbsent,
    extractorContract,
  ],
})
