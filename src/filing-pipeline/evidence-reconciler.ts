import * as Context from "effect/Context"
import { Effect, Layer } from "effect"

import type { SemanticDocument, SemanticLineage } from "./document-schema.js"
import type { BlockClassificationRecord } from "./evidence-classifier.js"
import { EvidenceReconciliationError } from "./errors.js"

export type EvidencePacketBlock = {
  readonly recordId: string
  readonly kind: "section" | "table"
  readonly role: "primary" | "support" | "context"
  readonly text: string
  readonly html: string
  readonly lineage: SemanticLineage
  readonly classification: BlockClassificationRecord
}

export type EvidencePacket = {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly primaryKind: "section" | "table"
  readonly blockIds: ReadonlyArray<string>
  readonly blocks: ReadonlyArray<EvidencePacketBlock>
  readonly usedFallback: boolean
}

type IndexedBlock = {
  readonly index: number
  readonly recordId: string
  readonly kind: "section" | "table"
  readonly text: string
  readonly html: string
  readonly lineage: SemanticLineage
  readonly classification: BlockClassificationRecord
}

type MutableEvidencePacket = {
  readonly packetId: string
  readonly primaryRecordId: string
  readonly primaryKind: "section" | "table"
  readonly blocksById: Map<string, EvidencePacketBlock>
}

export class EvidenceReconciler extends Context.Service<
  EvidenceReconciler,
  {
    readonly reconcile: (
      document: SemanticDocument,
      blockClassifications: ReadonlyArray<BlockClassificationRecord>,
    ) => Effect.Effect<ReadonlyArray<EvidencePacket>, EvidenceReconciliationError>
  }
>()("@stockstory/EvidenceReconciler") {}

export const reconcileEvidencePackets = Effect.fn("reconcileEvidencePackets")(
  (
    document: SemanticDocument,
    blockClassifications: ReadonlyArray<BlockClassificationRecord>,
  ): Effect.Effect<ReadonlyArray<EvidencePacket>, EvidenceReconciliationError> => {
    const validated = validateReconciliationInputs(document, blockClassifications)

    if (validated._tag === "Left") {
      return Effect.fail(validated.left)
    }

    return Effect.succeed(buildEvidencePackets(validated.right))
  },
)

export const evidenceReconcilerLiveLayer: Layer.Layer<EvidenceReconciler> = Layer.effect(
  EvidenceReconciler,
  Effect.sync(() => {
    const reconcile = Effect.fn("EvidenceReconciler.reconcile")(
      (
        document: SemanticDocument,
        blockClassifications: ReadonlyArray<BlockClassificationRecord>,
      ): Effect.Effect<ReadonlyArray<EvidencePacket>, EvidenceReconciliationError> =>
        reconcileEvidencePackets(document, blockClassifications),
    )

    return { reconcile }
  }),
)

const validateReconciliationInputs = (
  document: SemanticDocument,
  blockClassifications: ReadonlyArray<BlockClassificationRecord>,
):
  | {
      readonly _tag: "Left"
      readonly left: EvidenceReconciliationError
    }
  | {
      readonly _tag: "Right"
      readonly right: ReadonlyArray<IndexedBlock>
    } => {
  if (document.flattened.length !== blockClassifications.length) {
    return {
      _tag: "Left",
      left: new EvidenceReconciliationError({
        message: `Reconciler received ${document.flattened.length} flattened records but ${blockClassifications.length} classifications`,
      }),
    }
  }

  const recordIndexById = new Map<string, number>()

  for (let index = 0; index < document.flattened.length; index += 1) {
    const record = document.flattened[index]!

    if (recordIndexById.has(record.recordId)) {
      return {
        _tag: "Left",
        left: new EvidenceReconciliationError({
          message: `Reconciler found duplicate flattened record id ${record.recordId}`,
        }),
      }
    }

    recordIndexById.set(record.recordId, index)
  }

  const classificationById = new Map<string, BlockClassificationRecord>()

  for (const classification of blockClassifications) {
    const recordId = classification.context.current.blockId

    if (classificationById.has(recordId)) {
      return {
        _tag: "Left",
        left: new EvidenceReconciliationError({
          message: `Reconciler found duplicate classification for block id ${recordId}`,
        }),
      }
    }

    if (!recordIndexById.has(recordId)) {
      return {
        _tag: "Left",
        left: new EvidenceReconciliationError({
          message: `Reconciler found classification for unknown block id ${recordId}`,
        }),
      }
    }

    const targetBlockId = classification.result.targetBlockId

    if (targetBlockId !== null && !recordIndexById.has(targetBlockId)) {
      return {
        _tag: "Left",
        left: new EvidenceReconciliationError({
          message: `Reconciler found relation targeting unknown block id ${targetBlockId}`,
        }),
      }
    }

    classificationById.set(recordId, classification)
  }

  const indexedBlocks: Array<IndexedBlock> = []

  for (let index = 0; index < document.flattened.length; index += 1) {
    const record = document.flattened[index]!
    const classification = classificationById.get(record.recordId)

    if (classification === undefined) {
      return {
        _tag: "Left",
        left: new EvidenceReconciliationError({
          message: `Reconciler is missing classification for flattened record ${record.recordId}`,
        }),
      }
    }

    indexedBlocks.push({
      index,
      recordId: record.recordId,
      kind: record.kind,
      text: record.text,
      html: record.html,
      lineage: record.lineage,
      classification,
    })
  }

  return {
    _tag: "Right",
    right: indexedBlocks,
  }
}

