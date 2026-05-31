import * as OpenAiClient from "@effect/ai-openai-compat/OpenAiClient"
import * as Context from "effect/Context"
import * as FetchHttpClient from "effect/unstable/http/FetchHttpClient"
import { Config, Effect, Layer, Schema } from "effect"

import type { FlattenedRecord, SemanticDocument } from "./document-schema.js"
import { type UsageMetrics } from "./fact-schema.js"
import {
  PipelineLlmRequestLimiter,
} from "../llm-request-limiter.js"
import {
  buildLlmUsageEventFromOpenAiUsage,
  LlmUsageEvent,
  type LlmTokenPricing,
  sumLlmUsageEvents,
} from "../llm-usage.js"

const CLASSIFIER_RETRY_COUNT = 1
const defaultClassifierBaseUrl = "https://api.openai.com/v1"

const OrdinalClassifierScore = Schema.Literals([0, 1, 2])
const BlockClassifierRecordKind = Schema.Literals(["section", "table"])

export type OrdinalClassifierScore = typeof OrdinalClassifierScore.Type
export type BlockClassifierRecordKind = typeof BlockClassifierRecordKind.Type

export const BlockClassifierInputBlock = Schema.Struct({
  blockId: Schema.String,
  kind: BlockClassifierRecordKind,
  markupHtml: Schema.String,
})

export type BlockClassifierInputBlock = typeof BlockClassifierInputBlock.Type

export const BlockClassifierContext = Schema.Struct({
  current: BlockClassifierInputBlock,
  previous: Schema.NullOr(BlockClassifierInputBlock),
  next: Schema.NullOr(BlockClassifierInputBlock),
})

export type BlockClassifierContext = typeof BlockClassifierContext.Type

export const BlockClassificationResult = Schema.Struct({
  usefulness: OrdinalClassifierScore,
  supportScore: OrdinalClassifierScore,
  targetBlockId: Schema.NullOr(Schema.String),
  rationale: Schema.String,
})

export type BlockClassificationResult = typeof BlockClassificationResult.Type

export type BlockClassificationRecord = {
  readonly context: BlockClassifierContext
  readonly result: BlockClassificationResult
  readonly usage: UsageMetrics
  readonly usageEvents: ReadonlyArray<LlmUsageEvent>
  readonly usedFallback: boolean
  readonly errorMessage: string | null
}

export type BlockClassificationWithUsage = {
  readonly result: BlockClassificationResult
  readonly usageEvents: ReadonlyArray<LlmUsageEvent>
}

export type BlockClassifierPrompt = {
  readonly input: BlockClassifierContext
  readonly systemPrompt: string
  readonly userPrompt: string
}

export class EvidenceClassifierInvocationError extends Schema.TaggedErrorClass<EvidenceClassifierInvocationError>()(
  "EvidenceClassifierInvocationError",
  {
    message: Schema.String,
    cause: Schema.Defect,
    usageEvents: Schema.Array(LlmUsageEvent),
  },
) {}

export class EvidenceClassifierValidationError extends Schema.TaggedErrorClass<EvidenceClassifierValidationError>()(
  "EvidenceClassifierValidationError",
  {
    message: Schema.String,
    rawResponse: Schema.String,
    cause: Schema.Defect,
    usageEvents: Schema.Array(LlmUsageEvent),
  },
) {}

export class EvidenceClassifierContractError extends Schema.TaggedErrorClass<EvidenceClassifierContractError>()(
  "EvidenceClassifierContractError",
  {
    message: Schema.String,
    rawResponse: Schema.String,
    targetBlockId: Schema.String,
    allowedBlockIds: Schema.Array(Schema.String),
    usageEvents: Schema.Array(LlmUsageEvent),
  },
) {}

export type EvidenceClassifierError =
  | EvidenceClassifierInvocationError
  | EvidenceClassifierValidationError
  | EvidenceClassifierContractError

