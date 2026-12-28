/**
 * Pure selectors over the DSH ChatSnapshot for the read-aloud action strip.
 *
 * DSH 0.4 removed `ChatSnapshot.legacy.nodes`; finalized assistant replies
 * now live on Chat conversation view nodes:
 *   - `assistant-step` with `data.finalNode` (a durable `messageId` is required;
 *     running steps have no finalNode and interruption-frozen synthetic
 *     partials have no messageId),
 *   - `turn-tail` with `data.closing.finalNode` (fallback, deduplicated by
 *     messageId, preferring `assistant-step`).
 * Legacy pre-0.4 shapes (`snapshot.legacy.nodes` and a direct `snapshot.nodes`
 * array) remain supported.
 *
 * Zero React and zero Node imports: every selector returns a primitive
 * (string/boolean/number) for `useSyncExternalStore` value stability, and
 * never throws on missing or corrupt snapshots.
 */
import type { MessageId } from '@deepseek-ai/dsh-client-connection/client'

interface FinalizedEntry {
  readonly messageId: string
  readonly turn: number
  readonly step: number
  readonly seq: number
  readonly time: number
  readonly blocks: readonly unknown[]
}

const EMPTY_BLOCKS: readonly unknown[] = []

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function blocksOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : EMPTY_BLOCKS
}

/** Join authored text blocks with newlines; reasoning/tool-call blocks are skipped. */
function textOf(blocks: readonly unknown[]): string {
  const parts: string[] = []
  for (const block of blocks) {
    if (!isRecord(block)) continue
    if (block['kind'] !== 'text') continue
    const text = block['text']
    if (typeof text === 'string') parts.push(text)
  }
  return parts.join('\n')
}

/**
 * Normalize a durable finalNode. `fallback` supplies the owning data/closing
 * fields when a node omits a field on finalNode itself.
 */
function entryFromFinal(finalNode: unknown, fallback: Record<string, unknown> | null): FinalizedEntry | null {
  if (!isRecord(finalNode)) return null
  if (finalNode['kind'] !== undefined && finalNode['kind'] !== 'assistant') return null
  const messageId = finalNode['messageId']
  if (typeof messageId !== 'string' || messageId === '') return null
  const pick = (key: string): unknown => finalNode[key] !== undefined ? finalNode[key] : fallback?.[key]
  return {
    messageId,
    turn: numberOrZero(pick('turn')),
    step: numberOrZero(pick('step')),
    seq: numberOrZero(pick('seq')),
    time: numberOrZero(pick('time')),
    blocks: blocksOf(pick('blocks')),
  }
}

function legacyAssistantEntry(raw: unknown): FinalizedEntry | null {
  if (!isRecord(raw) || raw['kind'] !== 'assistant') return null
  const messageId = raw['messageId']
  if (typeof messageId !== 'string' || messageId === '') return null
  return {
    messageId,
    turn: numberOrZero(raw['turn']),
    step: numberOrZero(raw['step']),
    seq: numberOrZero(raw['seq']),
    time: numberOrZero(raw['time']),
    blocks: blocksOf(raw['blocks']),
  }
}

/** Collect durable entries from one 0.4 view node into the priority buckets. */
function collectViewNode(node: unknown, steps: FinalizedEntry[], tails: FinalizedEntry[]): void {
  if (!isRecord(node)) return
  const kind = node['kind']
  const data = node['data']
  if (!isRecord(data)) return
  if (kind === 'assistant-step') {
    const entry = entryFromFinal(data['finalNode'], data)
    if (entry !== null) steps.push(entry)
    return
  }
  if (kind === 'turn-tail') {
    const closing = data['closing']
    if (!isRecord(closing)) return
    const entry = entryFromFinal(closing['finalNode'], closing)
    if (entry !== null) tails.push(entry)
  }
}