const buildEvidencePackets = (indexedBlocks: ReadonlyArray<IndexedBlock>): ReadonlyArray<EvidencePacket> => {
  const survivingIds = new Set<string>()
  const indexedBlockById = new Map(indexedBlocks.map((block) => [block.recordId, block] as const))

  for (const block of indexedBlocks) {
    const { usefulness, supportScore, targetBlockId } = block.classification.result

    if (usefulness > 0 || supportScore > 0) {
      survivingIds.add(block.recordId)
    }

    if ((usefulness > 0 || supportScore > 0) && targetBlockId !== null) {
      survivingIds.add(targetBlockId)
    }
  }

  const packetsByPrimaryId = new Map<string, MutableEvidencePacket>()

  for (const block of indexedBlocks) {
    if (!survivingIds.has(block.recordId)) {
      continue
    }

    if (block.classification.result.supportScore <= 1) {
      const packet = getOrCreatePacket(packetsByPrimaryId, block)
      addBlockToPacket(packet, block, "primary")
    }
  }

  for (const block of indexedBlocks) {
    if (!survivingIds.has(block.recordId) || block.classification.result.supportScore <= 1) {
      continue
    }

    const targetBlockId = block.classification.result.targetBlockId

    if (targetBlockId === null || targetBlockId === block.recordId) {
      const packet = getOrCreatePacket(packetsByPrimaryId, block)
      addBlockToPacket(packet, block, "primary")
      continue
    }

    const targetPacket = packetsByPrimaryId.get(targetBlockId)

    if (targetPacket !== undefined) {
      addBlockToPacket(targetPacket, block, "support")
      continue
    }

    const packet = getOrCreatePacket(packetsByPrimaryId, block)
    addBlockToPacket(packet, block, "primary")
  }

  for (const block of indexedBlocks) {
    if (!survivingIds.has(block.recordId) || block.classification.result.supportScore !== 1) {
      continue
    }

    const targetBlockId = block.classification.result.targetBlockId

    if (targetBlockId === null || targetBlockId === block.recordId) {
      continue
    }

    const targetPacket = packetsByPrimaryId.get(targetBlockId)

    if (targetPacket !== undefined) {
      addBlockToPacket(targetPacket, block, "context")
    }
  }

  return [...packetsByPrimaryId.values()]
    .map((packet) => finalizePacket(packet, indexedBlockById))
    .sort(
      (left, right) =>
        indexedBlockById.get(left.primaryRecordId)!.index - indexedBlockById.get(right.primaryRecordId)!.index,
    )
}

const getOrCreatePacket = (
  packetsByPrimaryId: Map<string, MutableEvidencePacket>,
  primaryBlock: IndexedBlock,
): MutableEvidencePacket => {
  const existingPacket = packetsByPrimaryId.get(primaryBlock.recordId)

  if (existingPacket !== undefined) {
    return existingPacket
  }

  const packet: MutableEvidencePacket = {
    packetId: `packet:${primaryBlock.recordId}`,
    primaryRecordId: primaryBlock.recordId,
    primaryKind: primaryBlock.kind,
    blocksById: new Map(),
  }

  packetsByPrimaryId.set(primaryBlock.recordId, packet)

  return packet
}

const addBlockToPacket = (
  packet: MutableEvidencePacket,
  block: IndexedBlock,
  role: EvidencePacketBlock["role"],
): void => {
  const existingBlock = packet.blocksById.get(block.recordId)

  if (existingBlock !== undefined && getRolePriority(existingBlock.role) >= getRolePriority(role)) {
    return
  }

  packet.blocksById.set(block.recordId, {
    recordId: block.recordId,
    kind: block.kind,
    role,
    text: block.text,
    html: block.html,
    lineage: block.lineage,
    classification: block.classification,
  })
}

const finalizePacket = (
  packet: MutableEvidencePacket,
  indexedBlockById: ReadonlyMap<string, IndexedBlock>,
): EvidencePacket => {
  const blocks = [...packet.blocksById.values()].sort(
    (left, right) => indexedBlockById.get(left.recordId)!.index - indexedBlockById.get(right.recordId)!.index,
  )

  return {
    packetId: packet.packetId,
    primaryRecordId: packet.primaryRecordId,
    primaryKind: packet.primaryKind,
    blockIds: blocks.map((block) => block.recordId),
    blocks,
    usedFallback: blocks.some((block) => block.classification.usedFallback),
  }
}

const getRolePriority = (role: EvidencePacketBlock["role"]): number => {
  switch (role) {
    case "primary":
      return 2
    case "support":
      return 1
    case "context":
      return 0
  }
}