export class EvidenceClassifier extends Context.Service<
  EvidenceClassifier,
  {
    readonly classifyWithUsage: (
      context: BlockClassifierContext,
    ) => Effect.Effect<BlockClassificationWithUsage, EvidenceClassifierError>
    readonly classify: (
      context: BlockClassifierContext,
    ) => Effect.Effect<BlockClassificationResult, EvidenceClassifierError>
  }
>()("@stockstory/EvidenceClassifier") {}

const classifierPromptExamples = [
  {
    label: "useful-section",
    input: {
      current: {
        blockId: "section-41",
        kind: "section",
        markupHtml:
          "<h2>Financial Outlook</h2><p>For 2025, we expect revenue between $1.56 billion and $1.58 billion.</p>",
      },
      previous: null,
      next: {
        blockId: "table-42",
        kind: "table",
        markupHtml:
          "<table><tr><th>Metric</th><th>Range</th></tr><tr><td>Revenue</td><td>$1.56B-$1.58B</td></tr></table>",
      },
    } satisfies BlockClassifierContext,
    output: {
      usefulness: 2,
      supportScore: 0,
      targetBlockId: null,
      rationale:
        'Current block is independently useful because "expect revenue between $1.56 billion and $1.58 billion" states the guidance directly.',
    } satisfies BlockClassificationResult,
  },
  {
    label: "support-only-heading",
    input: {
      current: {
        blockId: "section-17",
        kind: "section",
        markupHtml: "<h2>Financial Measures (Non-IFRS)</h2>",
      },
      previous: {
        blockId: "section-16",
        kind: "section",
        markupHtml: "<p>Reported revenue increased 27% year over year.</p>",
      },
      next: {
        blockId: "table-18",
        kind: "table",
        markupHtml:
          "<table><tr><th>Measure</th><th>Q4 2025</th></tr><tr><td>Adjusted EBITDA</td><td>$92.3 million</td></tr></table>",
      },
    } satisfies BlockClassifierContext,
    output: {
      usefulness: 0,
      supportScore: 2,
      targetBlockId: "table-18",
      rationale:
        'Current block is support-only because "Financial Measures (Non-IFRS)" labels the adjacent table headed by "Adjusted EBITDA".',
    } satisfies BlockClassificationResult,
  },
  {
    label: "irrelevant-safe-harbor",
    input: {
      current: {
        blockId: "section-58",
        kind: "section",
        markupHtml:
          "<p>This press release contains forward-looking statements subject to risks and uncertainties described in our SEC filings.</p>",
      },
      previous: null,
      next: null,
    } satisfies BlockClassifierContext,
    output: {
      usefulness: 0,
      supportScore: 0,
      targetBlockId: null,
      rationale:
        'Current block is irrelevant because "forward-looking statements" is legal boilerplate and does not add extractable evidence.',
    } satisfies BlockClassificationResult,
  },
  {
    label: "weak-neighbor-relation",
    input: {
      current: {
        blockId: "section-73",
        kind: "section",
        markupHtml: "<p>See the reconciliation table below for additional detail.</p>",
      },
      previous: {
        blockId: "section-72",
        kind: "section",
        markupHtml: "<h3>Adjusted operating income</h3>",
      },
      next: {
        blockId: "table-74",
        kind: "table",
        markupHtml:
          "<table><tr><th>GAAP to non-GAAP reconciliation</th></tr><tr><td>Adjusted operating income</td></tr></table>",
      },
    } satisfies BlockClassifierContext,
    output: {
      usefulness: 0,
      supportScore: 1,
      targetBlockId: "table-74",
      rationale:
        'Current block has only a weak relation because "See the reconciliation table below" points to the next table without carrying standalone facts.',
    } satisfies BlockClassificationResult,
  },
  {
    label: "about-company-weak-signal-no-link",
    input: {
      current: {
        blockId: "section-88",
        kind: "section",
        markupHtml:
          '<h2>About ExampleCo</h2><p>ExampleCo is a leading cloud platform serving enterprise customers worldwide and was named a top workplace.</p>',
      },
      previous: {
        blockId: "table-87",
        kind: "table",
        markupHtml:
          "<table><tr><th>Adjusted EBITDA</th><th>Q4 2025</th></tr><tr><td>Adjusted EBITDA</td><td>$40.8 million</td></tr></table>",
      },
      next: {
        blockId: "table-89",
        kind: "table",
        markupHtml:
          "<table><tr><td>(1)</td><td>Based on app store ratings and survey results.</td></tr></table>",
      },
    } satisfies BlockClassifierContext,
    output: {
      usefulness: 1,
      supportScore: 0,
      targetBlockId: null,
      rationale:
        'Current block is only weakly useful because "leading cloud platform" and "top workplace" are company-description claims rather than concrete financial evidence.',
    } satisfies BlockClassificationResult,
  },
  {
    label: "supporting-footnote-table",
    input: {
      current: {
        blockId: "table-91",
        kind: "table",
        markupHtml:
          "<table><tr><td>(1)</td><td>Based on app store ratings and G2 satisfaction scores.</td></tr></table>",
      },
      previous: {
        blockId: "section-90",
        kind: "section",
        markupHtml:
          '<h2>About ExampleCo</h2><p>ExampleCo operates the #1 rated marketplace app and serves customers worldwide.</p>',
      },
      next: null,
    } satisfies BlockClassifierContext,
    output: {
      usefulness: 1,
      supportScore: 1,
      targetBlockId: "section-90",
      rationale:
        'Current block is only a weak support cue because "Based on app store ratings" explains the nearby "#1 rated marketplace app" claim without providing primary financial evidence.',
    } satisfies BlockClassificationResult,
  },
  {
    label: "standalone-metric-table-no-link",
    input: {
      current: {
        blockId: "table-112",
        kind: "table",
        markupHtml:
          "<table><tr><th>Summary Quarterly Results</th></tr><tr><td>Revenue</td><td>$1.83 billion</td></tr><tr><td>Adjusted EBITDA</td><td>$641 million</td></tr></table>",
      },
      previous: {
        blockId: "section-111",
        kind: "section",
        markupHtml:
          "<p>We announced strong quarterly results and continue to focus on profitability.</p>",
      },
      next: {
        blockId: "section-113",
        kind: "section",
        markupHtml:
          "<p>See our non-IFRS definitions below for additional context.</p>",
      },
    } satisfies BlockClassifierContext,
    output: {
      usefulness: 2,
      supportScore: 0,
      targetBlockId: null,
      rationale:
        'Current block is independently useful because "Summary Quarterly Results" and values like "$1.83 billion" and "$641 million" already provide the primary evidence directly.',
    } satisfies BlockClassificationResult,
  },
  {
    label: "weak-guidance-disclosure",
    input: {
      current: {
        blockId: "section-121",
        kind: "section",
        markupHtml:
          '<p>This outlook includes forward-looking statements and references a reconciliation for non-GAAP measures discussed below.</p>',
      },
      previous: {
        blockId: "table-120",
        kind: "table",
        markupHtml: "<table><tr><th>Q1 2026 Guidance</th></tr><tr><td>Revenue</td><td>$280M-$290M</td></tr></table>",
      },
      next: null,
    } satisfies BlockClassifierContext,
    output: {
      usefulness: 1,
      supportScore: 1,
      targetBlockId: "table-120",
      rationale:
        'Current block is only weakly useful because "forward-looking statements" and "reconciliation" add context for the nearby guidance table without carrying the main figures.',
    } satisfies BlockClassificationResult,
  },
  {
    label: "contacts-are-irrelevant",
    input: {
      current: {
        blockId: "section-131",
        kind: "section",
        markupHtml: '<h2>Contacts</h2><p>Investors: ir@example.com</p><p>Media: press@example.com</p>',
      },
      previous: {
        blockId: "table-130",
        kind: "table",
        markupHtml: "<table><tr><td>Revenue</td><td>$100M</td></tr></table>",
      },
      next: {
        blockId: "section-132",
        kind: "section",
        markupHtml: '<p>Release Versions: English</p>',
      },
    } satisfies BlockClassifierContext,
    output: {
      usefulness: 0,
      supportScore: 0,
      targetBlockId: null,
      rationale:
        'Current block is irrelevant because "Investors: ir@example.com" and "Media: press@example.com" are contact details rather than evidence for extraction.',
    } satisfies BlockClassificationResult,
  },
] as const

