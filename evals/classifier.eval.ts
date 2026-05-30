import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { createScorer, evalite } from "evalite"
import { Effect, Layer } from "effect"

import {
  buildDocumentBlockClassifierContexts,
  type BlockClassificationResult,
  type BlockClassifierContext,
  EvidenceClassifier,
  evidenceClassifierLiveLayer,
} from "../src/filing-pipeline/evidence-classifier.js"
import { type UsageMetrics } from "../src/filing-pipeline/fact-schema.js"
import {
  SemanticTreeProjector,
  semanticTreeProjectorLiveLayer,
} from "../src/filing-pipeline/semantic-tree.js"
import { FilingSource, filingSourceLiveLayer } from "../src/filing-runner/source.js"
import { pipelineLlmRequestLimiterLiveLayer } from "../src/llm-request-limiter.js"
import { sumLlmUsageEvents } from "../src/llm-usage.js"

type ClassifierEvalInput = {
  readonly caseId: string
  readonly fileName: string
  readonly blockId: string
}

type ClassifierEvalExpected = Pick<
  BlockClassificationResult,
  "usefulness" | "supportScore" | "targetBlockId"
>

type ClassifierEvalOutput = {
  readonly currentBlockId: string
  readonly neighborBlockIds: ReadonlyArray<string>
  readonly result: BlockClassificationResult
  readonly usage: UsageMetrics
}

const dataDirectory = resolve(fileURLToPath(new URL("../data", import.meta.url)))

const classifierEvalSupportLayer = Layer.mergeAll(
  semanticTreeProjectorLiveLayer,
  filingSourceLiveLayer,
  pipelineLlmRequestLimiterLiveLayer,
)

const classifierEvalLayer = evidenceClassifierLiveLayer.pipe(
  Layer.provideMerge(classifierEvalSupportLayer),
)

const contextCache = new Map<string, Promise<Map<string, BlockClassifierContext>>>()

const classifierEvalCases: Array<{
  readonly input: ClassifierEvalInput
  readonly expected: ClassifierEvalExpected
}> = [
  {
    input: {
      caseId: "zip-summary-supports-adjusted-ebitda-table",
      fileName: "ZIP_2023_Q4.html",
      blockId: "section-5",
    },
    expected: {
      usefulness: 2,
      supportScore: 2,
      targetBlockId: "table-303",
    },
  },
  {
    input: {
      caseId: "zip-adjusted-ebitda-table-is-standalone-evidence",
      fileName: "ZIP_2023_Q4.html",
      blockId: "table-303",
    },
    expected: {
      usefulness: 2,
      supportScore: 0,
      targetBlockId: null,
    },
  },
  {
    input: {
      caseId: "zip-about-section-is-only-weakly-useful",
      fileName: "ZIP_2023_Q4.html",
      blockId: "section-6",
    },
    expected: {
      usefulness: 1,
      supportScore: 0,
      targetBlockId: null,
    },
  },
  {
    input: {
      caseId: "zip-footnote-table-supports-company-claims",
      fileName: "ZIP_2023_Q4.html",
      blockId: "table-336",
    },
    expected: {
      usefulness: 1,
      supportScore: 1,
      targetBlockId: "section-6",
    },
  },
  {
    input: {
      caseId: "gfs-overview-supports-quarterly-summary-table",
      fileName: "GFS_2025_Q4.html",
      blockId: "section-1",
    },
    expected: {
      usefulness: 2,
      supportScore: 2,
      targetBlockId: "table-931",
    },
  },
  {
    input: {
      caseId: "gfs-quarterly-results-table-is-standalone-evidence",
      fileName: "GFS_2025_Q4.html",
      blockId: "table-931",
    },
    expected: {
      usefulness: 2,
      supportScore: 0,
      targetBlockId: null,
    },
  },
  {
    input: {
      caseId: "gfs-annual-results-table-is-standalone-evidence",
      fileName: "GFS_2025_Q4.html",
      blockId: "table-1472",
    },
    expected: {
      usefulness: 2,
      supportScore: 0,
      targetBlockId: null,
    },
  },
  {
    input: {
      caseId: "gfs-adjusted-ebitda-reconciliation-table-is-standalone-evidence",
      fileName: "GFS_2025_Q4.html",
      blockId: "table-5148",
    },
    expected: {
      usefulness: 2,
      supportScore: 0,
      targetBlockId: null,
    },
  },
  {
    input: {
      caseId: "gfs-non-ifrs-explanation-supports-adjusted-ebitda-table",
      fileName: "GFS_2025_Q4.html",
      blockId: "section-2",
    },
    expected: {
      usefulness: 2,
      supportScore: 2,
      targetBlockId: "table-5148",
    },
  },
  {
    input: {
      caseId: "weav-guidance-table-is-standalone-evidence",
      fileName: "WEAV_2025_Q4.html",
      blockId: "table-296",
    },
    expected: {
      usefulness: 2,
      supportScore: 0,
      targetBlockId: null,
    },
  },
  {
    input: {
      caseId: "sklz-supplemental-financials-table-is-standalone-evidence",
      fileName: "SKLZ_2025_Q4.html",
      blockId: "table-2701",
    },
    expected: {
      usefulness: 2,
      supportScore: 0,
      targetBlockId: null,
    },
  },
  {
    input: {
      caseId: "weav-guidance-disclosure-weakly-supports-guidance-table",
      fileName: "WEAV_2025_Q4.html",
      blockId: "section-6",
    },
    expected: {
      usefulness: 1,
      supportScore: 1,
      targetBlockId: "table-296",
    },
  },
  {
    input: {
      caseId: "weav-contacts-section-is-irrelevant",
      fileName: "WEAV_2025_Q4.html",
      blockId: "section-7",
    },
    expected: {
      usefulness: 0,
      supportScore: 0,
      targetBlockId: null,
    },
  },
]

