/**
 * DSH 0.4 ChatSnapshot selectors + read-aloud action strip regressions.
 *
 * Covers the 0.4 `nodes.values()` / `nodes.get()` + `order` layouts (no
 * `legacy` field), legacy 0.1.2–0.3 snapshots (`legacy.nodes` and direct
 * `nodes` array), defensive corrupt inputs, SSR rendering of FishTtsActions
 * against a 0.4 snapshot, and forbidden error propagation from tts.ts.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { MessageId } from '@deepseek-ai/dsh-client-connection/client'
import { selectAssistantIsLatest, selectAssistantText, selectAssistantTime } from '../src/client/chatSnapshot.ts'
import { FishTtsActions } from '../src/client/FishTtsActions.tsx'
import { FishTtsPlayer } from '../src/client/tts.ts'
import { en, zh } from '../src/client/locales.ts'

const id = (value: string): MessageId => value as MessageId

function textBlock(text: string): Record<string, unknown> {
  return { kind: 'text', text }
}

function assistantStep(options: {
  messageId?: string
  turn: number
  step: number
  seq: number
  time: number
  blocks?: readonly unknown[]
  status?: 'running' | 'settled' | 'interrupted'
  interrupted?: boolean
  rawFinalNode?: unknown
}): Record<string, unknown> {
  const blocks = options.blocks ?? []
  const finalNode = options.rawFinalNode !== undefined
    ? options.rawFinalNode
    : options.messageId === undefined
      ? undefined
      : {
          kind: 'assistant',
          seq: options.seq,
          messageId: options.messageId,
          time: options.time,
          turn: options.turn,
          step: options.step,
          blocks,
          ...(options.interrupted === true ? { interrupted: true } : {}),
        }
  return {
    kind: 'assistant-step',
    data: {
      status: options.status ?? 'settled',
      turn: options.turn,
      step: options.step,
      blocks,
      time: options.time,
      ...(finalNode !== undefined ? { finalNode } : {}),
    },
  }
}

function syntheticInterrupted(options: {
  turn: number
  step: number
  seq: number
  time: number
  blocks: readonly unknown[]
}): Record<string, unknown> {
  return assistantStep({
    ...options,
    status: 'interrupted',
    rawFinalNode: {
      kind: 'assistant',
      seq: options.seq,
      time: options.time,
      turn: options.turn,
      step: options.step,
      blocks: options.blocks,
      interrupted: true,
    },
  })
}

function finalAssistant(options: {
  messageId?: string
  turn: number
  step: number
  seq: number
  time: number
  blocks: readonly unknown[]
  interrupted?: boolean
}): Record<string, unknown> {
  return {
    kind: 'assistant',
    seq: options.seq,
    ...(options.messageId !== undefined ? { messageId: options.messageId } : {}),
    time: options.time,
    turn: options.turn,
    step: options.step,
    blocks: options.blocks,
    ...(options.interrupted === true ? { interrupted: true } : {}),
  }
}

function turnTail(turn: number, seq: number, time: number, closing: Record<string, unknown> | null): Record<string, unknown> {
  return {
    kind: 'turn-tail',
    data: { turn, seq, time, closing, branchUnavailable: false },
  }
}

function closingFromFinal(options: {
  messageId?: string
  turn: number
  step: number
  seq: number
  time: number
  blocks: readonly unknown[]
}): Record<string, unknown> {
  return {
    status: 'settled',
    turn: options.turn,
    step: options.step,
    blocks: options.blocks,
    time: options.time,
    finalNode: finalAssistant(options),
  }
}

interface NodeEntry {
  key?: string
  node: unknown
}

function snapshot04(
  entries: readonly NodeEntry[],
  options: { getOnly?: boolean; valuesThrows?: boolean } = {},
): Record<string, unknown> {
  const keyed = entries.map((entry, index) => ({ key: entry.key ?? `node-${index}`, node: entry.node }))
  const map = new Map(keyed.map(entry => [entry.key, entry.node]))
  const store: Record<string, unknown> = {
    get: (key: string) => map.get(key),
    source: () => { throw new Error('source not used by selectors') },
    processSource: () => { throw new Error('processSource not used by selectors') },
  }
  if (options.getOnly !== true) {
    store.values = () => {
      if (options.valuesThrows === true) throw new Error('values exploded')
      return [...map.values()]
    }
  }
  return {
    order: keyed.map(entry => entry.key),
    nodes: store,
    locations: { getTurn: () => [], getStep: () => [] },
    navigation: { items: () => [] },
    timeline: {},
  }
}

function legacyNode(options: {
  messageId?: string
  turn?: number
  step?: number
  seq?: number
  time?: number
  blocks?: unknown
  kind?: string
}): Record<string, unknown> {
  return {
    kind: options.kind ?? 'assistant',
    ...(options.messageId !== undefined ? { messageId: options.messageId } : {}),
    turn: options.turn ?? 0,
    step: options.step ?? 0,
    seq: options.seq ?? 0,
    time: options.time ?? 0,
    blocks: options.blocks ?? [],
  }
}

// ── 0.4 ChatSnapshot selectors ─────────────────────────────────────────────

test('0.4 assistant-step settled nodes: single and multi-block text ignores reasoning/tool-call', () => {
  const snapshot = snapshot04([
    {
      node: assistantStep({
        messageId: 'm1',
        turn: 1,
        step: 1,
        seq: 10,
        time: 1000,
        blocks: [
          { kind: 'reasoning', text: 'hidden chain' },
          textBlock('Hello'),
          { kind: 'tool-call', callId: 'call-1', name: 'shell', argsRaw: '{}' },
          textBlock('world'),
        ],
      }),
    },
    {
      node: assistantStep({
        messageId: 'm2',
        turn: 1,
        step: 2,
        seq: 11,
        time: 1001,
        blocks: [textBlock('Single block')],
      }),
    },
  ])
  assert.equal('legacy' in snapshot, false, '0.4 snapshot has no legacy field')
  assert.equal(selectAssistantText(snapshot, id('m1')), 'Hello\nworld')
  assert.equal(selectAssistantText(snapshot, id('m2')), 'Single block')
  assert.equal(selectAssistantText(snapshot, id('missing')), '')
  assert.equal(selectAssistantTime(snapshot, id('m1')), 1000)
  assert.equal(selectAssistantTime(snapshot, id('m2')), 1001)
  assert.equal(selectAssistantTime(snapshot, id('missing')), 0)
})

test('0.4 running steps and interruption-frozen synthetic partials are ignored and never steal isLatest', () => {
  const runningOnly = snapshot04([
    {
      node: assistantStep({
        turn: 1,
        step: 1,
        seq: 50,
        time: 5000,
        blocks: [textBlock('still streaming')],
        status: 'running',
      }),
    },
  ])
  assert.equal(selectAssistantText(runningOnly, id('m-any')), '')
  assert.equal(selectAssistantIsLatest(runningOnly, id('m-any')), false)
  assert.equal(selectAssistantTime(runningOnly, id('m-any')), 0)

  const syntheticOnly = snapshot04([
    {
      node: syntheticInterrupted({
        turn: 1,
        step: 1,
        seq: 51,
        time: 5001,
        blocks: [textBlock('frozen partial')],
      }),
    },
  ])
  assert.equal(selectAssistantText(syntheticOnly, id('m-any')), '')
  assert.equal(selectAssistantIsLatest(syntheticOnly, id('m-any')), false)
  assert.equal(selectAssistantTime(syntheticOnly, id('m-any')), 0)

  const withSettled = snapshot04([
    {
      node: assistantStep({
        messageId: 'm-settled',
        turn: 1,
        step: 1,
        seq: 10,
        time: 1000,
        blocks: [textBlock('settled reply')],
      }),
    },
    {
      node: assistantStep({
        turn: 1,
        step: 2,
        seq: 80,
        time: 8000,
        blocks: [textBlock('running later step')],
        status: 'running',
      }),
    },
    {
      node: syntheticInterrupted({
        turn: 1,
        step: 3,
        seq: 90,
        time: 9000,
        blocks: [textBlock('synthetic interrupted partial')],
      }),
    },
  ])
  assert.equal(selectAssistantText(withSettled, id('m-settled')), 'settled reply')
  assert.equal(selectAssistantIsLatest(withSettled, id('m-settled')), true)
  assert.equal(selectAssistantTime(withSettled, id('m-settled')), 1000)
})

test('0.4 isLatest ordering: turn/step/seq, and trailing tool-call-only step never steals it', () => {
  const withTrailingTool = snapshot04([
    {
      node: assistantStep({
        messageId: 'm-first',
        turn: 1,
        step: 1,
        seq: 5,
        time: 100,
        blocks: [textBlock('first step')],
      }),
    },
    {
      node: assistantStep({
        messageId: 'm-closing',
        turn: 1,
        step: 2,
        seq: 8,
        time: 200,
        blocks: [textBlock('closing answer')],
      }),
    },
    {
      node: assistantStep({
        messageId: 'm-tool-only',
        turn: 1,
        step: 3,
        seq: 9,
        time: 300,
        blocks: [{ kind: 'tool-call', callId: 'c1', name: 'shell', argsRaw: '{}' }],
      }),
    },
    {
      node: assistantStep({
        messageId: 'm-reasoning-only',
        turn: 1,
        step: 4,
        seq: 10,
        time: 400,
        blocks: [{ kind: 'reasoning', text: 'only thinking' }, textBlock('   ')],
      }),
    },
  ])
  assert.equal(selectAssistantIsLatest(withTrailingTool, id('m-closing')), true)
  assert.equal(selectAssistantIsLatest(withTrailingTool, id('m-first')), false)
  assert.equal(selectAssistantIsLatest(withTrailingTool, id('m-tool-only')), false)
  assert.equal(selectAssistantIsLatest(withTrailingTool, id('m-reasoning-only')), false)

  const laterTurn = snapshot04([
    { node: assistantStep({ messageId: 'm-t1s9', turn: 1, step: 9, seq: 99, time: 900, blocks: [textBlock('turn 1')] }) },
    { node: assistantStep({ messageId: 'm-t2s1', turn: 2, step: 1, seq: 2, time: 1000, blocks: [textBlock('turn 2')] }) },
  ])
  assert.equal(selectAssistantIsLatest(laterTurn, id('m-t2s1')), true)
  assert.equal(selectAssistantIsLatest(laterTurn, id('m-t1s9')), false)

  const sameStepSeq = snapshot04([
    { node: assistantStep({ messageId: 'm-low-seq', turn: 3, step: 2, seq: 4, time: 1200, blocks: [textBlock('old')] }) },
    { node: assistantStep({ messageId: 'm-high-seq', turn: 3, step: 2, seq: 7, time: 1300, blocks: [textBlock('new')] }) },
  ])
  assert.equal(selectAssistantIsLatest(sameStepSeq, id('m-high-seq')), true)
  assert.equal(selectAssistantIsLatest(sameStepSeq, id('m-low-seq')), false)
})

test('0.4 nodes.get() + order fallback works when nodes.values is absent or throws', () => {
  const node = assistantStep({
    messageId: 'm-get',
    turn: 1,
    step: 1,
    seq: 3,
    time: 333,
    blocks: [textBlock('via get')],
  })
  const getOnly = snapshot04([{ key: 'k1', node }], { getOnly: true })
  assert.equal(selectAssistantText(getOnly, id('m-get')), 'via get')
  assert.equal(selectAssistantIsLatest(getOnly, id('m-get')), true)
  assert.equal(selectAssistantTime(getOnly, id('m-get')), 333)

  const throwingFallback = snapshot04([{ key: 'k1', node }], { valuesThrows: true })
  assert.equal(selectAssistantText(throwingFallback, id('m-get')), 'via get')
  assert.equal(selectAssistantIsLatest(throwingFallback, id('m-get')), true)
  assert.equal(selectAssistantTime(throwingFallback, id('m-get')), 333)
})

test('0.4 turn-tail closing fallback and deduplication preferring assistant-step', () => {
  const tailOnly = snapshot04([
    {
      node: turnTail(1, 20, 2000, closingFromFinal({
        messageId: 'm-tail',
        turn: 1,
        step: 2,
        seq: 20,
        time: 2000,
        blocks: [textBlock('tail reply')],
      })),
    },
  ])
  assert.equal(selectAssistantText(tailOnly, id('m-tail')), 'tail reply')
  assert.equal(selectAssistantIsLatest(tailOnly, id('m-tail')), true)
  assert.equal(selectAssistantTime(tailOnly, id('m-tail')), 2000)

  const deduped = snapshot04([
    {
      node: assistantStep({
        messageId: 'm-same',
        turn: 1,
        step: 1,
        seq: 10,
        time: 1000,
        blocks: [textBlock('from assistant-step')],
      }),
    },
    {
      node: turnTail(1, 30, 3000, closingFromFinal({
        messageId: 'm-same',
        turn: 1,
        step: 1,
        seq: 10,
        time: 1000,
        blocks: [textBlock('from turn-tail')],
      })),
    },
  ])
  assert.equal(selectAssistantText(deduped, id('m-same')), 'from assistant-step')
  assert.equal(selectAssistantTime(deduped, id('m-same')), 1000)
  assert.equal(selectAssistantIsLatest(deduped, id('m-same')), true)

  const closingNull = snapshot04([
    { node: turnTail(1, 5, 500, null) },
    { node: turnTail(1, 6, 600, closingFromFinal({
      messageId: 'm-after-null',
      turn: 1,
      step: 1,
      seq: 6,
      time: 600,
      blocks: [textBlock('only text')],
    })) },
  ])
  assert.equal(selectAssistantText(closingNull, id('m-after-null')), 'only text')
  assert.equal(selectAssistantIsLatest(closingNull, id('m-after-null')), true)
})

// ── Legacy snapshots + defensive inputs ───────────────────────────────────

test('legacy 0.1.2–0.3 legacy.nodes and direct nodes array remain supported', () => {
  const legacyNodes = [
    legacyNode({ messageId: 'm-old', turn: 1, step: 1, seq: 2, time: 100, blocks: [textBlock('old reply')] }),
    legacyNode({
      messageId: 'm-new',
      turn: 1,
      step: 2,
      seq: 5,
      time: 200,
      blocks: [{ kind: 'reasoning', text: 'skip' }, textBlock('new reply')],
    }),
  ]
  const legacySnapshot = { legacy: { nodes: legacyNodes } }
  assert.equal(selectAssistantText(legacySnapshot, id('m-old')), 'old reply')
  assert.equal(selectAssistantText(legacySnapshot, id('m-new')), 'new reply')
  assert.equal(selectAssistantTime(legacySnapshot, id('m-new')), 200)
  assert.equal(selectAssistantIsLatest(legacySnapshot, id('m-new')), true)
  assert.equal(selectAssistantIsLatest(legacySnapshot, id('m-old')), false)

  const directSnapshot = { nodes: legacyNodes }
  assert.equal(selectAssistantText(directSnapshot, id('m-old')), 'old reply')
  assert.equal(selectAssistantTime(directSnapshot, id('m-new')), 200)
  assert.equal(selectAssistantIsLatest(directSnapshot, id('m-new')), true)
  assert.equal(selectAssistantIsLatest(directSnapshot, id('m-old')), false)

  // Legacy nodes without a durable messageId or with non-array blocks stay safe.
  const partial = {
    legacy: {
      nodes: [
        legacyNode({ turn: 1, step: 1, seq: 1, time: 10, blocks: [textBlock('no id')] }),
        legacyNode({ messageId: '', turn: 1, step: 2, seq: 2, time: 20, blocks: [textBlock('empty id')] }),
        legacyNode({ messageId: 'm-bad-blocks', turn: 1, step: 3, seq: 3, time: 30, blocks: 'not-array' }),
      ],
    },
  }
  assert.equal(selectAssistantIsLatest(partial, id('m-bad-blocks')), false)
  assert.equal(selectAssistantText(partial, id('m-bad-blocks')), '')
  assert.equal(selectAssistantTime(partial, id('m-bad-blocks')), 30)
})

test('defensive selectors never throw on null, missing, throwing or corrupt snapshots', () => {
  const inputs: unknown[] = [
    null,
    undefined,
    42,
    'snapshot',
    [],
    {},
    { legacy: null },
    { legacy: {} },
    { legacy: { nodes: 'not-array' } },
    { legacy: { nodes: [null, 5, { kind: 'assistant', messageId: 'm-x', blocks: null }] } },
    { nodes: null },
    { nodes: [] },
    { nodes: 'not-array' },
    { order: [], nodes: {} },
    { order: ['k'], nodes: { values: 42 } },
    { order: ['k'], nodes: { values: () => { throw new Error('boom') } } },
    { order: [null, 42, 'k'], nodes: { values: () => { throw new Error('boom') }, get: () => { throw new Error('get boom') } } },
  ]
  for (const input of inputs) {
    assert.equal(selectAssistantText(input, id('m-x')), '')
    assert.equal(selectAssistantIsLatest(input, id('m-x')), false)
    assert.equal(selectAssistantTime(input, id('m-x')), 0)
  }

  const corrupt = snapshot04([
    { node: null },
    { node: 'string node' },
    { node: 42 },
    { node: { kind: 'assistant-step' } },
    { node: { kind: 'assistant-step', data: null } },
    { node: { kind: 'assistant-step', data: { finalNode: null } } },
    { node: { kind: 'assistant-step', data: { finalNode: 'nope' } } },
    {
      node: {
        kind: 'assistant-step',
        data: {
          finalNode: {
            kind: 'assistant',
            messageId: 'm-corrupt',
            turn: 'not-a-number',
            step: Number.NaN,
            seq: Number.POSITIVE_INFINITY,
            time: 'bad',
            blocks: 'not-array',
          },
        },
      },
    },
    {
      node: {
        kind: 'assistant-step',
        data: {
          finalNode: {
            kind: 'tool',
            messageId: 'm-wrong-kind',
            turn: 1,
            step: 1,
            seq: 1,
            time: 1,
            blocks: [textBlock('must be ignored')],
          },
        },
      },
    },
    { node: { kind: 'turn-tail', data: { closing: 'bad' } } },
    { node: { kind: 'turn-tail', data: { closing: { finalNode: { kind: 'assistant', messageId: '', blocks: [textBlock('empty id')] } } } } },
    {
      node: assistantStep({
        messageId: 'm-weird-blocks',
        turn: 1,
        step: 1,
        seq: 1,
        time: 1,
        blocks: [null, 5, {}, { kind: 'text', text: 7 }, { kind: 'reasoning', text: 'skip' }, textBlock('kept')],
      }),
    },
  ])
  assert.equal(selectAssistantText(corrupt, id('m-corrupt')), '')
  assert.equal(selectAssistantIsLatest(corrupt, id('m-corrupt')), false)
  assert.equal(selectAssistantTime(corrupt, id('m-corrupt')), 0)
  assert.equal(selectAssistantText(corrupt, id('m-wrong-kind')), '')
  assert.equal(selectAssistantText(corrupt, id('m-weird-blocks')), 'kept')
  assert.equal(selectAssistantIsLatest(corrupt, id('m-weird-blocks')), true)
  assert.equal(selectAssistantTime(corrupt, id('m-weird-blocks')), 1)

  // Corrupt numeric ordering fields still compare deterministically as 0.
  const corruptOrder = snapshot04([
    { node: { kind: 'assistant-step', data: { finalNode: { messageId: 'm-bad-order', blocks: [textBlock('ok')], turn: 5, step: 'x', seq: {}, time: 't' } } } },
    { node: { kind: 'assistant-step', data: { finalNode: { messageId: 'm-zero', blocks: [textBlock('zero')], turn: 0, step: 0, seq: 1, time: 0 } } } },
  ])
  assert.equal(selectAssistantIsLatest(corruptOrder, id('m-bad-order')), true)
  assert.equal(selectAssistantTime(corruptOrder, id('m-bad-order')), 0)
})

// ── FishTtsActions SSR against a real 0.4 ChatSnapshot ─────────────────────

function renderActions(options: {
  snapshot: unknown
  messageId: string
  playing?: boolean
  pending?: boolean
  autoPlay?: boolean
  loadTime?: number
  locale?: 'zh' | 'en'
  played?: Set<MessageId>
  play?: (text: string, owner: string) => Promise<void>
}): string {
  const dict = options.locale === 'en' ? en : zh
  const t = (key: keyof typeof zh): string => dict[key]
  const messageId = options.messageId
  const props: Record<string, unknown> = {
    messageId: id(messageId),
    useChat: <Selected,>(selector: (snapshot: unknown) => Selected): Selected => selector(options.snapshot),
    play: options.play ?? (async () => {}),
    stop: () => {},
    playingFor: (owner: string) => options.playing === true && owner === messageId,
    pendingFor: (owner: string) => options.pending === true && owner === messageId,
    subscribePlayer: () => () => {},
    autoPlayEnabled: () => options.autoPlay === true,
    loadTime: options.loadTime ?? 0,
    played: options.played ?? new Set<MessageId>(),
    t,
  }
  return renderToStaticMarkup(createElement(FishTtsActions as unknown as (props: unknown) => unknown, props))
}

test('FishTtsActions renders against a 0.4 snapshot without legacy, with ongoing marker and labels', () => {
  const snapshot = snapshot04([
    {
      node: assistantStep({
        messageId: 'm-view',
        turn: 1,
        step: 1,
        seq: 10,
        time: 2000,
        blocks: [textBlock('Read me aloud')],
      }),
    },
  ])
  assert.equal('legacy' in snapshot, false)

  const idle = renderActions({ snapshot, messageId: 'm-view' })
  assert.match(idle, /<button/)
  assert.ok(idle.includes(`aria-label="${zh['action.speak.aria']}"`))
  assert.ok(!idle.includes('data-action-ongoing'))
  assert.ok(!idle.includes('data-active'))

  const playing = renderActions({ snapshot, messageId: 'm-view', playing: true })
  assert.ok(playing.includes('data-action-ongoing="true"'))
  assert.ok(playing.includes('data-active="true"'))
  assert.ok(playing.includes(`aria-label="${zh['action.stop']}"`))

  const pending = renderActions({ snapshot, messageId: 'm-view', pending: true })
  assert.ok(pending.includes('data-action-ongoing="true"'))
  assert.ok(pending.includes(`aria-label="${zh['action.stop']}"`))
  assert.ok(!pending.includes('data-active'))

  const english = renderActions({ snapshot, messageId: 'm-view', locale: 'en' })
  assert.ok(english.includes(`aria-label="${en['action.speak.aria']}"`))
})

test('FishTtsActions returns empty markup when the message has no speakable text', () => {
  const snapshot = snapshot04([
    {
      node: assistantStep({
        messageId: 'm-empty',
        turn: 1,
        step: 1,
        seq: 10,
        time: 2000,
        blocks: [{ kind: 'tool-call', callId: 'c1', name: 'shell', argsRaw: '{}' }],
      }),
    },
    {
      node: assistantStep({
        messageId: 'm-other',
        turn: 1,
        step: 2,
        seq: 11,
        time: 2100,
        blocks: [textBlock('other message')],
      }),
    },
  ])
  assert.equal(renderActions({ snapshot, messageId: 'm-empty' }), '')
  assert.equal(renderActions({ snapshot, messageId: 'm-missing' }), '')
  // Legacy snapshot still renders through the same action strip.
  const legacy = { legacy: { nodes: [legacyNode({ messageId: 'm-legacy', turn: 1, step: 1, seq: 2, time: 2, blocks: [textBlock('legacy text')] })] } }
  const markup = renderActions({ snapshot: legacy, messageId: 'm-legacy' })
  assert.match(markup, /<button/)
  assert.ok(markup.includes(`aria-label="${zh['action.speak.aria']}"`))
})

test('auto-play fencing inputs: newest text reply after loadTime is eligible; older/trailing steps are not', () => {
  const loadTime = 1000
  const snapshot = snapshot04([
    {
      node: assistantStep({
        messageId: 'm-old',
        turn: 1,
        step: 1,
        seq: 1,
        time: 500,
        blocks: [textBlock('historical reply')],
      }),
    },
    {
      node: assistantStep({
        messageId: 'm-new',
        turn: 2,
        step: 1,
        seq: 8,
        time: 1500,
        blocks: [textBlock('new reply')],
      }),
    },
    {
      node: assistantStep({
        messageId: 'm-trailing-tool',
        turn: 2,
        step: 2,
        seq: 9,
        time: 1600,
        blocks: [{ kind: 'tool-call', callId: 'c2', name: 'shell', argsRaw: '{}' }],
      }),
    },
  ])
  const eligible = (messageId: string): boolean => {
    const text = selectAssistantText(snapshot, id(messageId))
    const isLatest = selectAssistantIsLatest(snapshot, id(messageId))
    const time = selectAssistantTime(snapshot, id(messageId))
    return isLatest && text.trim() !== '' && time > loadTime
  }
  assert.equal(eligible('m-new'), true)
  assert.equal(eligible('m-old'), false)
  assert.equal(eligible('m-trailing-tool'), false)
  // SSR with auto-play enabled does not invoke play during render (effect owns it).
  let playCalls = 0
  renderActions({
    snapshot,
    messageId: 'm-new',
    autoPlay: true,
    loadTime,
    play: async () => { playCalls += 1 },
  })
  assert.equal(playCalls, 0)
})

// ── tts.ts forbidden / error-body propagation ──────────────────────────────

test('forbidden locale message exists in zh and en', () => {
  assert.equal(zh['error.forbidden'], '仅本机所有者可访问或修改语音设置')
  assert.equal(en['error.forbidden'], 'Only the host owner can access or change voice settings')
})

test('tts client propagates forbidden from config/status/saveConfig/play and falls back to HTTP status on non-JSON', async () => {
  const originalFetch = globalThis.fetch
  try {
    const forbiddenJson = () => new Response(
      JSON.stringify({ ok: false, error: 'forbidden', message: 'owner access required' }),
      { status: 403, headers: { 'content-type': 'application/json' } },
    )
    globalThis.fetch = (async () => forbiddenJson()) as typeof fetch
    const player = new FishTtsPlayer()

    const config = await player.config()
    assert.equal(config.ok, false)
    assert.equal(config.error, 'forbidden')
    assert.equal(config.message, 'owner access required')

    const status = await player.status()
    assert.equal(status.ok, false)
    assert.equal(status.error, 'forbidden')
    assert.equal(status.message, 'owner access required')

    const saved = await player.saveConfig({ voice: 'x' })
    assert.equal(saved.ok, false)
    assert.equal(saved.error, 'forbidden')
    assert.equal(saved.message, 'owner access required')

    await assert.rejects(
      () => player.play('hello', undefined, 'owner'),
      (error: unknown) => {
        assert.equal((error as Error).message, 'owner access required')
        assert.equal((error as Error & { code?: string }).code, 'forbidden')
        return true
      },
    )

    // Non-JSON (HTML) and malformed JSON bodies fall back to HTTP <status>.
    for (const body of ['<html>forbidden</html>', '{not json']) {
      globalThis.fetch = (async () => new Response(body, {
        status: 403,
        headers: { 'content-type': 'text/html' },
      })) as typeof fetch
      const failedConfig = await player.config()
      assert.equal(failedConfig.ok, false)
      assert.equal(failedConfig.error, 'HTTP 403')
      const failedStatus = await player.status()
      assert.equal(failedStatus.ok, false)
      assert.equal(failedStatus.error, 'HTTP 403')
      const failedSave = await player.saveConfig({})
      assert.equal(failedSave.ok, false)
      assert.equal(failedSave.error, 'HTTP 403')
    }

    // JSON with only a message keeps the HTTP status as the error code.
    globalThis.fetch = (async () => new Response(
      JSON.stringify({ ok: false, message: 'owner access required' }),
      { status: 403, headers: { 'content-type': 'application/json' } },
    )) as typeof fetch
    const messageOnly = await player.config()
    assert.equal(messageOnly.ok, false)
    assert.equal(messageOnly.error, 'HTTP 403')
    assert.equal(messageOnly.message, 'owner access required')
  } finally {
    globalThis.fetch = originalFetch
  }
})
