import type { DocumentMetrics, SemanticDocument } from "./document-schema.js"
import type { ConsolidatedFiling } from "./consolidated-schema.js"
import type { BlockClassificationRecord } from "./evidence-classifier.js"
import type { EvidencePacket } from "./evidence-reconciler.js"
import type { FactObservation } from "./fact-observation-schema.js"
import type { ExtractedFact, ManagementQuote, PacketExtractionRecord, UsageMetrics } from "./fact-schema.js"

export type PipelineInput = {
  readonly fileName: string
  readonly html: string
}

export type PipelineSuccessBase = {
  readonly type: "success"
  readonly fileName: string
  readonly document: SemanticDocument
  readonly documentMetrics: DocumentMetrics
  readonly blockClassifications: ReadonlyArray<BlockClassificationRecord>
  readonly evidencePackets: ReadonlyArray<EvidencePacket>
  readonly packetExtractions: ReadonlyArray<PacketExtractionRecord>
  readonly facts: ReadonlyArray<ExtractedFact>
  readonly observations: ReadonlyArray<FactObservation>
  readonly managementQuotes: ReadonlyArray<ManagementQuote>
  readonly usage: UsageMetrics
}

export type PipelineSuccess = PipelineSuccessBase & {
  readonly consolidated: ConsolidatedFiling
}

export type PipelineError = {
  readonly type: "error"
  readonly fileName: string
  readonly message: string
}

export type PipelineResult = PipelineSuccess | PipelineError

export const makePipelineSuccess = (input: {
  readonly fileName: string
  readonly document: SemanticDocument
  readonly documentMetrics: DocumentMetrics
  readonly blockClassifications: ReadonlyArray<BlockClassificationRecord>
  readonly evidencePackets: ReadonlyArray<EvidencePacket>
  readonly packetExtractions: ReadonlyArray<PacketExtractionRecord>
  readonly facts: ReadonlyArray<ExtractedFact>
  readonly observations: ReadonlyArray<FactObservation>
  readonly managementQuotes: ReadonlyArray<ManagementQuote>
  readonly usage: UsageMetrics
  readonly consolidated: ConsolidatedFiling
}): PipelineSuccess => ({
  type: "success",
  fileName: input.fileName,
  document: input.document,
  documentMetrics: input.documentMetrics,
  blockClassifications: [...input.blockClassifications],
  evidencePackets: [...input.evidencePackets],
  packetExtractions: [...input.packetExtractions],
  facts: [...input.facts],
  observations: [...input.observations],
  managementQuotes: [...input.managementQuotes],
  usage: input.usage,
  consolidated: input.consolidated,
})

export const makePipelineError = (input: {
  readonly fileName: string
  readonly message: string
}): PipelineError => ({
  type: "error",
  fileName: input.fileName,
  message: input.message,
})

export const formatUnknownError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message
  }

  return String(error)
}