const classifierSystemPrompt = [
  "You classify one filing block for evidence routing.",
  "Return only flat JSON with exactly these fields: usefulness, supportScore, targetBlockId, rationale.",
  "Usefulness scoring: 0 = useless and safe to suppress unless rescued, 1 = maybe useful or weak signal, 2 = clearly useful.",
  "Support scoring: 0 = no support relation, 1 = weak relation to a neighbor, 2 = strong support-only relation to a neighbor.",
  "Rules:",
  "- Look only at the current block plus immediate previous and next neighbors.",
  "- The markupHtml fields are the source snippets; do not invent document-wide context.",
  "- Prefer support over useful when the current block is ambiguous.",
  "- Support must target a concrete local block id from previous or next. Use null only when there is no relation.",
  "- Independently useful blocks should normally keep supportScore at 0 or 1.",
  "- Support-only blocks should normally keep usefulness at 0 or 1.",
  "- Use supportScore 2 for a useful block only when the current block explicitly summarizes, frames, or interprets a specific adjacent block, not just because they share a topic.",
  "- Company descriptions, product blurbs, accolades, marketing claims, contact blocks, and sidebar chrome are usually 0 or 1 usefulness unless they contain concrete financial evidence or guidance.",
  "- Do not create a support link just because a nearby block is on the same topic; use support only when the current block directly labels, frames, points to, or explains that neighbor.",
  "- Tables with concrete metrics, statements, reconciliations, or guidance are usually standalone evidence and should normally keep supportScore at 0.",
  "- Small note or footnote tables may use supportScore 1 when they only qualify or source a neighboring claim instead of carrying primary evidence themselves.",
  "- Rationale is mandatory, exactly one sentence, and must quote short evidence snippets from the current block or neighbors.",
].join("\n")

