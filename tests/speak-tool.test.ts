/**
 * fish_tts_speak tool contract exercised against createSpeakTool with fake
 * deps: delivery handshake, rate-limit slot semantics (claim before
 * synthesis, release when nothing was sent), error-code mapping, the
 * no-absolute-path rule, and the opportunistic TTL sweep.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript'
import { createSpeakTool, DeliveryRegistry, RateLimiter, DEFAULT_SPEAK_SETTINGS, SPEAK_TOOL_NAME } from '../src/speak.ts'
import type { SpeakDelivery, SpeakSettings, SpeakSynthesisRequest, SpeakToolDeps } from '../src/speak.ts'

function freshOutDir(): string {
  return mkdtempSync(join(tmpdir(), 'fish-tts-speak-'))
}

interface Harness {
  deps: SpeakToolDeps
  tool: Record<string, unknown> & {
    execute: (args: unknown, exec?: { signal?: AbortSignal; agent?: unknown }) => Promise<Record<string, unknown>>
  }
  outDir: string
  deliveries: DeliveryRegistry
  synths: Array<SpeakSynthesisRequest>
  failSynth: (error: unknown) => void
  settings: SpeakSettings
}

function makeHarness(overrides: Partial<SpeakToolDeps> = {}): Harness {
  const outDir = freshOutDir()
  const settings: SpeakSettings = { ...DEFAULT_SPEAK_SETTINGS }
  const synths: Array<SpeakSynthesisRequest> = []
  let synthFailure: unknown = null
  const deliveries = new DeliveryRegistry()
  const deps: SpeakToolDeps = {
    settings: () => settings,
    defaultVoice: () => 'ref-default-voice',
    savedVoices: () => [{ id: 'ref-abc', name: '温柔旁白', note: '' }],
    hasApiKey: () => true,
    model: () => 's2.1-pro-free',
    synthesize: async (request: SpeakSynthesisRequest): Promise<Buffer> => {
      if (synthFailure !== null) throw synthFailure
      synths.push(request)
      return Buffer.from(`audio:${request.text}`)
    },
    deliveries,
    limiter: new RateLimiter(),
    outDir: () => outDir,
    log: () => {},
    ...overrides,
  }
  const tool = createSpeakTool(deps) as Harness['tool']
  return {
    deps,
    tool,
    outDir,
    deliveries,
    synths,
    failSynth: (error: unknown) => { synthFailure = error },
    settings,
  }
}

function errorWithStatus(status: number): Error {
  const error = new Error(`upstream ${status}`)
  ;(error as { status?: number }).status = status
  return error
}

test('delivery registration rejects invalid hooks before any synthesis', () => {
  const registry = new DeliveryRegistry()
  for (const invalid of [null, undefined, {}, { deliver: true }, { deliver: async () => {}, claims: true }]) {
    assert.throws(() => registry.register('test', invalid as unknown as SpeakDelivery), /invalid speech delivery registration/)
  }
  assert.throws(() => registry.register('', { deliver: async () => {} }), /invalid speech delivery registration/)
  assert.equal(registry.size, 0)
})

test('success logs omit session and channel identifiers', async () => {
  const logs: string[] = []
  const h = makeHarness({ log: (message) => logs.push(message) })
  h.deliveries.register('private-channel', { deliver: async () => {} })
  try {
    await h.tool.execute({ text: 'Hello' }, { agent: { session: { id: 'private-session' } } })
    assert.equal(logs.length, 1)
    assert.match(logs[0]!, /delivered=true/)
    assert.doesNotMatch(logs.join('\n'), /private-session|private-channel|session=|channel=/)
  } finally {
    rmSync(h.outDir, { recursive: true, force: true })
  }
})

test('happy path with a claiming channel: delivered, no absolute path in result, slot kept', async () => {
  const h = makeHarness()
  const sent: Array<{ audioPath: string; text: string; sessionId: string }> = []
  h.deliveries.register('qqbot', {
    claims: (sessionId) => sessionId === 'session-a',
    deliver: async (input) => { sent.push({ audioPath: input.audioPath, text: input.text, sessionId: input.sessionId }) },
  } satisfies SpeakDelivery)

  const result = await h.tool.execute({ text: '[soft] 晚安，做个好梦（小声）' }, { agent: { session: { id: 'session-a' } } })

  assert.equal(result.delivered, true)
  assert.equal(result.channel, 'qqbot')
  assert.equal(result.chars, '[soft] 晚安，做个好梦'.length, 'parenthetical asides are stripped before counting')
  assert.ok(!sent[0].text.includes('小声'), 'stage directions never reach the channel')
  assert.ok(result.fileName === undefined, 'delivered results must not leak the file name')
  const serialized = JSON.stringify(result)
  assert.ok(!serialized.includes(h.outDir), 'result must never contain the absolute out dir')
  assert.equal(sent.length, 1)
  assert.ok(sent[0].text.includes('[soft]'), 'the channel filters the exact synthesized text, tags intact')
  assert.ok(sent[0].audioPath.startsWith(h.outDir))
  assert.ok(!existsSync(sent[0].audioPath), 'a delivered file is freed immediately, not kept for the TTL')

  // The slot stays claimed after a successful send: an immediate retry is rate-limited.
  await assert.rejects(
    () => h.tool.execute({ text: '再来一条' }, { agent: { session: { id: 'session-a' } } }),
    /rate-limited/,
  )
  assert.equal(h.synths.length, 1, 'a rate-limited call must not synthesize')
  rmSync(h.outDir, { recursive: true, force: true })
})

test('no claiming channel: synthesized, kept on disk, delivered=false with file name only', async () => {
  const h = makeHarness()
  const result = await h.tool.execute({ text: '你好呀' }, { agent: { session: { id: 'web-session' } } })
  assert.equal(result.delivered, false)
  assert.ok(typeof result.fileName === 'string' && (result.fileName as string).startsWith('speak-'))
  assert.ok(!JSON.stringify(result).includes(h.outDir))
  assert.ok(existsSync(join(h.outDir, result.fileName as string)))
  rmSync(h.outDir, { recursive: true, force: true })
})

test('failed synthesis releases the slot, so a corrected retry is possible', async () => {
  const h = makeHarness()
  h.failSynth(errorWithStatus(0))
  await assert.rejects(() => h.tool.execute({ text: '第一条' }), /network/)
  h.failSynth(null)
  const result = await h.tool.execute({ text: '第二条' })
  assert.equal(result.delivered, false)
  assert.equal(h.synths.length, 1)
  rmSync(h.outDir, { recursive: true, force: true })
})

test('delivery rejection surfaces as voice-rejected and deletes the file', async () => {
  const h = makeHarness()
  h.deliveries.register('qqbot', {
    deliver: async () => { throw new Error('命中出站过滤') },
  })
  await assert.rejects(
    () => h.tool.execute({ text: '敏感内容' }),
    /voice-rejected.*命中出站过滤/s,
  )
  assert.equal(readdirSync(h.outDir).length, 0, 'a rejected voice must not leave the file behind')
  // Slot released: the next attempt synthesizes instead of being rate-limited.
  h.deliveries.register('qqbot', { deliver: async () => {} })
  const result = await h.tool.execute({ text: '换个说法' })
  assert.equal(result.delivered, true)
  rmSync(h.outDir, { recursive: true, force: true })
})

test('error codes: text-too-long, text-empty, disabled, perMinute=0, no key, no voice', async () => {
  const h = makeHarness()
  await assert.rejects(
    () => h.tool.execute({ text: 'x'.repeat(DEFAULT_SPEAK_SETTINGS.maxChars + 1) }),
    /text-too-long/,
  )
  await assert.rejects(() => h.tool.execute({ text: '```js\ncode()\n```' }), /text-empty/)
  await assert.rejects(() => h.tool.execute({ text: '' }), /must be a non-empty string/)

  h.settings.enabled = false
  await assert.rejects(() => h.tool.execute({ text: '你好' }), /disabled/)
  h.settings.enabled = true

  h.settings.perMinute = 0
  await assert.rejects(() => h.tool.execute({ text: '你好' }), /rate-limited.*0/s)
  h.settings.perMinute = 1

  const noKey = makeHarness({ hasApiKey: () => false })
  await assert.rejects(() => noKey.tool.execute({ text: '你好' }), /\(auth\)/)

  const noVoice = makeHarness({ defaultVoice: () => '' })
  await assert.rejects(() => noVoice.tool.execute({ text: '你好' }), /voice-not-configured/)
})

test('synthesis failures map by upstream status: 401 auth, 429 quota, other failed', async () => {
  for (const [status, code] of [[401, 'auth'], [403, 'auth'], [402, 'quota'], [429, 'quota'], [500, 'failed']] as const) {
    const h = makeHarness()
    h.failSynth(errorWithStatus(status))
    await assert.rejects(() => h.tool.execute({ text: '你好' }), new RegExp(`\\(${code}\\)`))
  }
})

test('a hung delivery hits the ceiling: voice-rejected, file kept for the TTL, slot released', async () => {
  const h = makeHarness({ deliverTimeoutMs: 30 })
  h.deliveries.register('qqbot', { deliver: () => new Promise<void>(() => {}) })
  await assert.rejects(() => h.tool.execute({ text: '你好' }), /voice-rejected.*delivery timed out/s)
  assert.equal(readdirSync(h.outDir).length, 1, 'a timed-out delivery may still complete channel-side; the file stays')
  // Slot released: the next call synthesizes instead of being rate-limited.
  h.deliveries.register('qqbot', { deliver: async () => {} })
  const result = await h.tool.execute({ text: '换个说法' })
  assert.equal(result.delivered, true)
  rmSync(h.outDir, { recursive: true, force: true })
})

function runDeliveryProcess(mode: 'hang' | 'resolve' | 'reject' | 'throw'): void {
  // Plain Node has no test runner or TS loader worker keeping a hung promise
  // alive. Feed the transpiled source over stdin without creating build files.
  const source = transpileModule(readFileSync(new URL('../src/speak.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022 },
  }).outputText
  const child = spawnSync(process.execPath, ['--input-type=module'], {
    encoding: 'utf8',
    timeout: 5_000,
    env: { ...process.env, NODE_OPTIONS: '' },
    input: `${source}
      import assert from 'node:assert/strict'
      import { mkdtempSync } from 'node:fs'
      import { tmpdir } from 'node:os'
      const mode = ${JSON.stringify(mode)}
      const outDir = mkdtempSync(join(tmpdir(), 'fish-tts-delivery-process-'))
      const deliveries = new DeliveryRegistry()
      deliveries.register('test', {
        deliver: mode === 'hang' ? () => new Promise(() => {})
          : mode === 'throw' ? () => { throw new Error('channel rejected') }
          : async () => { if (mode === 'reject') throw new Error('channel rejected') },
      })
      const limiter = new RateLimiter()
      const tool = createSpeakTool({
        settings: () => DEFAULT_SPEAK_SETTINGS,
        defaultVoice: () => 'test-voice',
        savedVoices: () => [],
        hasApiKey: () => true,
        model: () => 'test-model',
        synthesize: async () => Buffer.from('test-audio'),
        deliveries, limiter, outDir: () => outDir, log: () => {},
        ...(mode === 'hang' ? { deliverTimeoutMs: 30 } : {}),
      })
      async function run() {
        try {
          if (mode === 'resolve') {
            assert.equal((await tool.execute({ text: 'Hello' })).delivered, true)
          } else {
            await assert.rejects(() => tool.execute({ text: 'Hello' }),
              mode === 'hang' ? /voice-rejected.*delivery timed out/s : /voice-rejected.*channel rejected/s)
          }
          assert.equal(readdirSync(outDir).length, mode === 'hang' ? 1 : 0)
          assert.equal(limiter.tryAcquire('default', 60_000).ok, mode !== 'resolve')
        } finally {
          rmSync(outDir, { recursive: true, force: true })
        }
      }
      run().then(() => process.stdout.write('settled\\n'), error => {
        console.error(error)
        process.exitCode = 1
      })
    `,
  })
  assert.ifError(child.error)
  assert.equal(child.status, 0, child.stderr)
  assert.equal(child.stdout, 'settled\n', `delivery did not settle: ${child.stderr}`)
}

test('a hung delivery reaches its deadline with no other active handles', () => {
  runDeliveryProcess('hang')
})

test('settled deliveries exit without waiting for the default 20-second deadline', () => {
  for (const mode of ['resolve', 'reject', 'throw'] as const) runDeliveryProcess(mode)
})

test('absurdly large audio is rejected before touching the disk', async () => {
  const h = makeHarness()
  h.failSynth(null)
  // Swap the fake synth AFTER construction so it returns an oversized buffer.
  ;(h.deps as { synthesize: unknown }).synthesize = async () => Buffer.alloc(11 * 1024 * 1024)
  const tool = createSpeakTool(h.deps) as Harness['tool']
  await assert.rejects(() => tool.execute({ text: '你好' }), /over the .*-byte cap/)
  assert.equal(readdirSync(h.outDir).length, 0)
  rmSync(h.outDir, { recursive: true, force: true })
})

test('synthesis timeout surfaces its own code, not network', async () => {
  const h = makeHarness()
  const timeoutError = new Error('This operation was aborted')
  timeoutError.name = 'TimeoutError'
  h.failSynth(timeoutError)
  await assert.rejects(() => h.tool.execute({ text: '你好' }), /\(timeout\)/)
})

test('upstream error text is sanitized: bearer fragments redacted, length bounded', async () => {
  const h = makeHarness()
  h.failSynth(errorWithStatus(0))
  // Overwrite the failure with a leaky message.
  ;(h.deps as { synthesize: unknown }).synthesize = async () => {
    throw new Error('proxy page: Authorization: Bearer sk-leaky-key-value-123 <html>' + 'x'.repeat(500))
  }
  await assert.rejects(
    () => h.tool.execute({ text: '你好' }),
    (error: unknown) => {
      const message = (error as Error).message
      assert.ok(!message.includes('sk-leaky-key-value-123'), 'key material must be redacted')
      assert.ok(!message.includes('Authorization:'), 'authorization header must be redacted')
      assert.ok(message.length < 400, 'detail must be bounded')
      return true
    },
  )
})

test('channel error text with a local path is path-redacted before reaching the model', async () => {
  const h = makeHarness()
  h.deliveries.register('qqbot', {
    deliver: async () => { throw new Error(`ENOENT: open E:\\Users\\me\\out\\speak-x.mp3 missing at /home/qq/bot`) },
  })
  await assert.rejects(
    () => h.tool.execute({ text: '你好' }),
    (error: unknown) => {
      const message = (error as Error).message
      assert.ok(!message.includes('E:\\Users'), 'windows path must be redacted')
      assert.ok(!message.includes('/home/qq'), 'unix path must be redacted')
      return true
    },
  )
  rmSync(h.outDir, { recursive: true, force: true })
})

test('a wrapped abort message still maps to timeout, not network', async () => {
  // The shape synthesize() would produce if an abort were ever wrapped:
  // FishTtsError(status 0) carrying an abort message must NOT read as a
  // retryable network failure (glm-reviewer M1 regression guard).
  const h = makeHarness()
  h.failSynth(errorWithStatus(0))
  ;(h.deps as { synthesize: unknown }).synthesize = async () => {
    throw new Error('Fish TTS failed (network): This operation was aborted')
  }
  await assert.rejects(() => h.tool.execute({ text: '你好' }), /\(timeout\)/)
})

test('cancelled before delivery: nothing is sent and the slot is released', async () => {
  const h = makeHarness()
  const delivered: string[] = []
  h.deliveries.register('qqbot', { deliver: async (input) => { delivered.push(input.audioPath) } })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => h.tool.execute({ text: '晚安' }, { signal: controller.signal, agent: { session: { id: 's' } } }),
    /cancelled/,
  )
  assert.equal(delivered.length, 0)
  // Slot released → the next call is not rate-limited.
  const result = await h.tool.execute({ text: '晚安' }, { agent: { session: { id: 's' } } })
  assert.equal(result.delivered, true)
  rmSync(h.outDir, { recursive: true, force: true })
})

test('prosody rides on the synthesis request; explicit voice and format are honored', async () => {
  const h = makeHarness()
  await h.tool.execute({ text: '你好', voice: '温柔旁白', format: 'wav' })
  const request = h.synths[0]
  assert.equal(request.voice, 'ref-abc')
  assert.equal(request.format, 'wav')
  assert.equal(request.volumeDb, 0)
  assert.equal(request.loudness, true)
  rmSync(h.outDir, { recursive: true, force: true })
})

test('the render line is short data, never the spoken content', async () => {
  const h = makeHarness()
  const result = await h.tool.execute({ text: '这是一句很长很长的台词内容' })
  const render = (h.tool.output as { render: (args: unknown, value: unknown) => Array<{ type: string; text: string }> }).render
  const blocks = render(null, result)
  assert.equal(blocks.length, 1)
  assert.ok(!blocks[0].text.includes('很长很长的台词'), 'render must not echo the spoken content')
  assert.ok(!/已发送/.test(blocks[0].text), 'render must not narrate "voice sent"')
  rmSync(h.outDir, { recursive: true, force: true })
})

test('stale speak files are swept by the TTL cleanup after a call', async () => {
  const h = makeHarness()
  const stale = join(h.outDir, 'speak-stale.mp3')
  writeFileSync(stale, 'old')
  const yesterday = new Date(Date.now() - 25 * 60 * 60 * 1000)
  utimesSync(stale, yesterday, yesterday)
  await h.tool.execute({ text: '你好' })
  assert.ok(!existsSync(stale), 'files older than 24h must be removed')
  rmSync(h.outDir, { recursive: true, force: true })
})

test('a claims hook that throws counts as not claimed; the next channel still gets it', async () => {
  const h = makeHarness()
  const delivered: string[] = []
  h.deliveries.register('first', {
    claims: () => { throw new Error('claims exploded') },
    deliver: async (input) => { delivered.push(`first:${input.audioPath}`) },
  })
  h.deliveries.register('qqbot', {
    claims: () => true,
    deliver: async (input) => { delivered.push(`qqbot:${input.audioPath}`) },
  })
  const result = await h.tool.execute({ text: '你好' }, { agent: { session: { id: 's' } } })
  assert.equal(result.delivered, true)
  assert.equal(result.channel, 'qqbot')
  assert.equal(delivered.length, 1)
  assert.ok(delivered[0].startsWith('qqbot:'))
  rmSync(h.outDir, { recursive: true, force: true })
})

test('session id extraction prefers agent.session.id and falls back to agent.id', async () => {
  const nested = makeHarness()
  const direct = makeHarness()
  const fallback = makeHarness()
  const seenNested: string[] = []
  const seenDirect: string[] = []
  const seenFallback: string[] = []
  nested.deliveries.register('qqbot', {
    claims: (sessionId) => { seenNested.push(sessionId); return true },
    deliver: async () => {},
  })
  direct.deliveries.register('qqbot', {
    claims: (sessionId) => { seenDirect.push(sessionId); return true },
    deliver: async () => {},
  })
  fallback.deliveries.register('qqbot', {
    claims: (sessionId) => { seenFallback.push(sessionId); return true },
    deliver: async () => {},
  })
  try {
    await nested.tool.execute({ text: 'hello' }, { agent: { session: { id: 'nested-session' }, id: 'direct-session' } })
    assert.deepEqual(seenNested, ['nested-session'], 'agent.session.id wins when present')

    await direct.tool.execute({ text: 'hello' }, { agent: { id: 'direct-only' } })
    assert.deepEqual(seenDirect, ['direct-only'], 'agent.id is used on DSH 0.4 agents without a nested session id')

    await fallback.tool.execute({ text: 'hello' }, { agent: { session: { id: '' }, id: '' } })
    assert.deepEqual(seenFallback, ['default'], 'neither id falls back to the shared default bucket')
  } finally {
    rmSync(nested.outDir, { recursive: true, force: true })
    rmSync(direct.outDir, { recursive: true, force: true })
    rmSync(fallback.outDir, { recursive: true, force: true })
  }
})

test('tool name and registration-facing shape', () => {
  const h = makeHarness()
  assert.equal(h.tool.name, SPEAK_TOOL_NAME)
  // Declared worst case: 15 s synthesis budget + 20 s delivery ceiling.
  assert.equal(h.tool.timeoutMs, 40000)
  const output = h.tool.output as { schema: { required: string[] }; render: unknown }
  assert.deepEqual(output.schema.required.sort(), ['bytes', 'chars', 'delivered', 'format', 'mime'])
  assert.equal(typeof output.render, 'function')
})