function collectNodesFromStore(nodes: Record<string, unknown>, order: unknown, steps: FinalizedEntry[], tails: FinalizedEntry[]): void {
  let materialized: readonly unknown[] | null = null
  let valuesFn: unknown
  try {
    valuesFn = nodes['values']
  } catch {
    valuesFn = undefined
  }
  if (typeof valuesFn === 'function') {
    try {
      const result = (valuesFn as () => unknown).call(nodes)
      if (Array.isArray(result)) {
        materialized = result
      } else if (result !== null && typeof result === 'object' && typeof (result as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function') {
        materialized = Array.from(result as Iterable<unknown>)
      }
    } catch {
      materialized = null
    }
  }
  if (materialized !== null) {
    for (const node of materialized) collectViewNode(node, steps, tails)
    return
  }
  // Fallback: iterate the snapshot order through the keyed node reader.
  let getFn: unknown
  try {
    getFn = nodes['get']
  } catch {
    getFn = undefined
  }
  if (typeof getFn === 'function' && Array.isArray(order)) {
    for (const key of order) {
      if (typeof key !== 'string') continue
      try {
        const node = (getFn as (key: string) => unknown).call(nodes, key)
        collectViewNode(node, steps, tails)
      } catch {
        // one corrupt key must not break the selector
      }
    }
  }
}

function collectEntries(snapshot: unknown): FinalizedEntry[] {
  const steps: FinalizedEntry[] = []
  const tails: FinalizedEntry[] = []
  const legacy: FinalizedEntry[] = []
  try {
    if (!isRecord(snapshot)) return []
    const legacySlice = snapshot['legacy']
    if (isRecord(legacySlice)) {
      const legacyNodes = legacySlice['nodes']
      if (Array.isArray(legacyNodes)) {
        for (const raw of legacyNodes) {
          const entry = legacyAssistantEntry(raw)
          if (entry !== null) legacy.push(entry)
        }
      }
    }
    const nodes = snapshot['nodes']
    if (Array.isArray(nodes)) {
      for (const raw of nodes) {
        const entry = legacyAssistantEntry(raw)
        if (entry !== null) legacy.push(entry)
      }
    } else if (isRecord(nodes)) {
      collectNodesFromStore(nodes, snapshot['order'], steps, tails)
    }
  } catch {
    // Defensive: corrupt snapshot accessors yield whatever was safely collected.
  }
  const seen = new Set<string>()
  const entries: FinalizedEntry[] = []
  for (const bucket of [steps, tails, legacy]) {
    for (const entry of bucket) {
      if (seen.has(entry.messageId)) continue
      seen.add(entry.messageId)
      entries.push(entry)
    }
  }
  return entries
}

/** Text of the finalized assistant message addressed by `messageId` ('' when absent). */
export function selectAssistantText(snapshot: unknown, messageId: MessageId): string {
  try {
    for (const entry of collectEntries(snapshot)) {
      if (entry.messageId === messageId) return textOf(entry.blocks)
    }
  } catch {
    // defensive
  }
  return ''
}

/**
 * Whether the addressed message is the latest finalized assistant message
 * with speakable text. Mirrors DSH 0.4 turn-tail's `finalized.findLast(hasText)`
 * so a trailing tool-call-only step never steals `isLatest` from the closing
 * text reply. Compared by (turn, step, seq) descending.
 */
export function selectAssistantIsLatest(snapshot: unknown, messageId: MessageId): boolean {
  try {
    let latest: FinalizedEntry | null = null
    for (const entry of collectEntries(snapshot)) {
      if (!hasSpeakableText(entry.blocks)) continue
      if (latest === null
        || entry.turn > latest.turn
        || (entry.turn === latest.turn && entry.step > latest.step)
        || (entry.turn === latest.turn && entry.step === latest.step && entry.seq > latest.seq)) {
        latest = entry
      }
    }
    return latest !== null && latest.messageId === messageId
  } catch {
    return false
  }
}

function hasSpeakableText(blocks: readonly unknown[]): boolean {
  return textOf(blocks).trim() !== ''
}

/** Finalized timestamp of the addressed message (0 when absent). */
export function selectAssistantTime(snapshot: unknown, messageId: MessageId): number {
  try {
    for (const entry of collectEntries(snapshot)) {
      if (entry.messageId === messageId) return entry.time
    }
  } catch {
    // defensive
  }
  return 0
}
