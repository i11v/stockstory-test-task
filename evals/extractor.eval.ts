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
}

type ExtractorEvalExpected = {
  readonly usedFallback: boolean
  readonly exactFactCount: number
  readonly expectedFacts: ReadonlyArray<ExpectedFactSummary>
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
  readonly usage: UsageMetrics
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
    },
  },
]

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
  evidenceBlockIds: [...fact.evidenceBlockIds],
  sourceCount: fact.sources.length,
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
  scorer: ({ expected, output }) => ({
    score: output.facts.length === expected!.exactFactCount ? 1 : 0,
    metadata: {
      expected: expected!.exactFactCount,
      actual: output.facts.length,
      factTypes: output.facts.map((fact) => fact.factType),
    },
  }),
})

const expectedFactsPresent = createScorer<ExtractorEvalInput, ExtractorEvalOutput, ExtractorEvalExpected>({
  name: "Expected Facts Present",
  description: "Checks whether the expected subset of extracted facts is present.",
  scorer: ({ expected, output }) => {
    const matchedFacts = expected!.expectedFacts.filter((expectedFact) =>
      output.facts.some(
        (actualFact) =>
          actualFact.factType === expectedFact.factType &&
          actualFact.metricName === expectedFact.metricName &&
          actualFact.valueKind === expectedFact.valueKind &&
          actualFact.valueText === expectedFact.valueText &&
          actualFact.periodLabel === expectedFact.periodLabel &&
          actualFact.fiscalPeriod === expectedFact.fiscalPeriod &&
          actualFact.fiscalYear === expectedFact.fiscalYear,
      ),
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
        usage: extraction.usage,
      } satisfies ExtractorEvalOutput
    }).pipe(Effect.provide(packetLoaderLayer), Effect.runPromise)
  },
  scorers: [fallbackExact, exactFactCount, expectedFactsPresent, extractorContract],
})