const formatPromptExamples = (): string =>
  classifierPromptExamples
    .map((example) => {
      const formattedInput = JSON.stringify(example.input, null, 2)
      const formattedOutput = JSON.stringify(example.output, null, 2)

      return [`Example: ${example.label}`, `Input JSON:`, formattedInput, `Output JSON:`, formattedOutput].join(
        "\n",
      )
    })
    .join("\n\n")

const decodeBlockClassificationResult = Schema.decodeUnknownEffect(
  Schema.fromJsonString(BlockClassificationResult),
)

const buildClassifierInputBlock = (record: FlattenedRecord): BlockClassifierInputBlock => ({
  blockId: record.recordId,
  kind: record.kind,
  markupHtml: record.html,
})

const formatUnknownMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const buildAllowedTargetBlockIds = (context: BlockClassifierContext): Array<string> => {
  const blockIds = [context.current.blockId, context.previous?.blockId, context.next?.blockId]

  return [...new Set(blockIds.filter((blockId): blockId is string => blockId !== undefined))]
}

const normalizeClassifierMarkup = (markupHtml: string): string => markupHtml.replace(/\s+/g, " ").toLowerCase()

const hasConcreteFinancialSignals = (markupHtml: string): boolean =>
  /(\$\s?\d|\d[\d,.]*\s?%|\brevenue\b|\bebitda\b|\badjusted ebitda\b|\beps\b|\bnet income\b|\boperating income\b|\bgross margin\b|\bguidance\b)/i.test(
    markupHtml,
  )

const isForwardLookingBoilerplate = (markupHtml: string): boolean => /\bforward-looking statements?\b/i.test(markupHtml)

const isContactLikeSection = (markupHtml: string): boolean =>
  /\bcontacts?\b|\binvestors?:\b|\bmedia:\b|\brelease versions\b/i.test(markupHtml)