const loadContextIndex = async (fileName: string): Promise<Map<string, BlockClassifierContext>> => {
  const cached = contextCache.get(fileName)

  if (cached !== undefined) {
    return cached
  }

  const pending = Effect.gen(function* () {
    const filingSource = yield* FilingSource
    const semanticTreeProjector = yield* SemanticTreeProjector

    const html = yield* filingSource.readFile(dataDirectory, fileName)
    const document = yield* semanticTreeProjector.build({ fileName, html })

    return new Map(
      buildDocumentBlockClassifierContexts(document).map((context) => [context.current.blockId, context] as const),
    )
  }).pipe(Effect.provide(classifierEvalLayer), Effect.runPromise)

  contextCache.set(fileName, pending)
  return pending
}

const exactUsefulness = createScorer<ClassifierEvalInput, ClassifierEvalOutput, ClassifierEvalExpected>({
  name: "Usefulness Exact",
  description: "Checks the usefulness score exactly.",
  scorer: ({ expected, output }) => ({
    score: output.result.usefulness === expected!.usefulness ? 1 : 0,
    metadata: {
      expected: expected!.usefulness,
      actual: output.result.usefulness,
    },
  }),
})

const exactSupportScore = createScorer<ClassifierEvalInput, ClassifierEvalOutput, ClassifierEvalExpected>({
  name: "Support Exact",
  description: "Checks the support score exactly.",
  scorer: ({ expected, output }) => ({
    score: output.result.supportScore === expected!.supportScore ? 1 : 0,
    metadata: {
      expected: expected!.supportScore,
      actual: output.result.supportScore,
    },
  }),
})

const exactTargetBlock = createScorer<ClassifierEvalInput, ClassifierEvalOutput, ClassifierEvalExpected>({
  name: "Target Exact",
  description: "Checks the targetBlockId exactly.",
  scorer: ({ expected, output }) => ({
    score: output.result.targetBlockId === expected!.targetBlockId ? 1 : 0,
    metadata: {
      expected: expected!.targetBlockId,
      actual: output.result.targetBlockId,
    },
  }),
})

const exactClassificationTriple = createScorer<ClassifierEvalInput, ClassifierEvalOutput, ClassifierEvalExpected>({
  name: "Classification Triple",
  description: "Checks usefulness, supportScore, and targetBlockId together.",
  scorer: ({ expected, output }) => {
    const matches =
      output.result.usefulness === expected!.usefulness &&
      output.result.supportScore === expected!.supportScore &&
      output.result.targetBlockId === expected!.targetBlockId

    return {
      score: matches ? 1 : 0,
      metadata: {
        expected,
        actual: {
          usefulness: output.result.usefulness,
          supportScore: output.result.supportScore,
          targetBlockId: output.result.targetBlockId,
        },
        usage: output.usage,
        rationale: output.result.rationale,
      },
    }
  },
})

const classifierContract = createScorer<ClassifierEvalInput, ClassifierEvalOutput, ClassifierEvalExpected>({
  name: "Classifier Contract",
  description: "Checks rationale presence and local support-link invariants.",
  scorer: ({ output }) => {
    const errors: Array<string> = []
    const rationale = output.result.rationale.trim()

    if (rationale.length === 0) {
      errors.push("rationale is empty")
    }

    if (output.result.supportScore === 0 && output.result.targetBlockId !== null) {
      errors.push("supportScore=0 requires targetBlockId=null")
    }

    if (output.result.supportScore > 0) {
      if (output.result.targetBlockId === null) {
        errors.push("supportScore>0 requires a targetBlockId")
      } else if (!output.neighborBlockIds.includes(output.result.targetBlockId)) {
        errors.push("targetBlockId must point to an immediate neighbor")
      }
    }

    return {
      score: errors.length === 0 ? 1 : 0,
      metadata: {
        currentBlockId: output.currentBlockId,
        neighborBlockIds: output.neighborBlockIds,
        targetBlockId: output.result.targetBlockId,
        supportScore: output.result.supportScore,
        rationale,
        errors,
      },
    }
  },
})

evalite("EvidenceClassifier real filing eval", {
  data: classifierEvalCases,
  task: async (input) => {
    const contextIndex = await loadContextIndex(input.fileName)
    const context = contextIndex.get(input.blockId)

    if (context === undefined) {
      throw new Error(`Unknown block id ${input.blockId} for ${input.fileName}`)
    }

    return Effect.gen(function* () {
      const classifier = yield* EvidenceClassifier
      const classification = yield* classifier.classifyWithUsage(context)

      return {
        currentBlockId: context.current.blockId,
        neighborBlockIds: [context.previous?.blockId, context.next?.blockId].filter((blockId) => blockId !== undefined),
        result: classification.result,
        usage: sumLlmUsageEvents(classification.usageEvents),
      } satisfies ClassifierEvalOutput
    }).pipe(Effect.provide(classifierEvalLayer), Effect.runPromise)
  },
  scorers: [exactUsefulness, exactSupportScore, exactTargetBlock, exactClassificationTriple, classifierContract],
})
