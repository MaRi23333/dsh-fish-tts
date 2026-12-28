/**
 * dsh-fish-tts — browser half.
 *
 * 1. A "朗读" entry in the assistant-message action strip
 *    (slot `conversation.chat.assistant-actions`), with opt-in auto-play of
 *    replies that arrived after this page loaded.
 * 2. An always-visible auto-read toggle in the composer tool row
 *    (slot `conversation.input.left`).
 * 3. A settings section (`settings.section`) showing model/voice/key status,
 *    a test clip, and the same auto-play toggle.
 *
 * Audio synthesis happens on the host through the plugin's own web routes;
 * the browser only fetches and plays the returned audio.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SlotCore, SlotMap } from '@deepseek-ai/dsh-client-ui-slots'
import type { MessageId } from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { FishTtsPlayer, getVolume, setVolume, getSpeed, setSpeed, speedSupported, REPL_EN, REPL_ZH, type TtsReplacements } from './tts.ts'
import { FishTtsActions, type FishTtsActionInjected } from './FishTtsActions.tsx'
import { FishTtsInputToggle, type FishTtsInputToggleInjected } from './FishTtsInputToggle.tsx'
import { FishTtsSettings, type FishTtsSettingsInjected } from './FishTtsSettings.tsx'
import { en, zh } from './locales.ts'
import { createAutoPlayPreference } from './preferences.ts'
import { registerSettingsNavIcon } from './nav-icon.ts'

const NS = 'fish-tts'

type SlotInjectionEffect = (() => void) | Iterable<() => void>

// The slots service is provided by DSH's client runtime; declare the slice the
// plugin consumes directly on Cordis Context so the client bundle has no
// dependency on the old runtime client entry.
declare module '@deepseek-ai/cordis' {
  interface Context {
    slots: {
      register: SlotCore['register']
      inject: (key: keyof SlotMap & string, callback: () => SlotInjectionEffect) => () => void
    }
  }
}

export const inject = ['slots', 'locale']

export function apply(ctx: Context): void {
  const player = new FishTtsPlayer()
  const loadTime = Date.now()
  // MessageId is branded; the set only ever holds ids read back from the owner.
  const played = new Set<string>() as Set<MessageId>

  // ── dictionaries (typed namespace declared in locales.ts) ────────────────
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'fish-tts: dictionaries')
  registerSettingsNavIcon(ctx)

  // ── auto-play preference (browser-local, shared across all UI surfaces) ──
  const preference = createAutoPlayPreference(() => window.localStorage)
  const autoPlayEnabled = preference.enabled
  const setAutoPlay = preference.set
  const subscribeAutoPlay = preference.subscribe

  // ── composer tool-row toggle ─────────────────────────────────────────────
  ctx.slots.inject('conversation.input.left', () => {
    const dispose = ctx.slots.register({
      name: 'conversation.input.left',
      id: NS,
      order: 30,
      locale: NS,
      inject: (): FishTtsInputToggleInjected => ({
        autoPlayEnabled,
        setAutoPlay,
        subscribeAutoPlay,
      }),
    }, FishTtsInputToggle)
    return dispose
  })

  // ── assistant-message action strip ───────────────────────────────────────
  const replacements = (): TtsReplacements =>
    ctx.locale.getLocale().active === 'zh' ? REPL_ZH : REPL_EN
  ctx.slots.inject('conversation.chat.assistant-actions', () => {
    const dispose = ctx.slots.register({
      name: 'conversation.chat.assistant-actions',
      id: NS,
      order: 20,
      locale: NS,
      inject: (): FishTtsActionInjected => ({
        play: (text, owner) => player.play(text, replacements(), owner),
        stop: owner => player.stopFor(owner),
        playingFor: owner => player.playingFor(owner),
        pendingFor: owner => player.pendingFor(owner),
        subscribePlayer: listener => player.subscribe(listener),
        autoPlayEnabled,
        loadTime,
        played,
      }),
    }, FishTtsActions)
    return () => {
      dispose()
      player.stop()
    }
  })

  // ── settings section (re-registered on locale change for the nav label) ──
  let disposeSection: (() => void) | null = null
  const mountSection = (): void => {
    if (disposeSection !== null) {
      disposeSection()
      disposeSection = null
    }
    const t = ctx.locale.bind(NS)
    const sample = ctx.locale.getLocale().active === 'zh'
      ? '你好，这是 Fish Audio 语音朗读测试。模型与音色均已按你的配置就绪。'
      : 'Hello, this is a Fish Audio read-aloud test. The configured model and voice are ready.'
    disposeSection = ctx.slots.register({
      name: 'settings.section',
      id: NS,
      order: 50,
      label: () => t('settings.label'),
      inject: (): FishTtsSettingsInjected => ({
        t,
        test: () => player.play(sample, replacements(), 'fish-tts:test'),
        playing: () => player.playingFor('fish-tts:test'),
        stopTest: () => player.stopFor('fish-tts:test'),
        subscribePlayer: listener => player.subscribe(listener),
        autoPlay: autoPlayEnabled,
        setAutoPlay,
        subscribeAutoPlay,
        volume: getVolume,
        setVolume,
        speed: getSpeed,
        setSpeed,
        speedSupported,
        config: () => player.config(),
        saveConfig: patch => player.saveConfig(patch),
        models: () => player.models(),
      }),
    }, FishTtsSettings)
  }

  ctx.slots.inject('settings.section', () => {
    mountSection()
    const onLocale = ctx.on('locale/change', () => { mountSection() })
    return () => {
      onLocale()
      if (disposeSection !== null) {
        disposeSection()
        disposeSection = null
      }
    }
  })

  ctx.effect(() => () => {
    player.stop()
  }, 'fish-tts: stop audio on unload')
}