const isCompanyDescriptionLike = (markupHtml: string): boolean =>
  /\babout [a-z]|\bleading\b.+\b(platform|marketplace|provider|company)\b|#1 rated|top workplace|serves customers worldwide|nyse:|nasdaq:/i.test(
    markupHtml,
  )

const isTableTarget = (targetBlockId: string | null): boolean => targetBlockId !== null && targetBlockId.startsWith("table-")

const getSingleTableNeighborBlockId = (context: BlockClassifierContext): string | null => {
  const tableNeighbors = [context.previous, context.next].filter(
    (neighbor): neighbor is BlockClassifierInputBlock => neighbor !== null && neighbor.kind === "table",
  )

  return tableNeighbors.length === 1 ? (tableNeighbors[0]?.blockId ?? null) : null
}

const getPreferredSupportTableBlockId = (context: BlockClassifierContext): string | null => {
  if (context.previous?.kind === "table") {
    return context.previous.blockId
  }

  if (context.next?.kind === "table") {
    return context.next.blockId
  }

  return null
}

const isSummaryOrInterpretiveSection = (markupHtml: string): boolean =>
  /announced preliminary financial results|reported .* results|full-year|fourth quarter|summary quarterly results/i.test(
    markupHtml,
  ) && hasConcreteFinancialSignals(markupHtml)

const isNonGaapExplanationSection = (markupHtml: string): boolean =>
  /\b(non.?ifrs|non.?gaap|financial measures|reconciliation|adjusted ebitda)\b/i.test(markupHtml) &&
  !isForwardLookingBoilerplate(markupHtml)

const isForwardLookingGuidanceDisclaimer = (markupHtml: string): boolean =>
  /forward-looking statements|actual results may differ materially|not available on a forward-looking basis|without unreasonable effort/i.test(
    markupHtml,
  )

const normalizeBlockClassificationResult = (
  context: BlockClassifierContext,
  result: BlockClassificationResult,
): BlockClassificationResult => {
  const currentMarkup = normalizeClassifierMarkup(context.current.markupHtml)

  if (context.current.kind === "table" && result.usefulness === 2 && result.supportScore > 0) {
    return {
      ...result,
      supportScore: 0,
      targetBlockId: null,
    }
  }

  if (context.current.kind !== "section") {
    return result
  }

  if (isContactLikeSection(currentMarkup)) {
    return {
      ...result,
      usefulness: 0,
      supportScore: 0,
      targetBlockId: null,
    }
  }

  if (isCompanyDescriptionLike(currentMarkup) && !hasConcreteFinancialSignals(currentMarkup)) {
    return {
      ...result,
      usefulness: 1,
      supportScore: 0,
      targetBlockId: null,
    }
  }

  const singleTableNeighborBlockId = getSingleTableNeighborBlockId(context)
  const preferredSupportTableBlockId = getPreferredSupportTableBlockId(context)

  if (singleTableNeighborBlockId !== null && isSummaryOrInterpretiveSection(currentMarkup)) {
    return {
      ...result,
      usefulness: 2,
      supportScore: 2,
      targetBlockId: singleTableNeighborBlockId,
    }
  }

  if (preferredSupportTableBlockId !== null) {
    if (isForwardLookingGuidanceDisclaimer(currentMarkup)) {
      return {
        ...result,
        usefulness: 1,
        supportScore: 1,
        targetBlockId: preferredSupportTableBlockId,
      }
    }

    if (/financial measures/i.test(currentMarkup) && /non.?ifrs|non.?gaap/i.test(currentMarkup)) {
      return {
        ...result,
        usefulness: 2,
        supportScore: 2,
        targetBlockId: preferredSupportTableBlockId,
      }
    }
  }

  if (isTableTarget(result.targetBlockId)) {
    if (isSummaryOrInterpretiveSection(currentMarkup)) {
      return {
        ...result,
        usefulness: 2,
        supportScore: 2,
      }
    }

    if (isNonGaapExplanationSection(currentMarkup)) {
      return {
        ...result,
        usefulness: 2,
        supportScore: 2,
      }
    }

    if (isForwardLookingBoilerplate(currentMarkup) && result.supportScore > 1) {
      return {
        ...result,
        usefulness: 1,
        supportScore: 1,
      }
    }
  }

  return result
}

const extractClassifierResponseText = (
  input: {
    readonly response: OpenAiClient.CreateResponse200
    readonly usageEvents: ReadonlyArray<LlmUsageEvent>
  },
): Effect.Effect<string, EvidenceClassifierInvocationError> => {
  const content = input.response.choices[0]?.message?.content?.trim()

  if (content !== undefined && content !== null && content.length > 0) {
    return Effect.succeed(content)
  }

  return Effect.fail(
    new EvidenceClassifierInvocationError({
      message: "Classifier response did not include assistant message content",
      cause: new Error("Missing assistant message content"),
      usageEvents: [...input.usageEvents],
    }),
  )
}

const validateClassificationContract = (input: {
  readonly context: BlockClassifierContext
  readonly rawResponse: string
  readonly result: BlockClassificationResult
  readonly usageEvents: ReadonlyArray<LlmUsageEvent>
}): Effect.Effect<BlockClassificationResult, EvidenceClassifierContractError | EvidenceClassifierValidationError> => {
  const trimmedRationale = input.result.rationale.trim()

  if (trimmedRationale.length === 0) {
    return Effect.fail(
      new EvidenceClassifierValidationError({
        message: "Classifier response rationale must be non-empty",
        rawResponse: input.rawResponse,
        cause: new Error("Empty rationale"),
        usageEvents: [...input.usageEvents],
      }),
    )
  }

  if (input.result.supportScore > 0 && input.result.targetBlockId === null) {
    return Effect.fail(
      new EvidenceClassifierValidationError({
        message: "Classifier response used support without a target block id",
        rawResponse: input.rawResponse,
        cause: new Error("Support score requires targetBlockId"),
        usageEvents: [...input.usageEvents],
      }),
    )
  }

  if (input.result.targetBlockId === null) {
    return Effect.succeed({
      ...input.result,
      rationale: trimmedRationale,
    })
  }

  const allowedBlockIds = buildAllowedTargetBlockIds(input.context)

  if (!allowedBlockIds.includes(input.result.targetBlockId)) {
    return Effect.fail(
      new EvidenceClassifierContractError({
        message: "Classifier response targeted a block outside the local context window",
        rawResponse: input.rawResponse,
        targetBlockId: input.result.targetBlockId,
        allowedBlockIds,
        usageEvents: [...input.usageEvents],
      }),
    )
  }

  return Effect.succeed({
    ...input.result,
    rationale: trimmedRationale,
  })
}

const appendUsageEvents = (
  left: ReadonlyArray<LlmUsageEvent>,
  right: ReadonlyArray<LlmUsageEvent>,
): ReadonlyArray<LlmUsageEvent> => [...left, ...right]

const withClassifierErrorUsageEvents = (
  error: EvidenceClassifierError,
  usageEvents: ReadonlyArray<LlmUsageEvent>,
): EvidenceClassifierError => {
  switch (error._tag) {
    case "EvidenceClassifierInvocationError":
      return new EvidenceClassifierInvocationError({
        message: error.message,
        cause: error.cause,
        usageEvents: [...usageEvents],
      })
    case "EvidenceClassifierValidationError":
      return new EvidenceClassifierValidationError({
        message: error.message,
        rawResponse: error.rawResponse,
        cause: error.cause,
        usageEvents: [...usageEvents],
      })
    case "EvidenceClassifierContractError":
      return new EvidenceClassifierContractError({
        message: error.message,
        rawResponse: error.rawResponse,
        targetBlockId: error.targetBlockId,
        allowedBlockIds: [...error.allowedBlockIds],
        usageEvents: [...usageEvents],
      })
  }
}

const makeEvidenceClassifierService = (input: {
  readonly model: string
  readonly pricing: LlmTokenPricing
}) =>
  Effect.gen(function* () {
    const client = yield* OpenAiClient.OpenAiClient
    const requestLimiter = yield* PipelineLlmRequestLimiter

    const classifyOnce = (context: BlockClassifierContext): Effect.Effect<BlockClassificationWithUsage, EvidenceClassifierError> => {
      const prompt = buildBlockClassifierPrompt(context)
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
              operation: "evidence-classifier",
              model: response.model,
              usage: response.usage,
              pricing: input.pricing,
            }),
          ],
        })),
        Effect.mapError(
          (cause) =>
            new EvidenceClassifierInvocationError({
              message: `Classifier request failed: ${formatUnknownMessage(cause)}`,
              cause,
              usageEvents: [],
            }),
        ),
        Effect.flatMap((responseEnvelope) =>
          extractClassifierResponseText(responseEnvelope).pipe(
            Effect.map((rawResponse) => ({
              rawResponse,
              usageEvents: responseEnvelope.usageEvents,
            })),
          ),
        ),
        Effect.flatMap(({ rawResponse, usageEvents }) =>
          decodeBlockClassificationResult(rawResponse).pipe(
            Effect.mapError(
              (cause) =>
                new EvidenceClassifierValidationError({
                  message: "Classifier response was not valid JSON for the expected schema",
                  rawResponse,
                  cause,
                  usageEvents: [...usageEvents],
                }),
            ),
            Effect.flatMap((result) =>
              validateClassificationContract({
                context,
                rawResponse,
                result,
                usageEvents,
              }).pipe(Effect.map((validated) => normalizeBlockClassificationResult(context, validated))),
            ),
            Effect.map((result) => ({
              result,
              usageEvents,
            })),
          ),
        ),
      )
    }

    const classifyWithUsage = Effect.fn("EvidenceClassifier.classifyWithUsage")(
      (context: BlockClassifierContext): Effect.Effect<BlockClassificationWithUsage, EvidenceClassifierError> => {
        const runAttempt = (
          attempt: number,
          accumulatedUsageEvents: ReadonlyArray<LlmUsageEvent>,
        ): Effect.Effect<BlockClassificationWithUsage, EvidenceClassifierError> =>
          classifyOnce(context).pipe(
            Effect.map((classification) => ({
              result: classification.result,
              usageEvents: appendUsageEvents(accumulatedUsageEvents, classification.usageEvents),
            })),
            Effect.catch((error) => {
              const nextUsageEvents = appendUsageEvents(accumulatedUsageEvents, error.usageEvents)

              if (attempt < CLASSIFIER_RETRY_COUNT) {
                return runAttempt(attempt + 1, nextUsageEvents)
              }

              return Effect.fail(withClassifierErrorUsageEvents(error, nextUsageEvents))
            }),
          )

        return runAttempt(0, [])
      },
    )

    const classify = Effect.fn("EvidenceClassifier.classify")((context: BlockClassifierContext) =>
      classifyWithUsage(context).pipe(Effect.map((classification) => classification.result)),
    )

    return { classifyWithUsage, classify }
  })

const classifierClientLayer = OpenAiClient.layerConfig({
  apiKey: Config.redacted("PIPELINE_KEY"),
  apiUrl: Config.string("PIPELINE_LLM_BASE_URL").pipe(Config.withDefault(defaultClassifierBaseUrl)),
})

export const buildBlockClassifierContext = (
  records: ReadonlyArray<FlattenedRecord>,
  index: number,
): BlockClassifierContext => {
  const current = records[index]

  if (current === undefined) {
    throw new RangeError(`No flattened record exists at index ${index}`)
  }

  return {
    current: buildClassifierInputBlock(current),
    previous: index > 0 ? buildClassifierInputBlock(records[index - 1]!) : null,
    next: index < records.length - 1 ? buildClassifierInputBlock(records[index + 1]!) : null,
  }
}

export const buildBlockClassifierContexts = (
  records: ReadonlyArray<FlattenedRecord>,
): ReadonlyArray<BlockClassifierContext> => records.map((_, index) => buildBlockClassifierContext(records, index))

export const buildDocumentBlockClassifierContexts = (
  document: SemanticDocument,
): ReadonlyArray<BlockClassifierContext> => buildBlockClassifierContexts(document.flattened)

export const buildBlockClassifierPrompt = (context: BlockClassifierContext): BlockClassifierPrompt => ({
  input: context,
  systemPrompt: classifierSystemPrompt,
  userPrompt: ["Classify the following block context.", formatPromptExamples(), "Input JSON:", JSON.stringify(context, null, 2)].join(
    "\n\n",
  ),
})

export const makeFallbackBlockClassificationResult = (): BlockClassificationResult => ({
  usefulness: 1,
  supportScore: 0,
  targetBlockId: null,
  rationale: "Fallback kept this block after classifier failure.",
})

export const classifyBlockContextWithFallback = Effect.fn("classifyBlockContextWithFallback")(
  function* (context: BlockClassifierContext) {
    const classifier = yield* EvidenceClassifier

    return yield* classifier.classifyWithUsage(context).pipe(
      Effect.map(
        (classification) =>
          ({
            context,
            result: classification.result,
            usage: sumLlmUsageEvents(classification.usageEvents),
            usageEvents: classification.usageEvents,
            usedFallback: false,
            errorMessage: null,
          }) satisfies BlockClassificationRecord,
      ),
      Effect.catch((error) =>
        Effect.succeed({
          context,
          result: makeFallbackBlockClassificationResult(),
          usage: sumLlmUsageEvents(error.usageEvents),
          usageEvents: error.usageEvents,
          usedFallback: true,
          errorMessage: formatUnknownMessage(error),
        } satisfies BlockClassificationRecord),
      ),
    )
  },
)

export const classifyBlocksWithFallback = Effect.fn("classifyBlocksWithFallback")(
  function* (records: ReadonlyArray<FlattenedRecord>) {
    const contexts = buildBlockClassifierContexts(records)

    return yield* Effect.forEach(contexts, (context) => classifyBlockContextWithFallback(context), {
      concurrency: contexts.length || 1,
    })
  },
)

export const evidenceClassifierLayer = (options: {
  readonly model: string
  readonly pricing?: LlmTokenPricing
}): Layer.Layer<EvidenceClassifier, never, OpenAiClient.OpenAiClient | PipelineLlmRequestLimiter> =>
  Layer.effect(
    EvidenceClassifier,
    makeEvidenceClassifierService({
      model: options.model,
      pricing: options.pricing ?? {
        inputCostUsdPerMillionTokens: 0,
        cachedInputCostUsdPerMillionTokens: 0,
        outputCostUsdPerMillionTokens: 0,
      },
    }),
  )

export const evidenceClassifierLiveLayer = Layer.effect(
  EvidenceClassifier,
  Effect.gen(function* () {
    const model = yield* Config.string("PIPELINE_MODEL")
    const inputCostUsdPerMillionTokens = yield* Config.number("PIPELINE_INPUT_COST_USD_PER_1M_TOKENS")
    const cachedInputCostUsdPerMillionTokens = yield* Config.number(
      "PIPELINE_CACHED_INPUT_COST_USD_PER_1M_TOKENS",
    )
    const outputCostUsdPerMillionTokens = yield* Config.number("PIPELINE_OUTPUT_COST_USD_PER_1M_TOKENS")

    return yield* makeEvidenceClassifierService({
      model,
      pricing: {
        inputCostUsdPerMillionTokens,
        cachedInputCostUsdPerMillionTokens,
        outputCostUsdPerMillionTokens,
      },
    })
  }),
).pipe(
  Layer.provideMerge(classifierClientLayer),
  Layer.provideMerge(FetchHttpClient.layer),
)
