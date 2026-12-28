/**
 * The saved voice, manual voice draft, voice editor, and connection draft are independent.
 * Playback preferences are browser-local. API keys only travel in PUT bodies.
 */
import { useEffect, useId, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import type { InjectFace, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SavedVoice } from '../voices.ts'
import type { SpeakSettings } from '../speak.ts'
import type { FishTtsKey } from './locales.ts'
import type { TtsConfig } from './tts.ts'
import { SpeakerIcon } from './icons.tsx'
import { settingsCss } from './settingsStyles.ts'

export interface FishTtsSettingsInjected {
  t: (key: FishTtsKey) => string
  test: () => Promise<void>
  playing: () => boolean
  stopTest: () => void
  subscribePlayer: (listener: () => void) => () => void
  autoPlay: () => boolean
  setAutoPlay: (enabled: boolean) => void
  subscribeAutoPlay: (fn: () => void) => () => void
  volume: () => number
  setVolume: (value: number) => void
  speed: () => number
  setSpeed: (value: number) => void
  speedSupported: () => boolean
  config: () => Promise<TtsConfig>
  saveConfig: (patch: {
    model?: string
    voice?: string
    format?: string
    proxy?: string
    apiKey?: string
    clearKey?: boolean
    savedVoices?: SavedVoice[]
    speak?: Partial<SpeakSettings>
  }) => Promise<TtsConfig>
  models: () => Promise<string[]>
}

export type FishTtsSettingsProps =
  PropsRuntime<'settings.section'>
  & InjectFace<FishTtsSettingsInjected>

type ConnectionDraft = { model: string; proxy: string; apiKey: string }
type VoiceEditor = { mode: 'add' | 'edit'; id: string; name: string; note: string }
type VoiceErrors = Partial<Record<'id' | 'name' | 'note' | 'form', string>>
type Feedback = { message: string; error?: boolean } | null
type SaveAction = 'connection' | 'clearKey' | 'manualVoice' | 'switch' | 'voice' | 'remove' | 'speak'
type ButtonVariant = 'primary' | 'danger' | 'default'

const monoFont = 'Consolas, Menlo, Monaco, monospace'

function localizedFailure(
  t: FishTtsSettingsInjected['t'],
  result: { error?: string; message?: string },
  fallback: string,
): string {
  if (result.error === 'forbidden') return t('error.forbidden')
  return result.message ?? result.error ?? fallback
}

const colors = {
  text: 'var(--dsw-alias-label-primary, inherit)',
  secondary: 'var(--dsw-alias-label-secondary, #64748b)',
  border: 'var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.24))',
  borderInput: 'var(--dsw-alias-border-l3, rgba(128, 128, 128, 0.32))',
  divider: 'var(--dsw-alias-border-l2, rgba(128, 128, 128, 0.16))',
  error: 'var(--dsw-alias-state-error-primary, #dc2626)',
  success: 'var(--dsw-alias-state-success-primary, #16a34a)',
  primary: 'rgba(37, 99, 235, 0.95)',
}
const cardStyle: CSSProperties = {
  minWidth: 0,
  padding: '16px',
  border: `1px solid ${colors.border}`,
  borderRadius: '8px',
  background: 'transparent',
  display: 'flex',
  flexDirection: 'column',
  gap: '14px',
}
const sectionStyle: CSSProperties = { minWidth: 0, padding: '16px 0', borderBottom: `1px solid ${colors.divider}`, display: 'flex', flexDirection: 'column', gap: '14px' }
const stackStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 }
const actionsStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', minWidth: 0 }
const hintStyle: CSSProperties = { margin: 0, fontSize: '14px', lineHeight: 1.6, color: colors.secondary, overflowWrap: 'anywhere' }
const errorStyle: CSSProperties = { margin: 0, fontSize: '12px', lineHeight: 1.5, color: colors.error, overflowWrap: 'anywhere' }
const headingStyle: CSSProperties = { margin: 0, fontSize: '16px', lineHeight: 1.5, fontWeight: 600 }
const fieldStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: 0 }
const inputStyle: CSSProperties = {
  boxSizing: 'border-box',
  width: '100%',
  minWidth: 0,
  fontFamily: 'inherit',
  fontSize: '14px',
  lineHeight: 1.5,
  padding: '7px 10px',
  border: `1px solid ${colors.borderInput}`,
  borderRadius: '6px',
  background: 'var(--dsw-alias-bg-base, transparent)',
  color: 'inherit',
}
const monoInputStyle: CSSProperties = {
  ...inputStyle,
  fontFamily: monoFont,
}
const rangeStyle = (value: number, min: number, max: number): CSSProperties => ({
  accentColor: colors.primary,
  '--fish-range-progress': `${Math.max(0, Math.min(100, (value - min) / (max - min) * 100))}%`,
} as CSSProperties)
const buttonStyle = (disabled: boolean, variant: ButtonVariant | boolean = 'default'): CSSProperties => {
  const isPrimary = variant === true || variant === 'primary'
  const isDanger = variant === 'danger'
  return {
    boxSizing: 'border-box',
    maxWidth: '100%',
    minWidth: 0,
    minHeight: '36px',
    padding: isPrimary ? '4px 14px' : '4px 12px',
    fontFamily: 'inherit',
    fontSize: '14px',
    lineHeight: 1.5,
    border: isPrimary && !disabled
      ? '1px solid transparent'
      : isDanger
        ? '1px solid rgba(220, 38, 38, 0.55)'
        : `1px solid ${colors.borderInput}`,
    borderRadius: '6px',
    background: isPrimary && !disabled ? colors.primary : 'transparent',
    color: isPrimary && !disabled ? '#fff' : isDanger ? colors.error : 'inherit',
    cursor: disabled ? 'default' : 'pointer',
    opacity: disabled ? 0.45 : 1,
    overflowWrap: 'anywhere',
  }
}

const feedbackOkStyle: CSSProperties = {
  margin: 0,
  fontSize: '14px',
  lineHeight: 1.6,
  color: colors.text,
  overflowWrap: 'anywhere',
}
const feedbackErrorStyle: CSSProperties = {
  margin: 0,
  fontSize: '13px',
  lineHeight: 1.5,
  padding: '6px 10px',
  borderRadius: '6px',
  background: 'rgba(220, 38, 38, 0.12)',
  border: '1px solid rgba(220, 38, 38, 0.45)',
  color: 'inherit',
  overflowWrap: 'anywhere',
}

function FeedbackMessage({ feedback }: { feedback: Feedback }): React.ReactElement | null {
  if (feedback === null) return null
  return <p role={feedback.error ? 'alert' : 'status'} aria-live="polite" style={feedback.error ? feedbackErrorStyle : feedbackOkStyle}>{!feedback.error && <span aria-hidden="true" style={{ color: colors.success }}>✓ </span>}{feedback.message}</p>
}

export function FishTtsSettings(props: FishTtsSettingsProps): React.ReactElement {
  const { t, test, playing, stopTest, subscribePlayer, autoPlay, setAutoPlay, subscribeAutoPlay, volume, setVolume, speed, setSpeed, speedSupported, config, saveConfig, models } = props
  const ids = useId()
  const isTestPlaying = useSyncExternalStore(subscribePlayer, playing, () => false)
  const [savedConfig, setSavedConfig] = useState<TtsConfig | null>(null)
  const [manualVoiceDraft, setManualVoiceDraft] = useState('')
  const [manualVoiceFeedback, setManualVoiceFeedback] = useState<Feedback>(null)
  const [connectionDraft, setConnectionDraft] = useState<ConnectionDraft>({ model: '', proxy: '', apiKey: '' })
  const [connectionOpen, setConnectionOpen] = useState(false)
  const [connectionFeedback, setConnectionFeedback] = useState<Feedback>(null)
  const [voiceEditor, setVoiceEditor] = useState<VoiceEditor | null>(null)
  const [voiceErrors, setVoiceErrors] = useState<VoiceErrors>({})
  const [voiceFeedback, setVoiceFeedback] = useState<Feedback>(null)
  const [managementFeedback, setManagementFeedback] = useState<Feedback>(null)
  const [pendingRemoval, setPendingRemoval] = useState<string | null>(null)
  // Destructive "clear saved key" waits for an inline confirmation, exactly
  // like saved-voice removal.
  const [pendingKeyClear, setPendingKeyClear] = useState(false)
  const [modelOptions, setModelOptions] = useState<string[]>([])
  const [modelsError, setModelsError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [savingAction, setSavingAction] = useState<SaveAction | null>(null)
  const [enabled, setEnabled] = useState(autoPlay())
  const [vol, setVol] = useState(volume())
  const [spd, setSpd] = useState(speed())
  // Speech-tool drafts: numbers commit on blur/release so typing and slider
  // drags do not fire a PUT per keystroke.
  const [speakDraft, setSpeakDraft] = useState<SpeakSettings | null>(null)
  const [speakFeedback, setSpeakFeedback] = useState<Feedback>(null)
  const [testing, setTesting] = useState(false)
  const [testError, setTestError] = useState<string | null>(null)
  const persisted = useRef<TtsConfig | null>(null)
  const savingLock = useRef(false)
  const testingLock = useRef(false)
  const alive = useRef(true)
  const latestStopTest = useRef(stopTest)
  latestStopTest.current = stopTest
  const nameInput = useRef<HTMLInputElement>(null)
  const keyInput = useRef<HTMLInputElement>(null)
  const connectionDetails = useRef<HTMLDetailsElement>(null)
  const focusKey = useRef(false)
  const speedOk = speedSupported()

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      latestStopTest.current()
    }
  }, [])
  useEffect(() => subscribeAutoPlay(() => {
    if (alive.current) setEnabled(autoPlay())
  }), [subscribeAutoPlay, autoPlay])
  useEffect(() => {
    if (connectionOpen && focusKey.current) {
      focusKey.current = false
      keyInput.current?.focus()
    }
  }, [connectionOpen])

  useEffect(() => {
    let cancelled = false
    persisted.current = null
    setSavedConfig(null)
    setLoading(true)
    setLoadError(null)
    void (async () => {
      try {
        const result = await config()
        if (cancelled || !alive.current) return
        if (!result.ok) {
          setLoadError(localizedFailure(t, result, t('settings.loadFailed')))
          return
        }
        persisted.current = result
        setSavedConfig(result)
        setSpeakDraft(result.speak)
        setManualVoiceDraft(result.voice)
        setConnectionDraft({ model: result.model, proxy: result.proxy, apiKey: '' })
        setConnectionOpen(!result.keyConfigured)
      } catch (error) {
        if (!cancelled && alive.current) setLoadError(error instanceof Error ? error.message : t('settings.loadFailed'))
      } finally {
        if (!cancelled && alive.current) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [config, loadAttempt])

  useEffect(() => {
    let cancelled = false
    setModelsError(false)
    void (async () => {
      try {
        const ids = await models()
        if (cancelled || !alive.current) return
        setModelOptions(ids)
        setModelsError(ids.length === 0)
      } catch {
        if (!cancelled && alive.current) setModelsError(true)
      }
    })()
    return () => { cancelled = true }
  }, [models, loadAttempt])

  const savedVoices = savedConfig?.savedVoices ?? []
  const activeVoice = savedConfig?.voice.trim() ?? ''
  const currentVoice = savedVoices.find(entry => entry.id === activeVoice)
  const keyConfigured = savedConfig?.keyConfigured === true
  const manualVoiceDirty = savedConfig !== null && manualVoiceDraft.trim() !== activeVoice
  const connectionDirty = savedConfig !== null && (
    connectionDraft.model !== savedConfig.model
    || connectionDraft.proxy !== savedConfig.proxy
    || connectionDraft.apiKey.trim() !== ''
  )
  const fieldsDisabled = savedConfig === null || loading || savingAction !== null || testing
  const canStopTest = isTestPlaying || testing
  // Stopping never depends on an unsaved voice, connection draft, or load.
  const testDisabled = !canStopTest && (fieldsDisabled || manualVoiceDirty || activeVoice === '' || !keyConfigured)
  const duplicateVoice = voiceEditor?.mode === 'add'
    ? savedVoices.find(entry => entry.id === voiceEditor.id.trim())
    : undefined
  const canWrite = (): boolean => alive.current && persisted.current !== null && !savingLock.current && !testingLock.current

  // A synchronous lock covers every host mutation. A successful write updates
  // only the saved snapshot; callers decide whether to sync their own draft.
  const persistPatch = async (
    patch: Parameters<FishTtsSettingsInjected['saveConfig']>[0],
    action: SaveAction,
    fail: (message: string) => void,
  ): Promise<TtsConfig | null> => {
    if (!canWrite()) return null
    savingLock.current = true
    setSavingAction(action)
    try {
      const result = await saveConfig(patch)
      if (!alive.current) return null
      if (!result.ok) {
        fail(localizedFailure(t, result, t('settings.saveFailed')))
        return null
      }
      persisted.current = result
      setSavedConfig(result)
      return result
    } catch (error) {
      if (alive.current) fail(error instanceof Error ? error.message : t('settings.saveFailed'))
      return null
    } finally {
      savingLock.current = false
      if (alive.current) setSavingAction(null)
    }
  }

  const editConnection = (field: keyof ConnectionDraft, value: string): void => {
    setConnectionDraft(draft => ({ ...draft, [field]: value }))
    setConnectionFeedback(null)
  }
  const openConnection = (shouldFocusKey: boolean): void => {
    if (shouldFocusKey && connectionOpen) keyInput.current?.focus()
    else focusKey.current = shouldFocusKey
    setConnectionOpen(true)
    connectionDetails.current?.scrollIntoView({ block: 'start' })
  }
  const onSaveConnection = async (): Promise<void> => {
    if (!canWrite()) return
    setConnectionFeedback(null)
    const patch: Parameters<FishTtsSettingsInjected['saveConfig']>[0] = {
      model: connectionDraft.model,
      proxy: connectionDraft.proxy,
    }
    if (connectionDraft.apiKey.trim() !== '') patch.apiKey = connectionDraft.apiKey.trim()
    const result = await persistPatch(patch, 'connection', message => setConnectionFeedback({ message, error: true }))
    if (result === null || !alive.current) return
    setConnectionDraft({ model: result.model, proxy: result.proxy, apiKey: '' })
    setConnectionFeedback({ message: t('settings.connection.saved') })
  }
  const onClearKey = async (): Promise<void> => {
    if (!canWrite() || persisted.current?.hasStoredKey !== true) return
    setConnectionFeedback(null)
    const result = await persistPatch({ clearKey: true }, 'clearKey', message => setConnectionFeedback({ message, error: true }))
    if (result === null || !alive.current) return
    setPendingKeyClear(false)
    setConnectionFeedback({ message: t(result.keyConfigured ? 'settings.connection.keyClearedEnv' : 'settings.connection.keyCleared') })
    if (!result.keyConfigured) setConnectionOpen(true)
  }
  const onApplyManualVoice = async (): Promise<void> => {
    const current = persisted.current
    const voice = manualVoiceDraft.trim()
    if (!canWrite() || current === null || voice === current.voice.trim()) return
    setManualVoiceFeedback(null)
    if (manualVoiceDraft.length > 256) {
      setManualVoiceFeedback({ message: t('settings.voices.idTooLong'), error: true })
      return
    }
    setVoiceFeedback(null)
    setTestError(null)
    const result = await persistPatch({ voice }, 'manualVoice', message => setManualVoiceFeedback({ message, error: true }))
    if (result === null || !alive.current) return
    setManualVoiceDraft(result.voice)
    setManualVoiceFeedback({ message: t(result.voice.trim() === '' ? 'settings.voice.cleared' : 'settings.voice.applied') })
  }
  const onSelectVoice = async (id: string): Promise<void> => {
    const current = persisted.current
    if (!canWrite() || id === '' || !current?.savedVoices.some(entry => entry.id === id)) return
    setManualVoiceFeedback(null)
    setVoiceFeedback(null)
    setManagementFeedback(null)
    setTestError(null)
    if (id === current.voice.trim()) {
      setManualVoiceDraft(current.voice)
      return
    }
    const result = await persistPatch({ voice: id }, 'switch', message => setVoiceFeedback({ message, error: true }))
    if (result === null || !alive.current) return
    setManualVoiceDraft(result.voice)
    const name = result.savedVoices.find(entry => entry.id === result.voice.trim())?.name ?? result.voice.trim()
    setVoiceFeedback({ message: `${t('settings.voices.switched')}${name}` })
  }

  const openVoiceEditor = (editor: VoiceEditor): void => {
    if (fieldsDisabled) return
    if (voiceEditor !== null) {
      setVoiceErrors(errors => ({ ...errors, form: t('settings.voices.finishEdit') }))
      nameInput.current?.focus()
      return
    }
    setVoiceFeedback(null)
    setManagementFeedback(null)
    setVoiceErrors({})
    setVoiceEditor(editor)
  }
  const openAddVoice = (id = ''): void => openVoiceEditor({ mode: 'add', id, name: '', note: '' })
  const openEditVoice = (entry: SavedVoice): void => openVoiceEditor({ mode: 'edit', ...entry })
  const updateVoiceEditor = (field: 'id' | 'name' | 'note', value: string): void => {
    setVoiceEditor(editor => editor === null || (field === 'id' && editor.mode === 'edit') ? editor : { ...editor, [field]: value })
    setVoiceErrors(errors => ({ ...errors, [field]: undefined, form: undefined }))
  }
  const cancelVoiceEditor = (): void => {
    setVoiceEditor(null)
    setVoiceErrors({})
  }
  const onSaveVoice = async (): Promise<void> => {
    const current = persisted.current
    if (!canWrite() || voiceEditor === null || current === null) return
    const { mode } = voiceEditor
    const id = voiceEditor.id.trim()
    const name = voiceEditor.name.trim()
    const note = voiceEditor.note.trim()
    const errors: VoiceErrors = {}
    if (id === '') errors.id = t('settings.voices.idRequired')
    else if (voiceEditor.id.length > 256) errors.id = t('settings.voices.idTooLong')
    if (name === '') errors.name = t('settings.voices.nameRequired')
    else if (voiceEditor.name.length > 80) errors.name = t('settings.voices.nameTooLong')
    if (voiceEditor.note.length > 500) errors.note = t('settings.voices.noteTooLong')
    const existing = current.savedVoices.find(entry => entry.id === id)
    if (mode === 'add' && existing !== undefined) errors.id = t('settings.voices.duplicate')
    if (mode === 'add' && current.savedVoices.length >= 100) errors.form = t('settings.voices.limit')
    if (mode === 'edit' && existing === undefined) errors.form = t('settings.voices.noLongerSaved')
    setVoiceErrors(errors)
    if (Object.keys(errors).length !== 0) return
    const entry = { id, name, note }
    const next = mode === 'add'
      ? [...current.savedVoices, entry]
      : current.savedVoices.map(item => item.id === id ? entry : item)
    const patch = mode === 'add' ? { voice: id, savedVoices: next } : { savedVoices: next }
    const result = await persistPatch(patch, 'voice', message => setVoiceErrors({ form: message }))
    if (result === null || !alive.current) return
    setVoiceEditor(null)
    setVoiceErrors({})
    setVoiceFeedback({ message: `${t(mode === 'add' ? 'settings.voices.added' : 'settings.voices.edited')}${name}` })
    if (mode === 'add') {
      setManualVoiceDraft(result.voice)
      setManualVoiceFeedback(null)
      setTestError(null)
    }
  }

  const requestRemoval = (entry: SavedVoice): void => {
    if (fieldsDisabled) return
    if (voiceEditor?.mode === 'edit' && voiceEditor.id === entry.id) {
      setVoiceErrors(errors => ({ ...errors, form: t('settings.voices.finishEdit') }))
      nameInput.current?.focus()
      return
    }
    setVoiceFeedback(null)
    setManagementFeedback(null)
    setPendingRemoval(entry.id)
  }
  const onRemoveVoice = async (): Promise<void> => {
    const current = persisted.current
    const id = pendingRemoval
    if (!canWrite() || id === null || current === null) return
    if (voiceEditor?.mode === 'edit' && voiceEditor.id === id) {
      setVoiceErrors(errors => ({ ...errors, form: t('settings.voices.finishEdit') }))
      nameInput.current?.focus()
      return
    }
    const name = current.savedVoices.find(entry => entry.id === id)?.name
    if (name === undefined) return
    const result = await persistPatch({ savedVoices: current.savedVoices.filter(entry => entry.id !== id) }, 'remove', message => setManagementFeedback({ message, error: true }))
    if (result === null || !alive.current) return
    setPendingRemoval(null)
    setManagementFeedback({ message: `${t('settings.voices.removed')}${name}` })
  }

  const onTest = async (): Promise<void> => {
    if (playing() || testingLock.current) {
      stopTest()
      return
    }
    const current = persisted.current
    if (current === null || savingLock.current || manualVoiceDraft.trim() !== current.voice.trim() || current.voice.trim() === '' || !current.keyConfigured) return
    testingLock.current = true
    setTesting(true)
    setTestError(null)
    try {
      // The player uses the saved host configuration. No draft is saved.
      await test()
    } catch (error) {
      if (alive.current) {
        const code = error instanceof Error ? (error as Error & { code?: string }).code : undefined
        setTestError(code === 'forbidden' ? t('error.forbidden') : error instanceof Error ? error.message : t('settings.test.failed'))
      }
    } finally {
      testingLock.current = false
      if (alive.current) setTesting(false)
    }
  }

  // ── speech tool (fish_tts_speak) ─────────────────────────────────────────
  const saveSpeak = async (patch: Partial<SpeakSettings>): Promise<void> => {
    const current = persisted.current
    if (!canWrite() || current === null) return
    setSpeakFeedback(null)
    const result = await persistPatch({ speak: { ...current.speak, ...patch } }, 'speak', message => setSpeakFeedback({ message, error: true }))
    if (result === null || !alive.current) return
    setSpeakDraft(result.speak)
    setSpeakFeedback({ message: t('settings.speak.saved') })
  }
  const editSpeakDraft = (patch: Partial<SpeakSettings>): void => {
    setSpeakDraft(draft => draft === null ? draft : { ...draft, ...patch })
    setSpeakFeedback(null)
  }
  const commitSpeakNumber = (field: 'maxChars' | 'perMinute', raw: string): void => {
    const current = persisted.current
    if (current === null) return
    const value = Number(raw.trim())
    const valid = Number.isInteger(value) && (field === 'maxChars'
      ? value >= 50 && value <= 1000
      : value >= 0 && value <= 30)
    if (!valid) {
      editSpeakDraft(field === 'maxChars' ? { maxChars: current.speak.maxChars } : { perMinute: current.speak.perMinute })
      setSpeakFeedback({ message: `${t(field === 'maxChars' ? 'settings.speak.maxChars' : 'settings.speak.perMinute')} — ${t('settings.speak.invalid')}`, error: true })
      return
    }
    void saveSpeak(field === 'maxChars' ? { maxChars: value } : { perMinute: value })
  }
  // The slider only writes on release (pointer/keyboard), not per drag tick.
  const commitSpeakVolume = (): void => {
    const current = persisted.current
    if (current === null || speakDraft === null || speakDraft.volumeDb === current.speak.volumeDb) return
    void saveSpeak({ volumeDb: speakDraft.volumeDb })
  }

  return (
    <div className="fish-tts-settings" style={{ display: 'flex', flexDirection: 'column', maxWidth: '860px', minWidth: 0, fontSize: '14px', lineHeight: 1.6, color: colors.text }}>
      <style>{settingsCss}</style>
      <header style={{ display: 'flex', flexDirection: 'column', marginBottom: '18px', gap: '4px', minWidth: 0 }}>
        <h2 style={{ ...headingStyle, fontSize: '18px', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <SpeakerIcon playing={isTestPlaying} />
          <span>{t('settings.title')}</span>
        </h2>
      </header>

      {loading && <p role="status" aria-live="polite" style={hintStyle}>{t('settings.loading')}</p>}
      {loadError !== null && (
        <div style={actionsStyle}>
          <p role="alert" style={feedbackErrorStyle}>{t('settings.loadFailed')}: {loadError}</p>
          <button type="button" disabled={loading} onClick={() => setLoadAttempt(value => value + 1)} style={buttonStyle(loading)}>{t('settings.retry')}</button>
        </div>
      )}
      {savedConfig !== null && !keyConfigured && (
        <div role="status" style={{ ...actionsStyle, marginBottom: '12px', padding: '10px 12px', borderRadius: '6px', border: '1px solid rgba(217, 119, 6, 0.45)', background: 'rgba(217, 119, 6, 0.12)' }}>
          <p style={{ ...hintStyle, flex: '1 1 240px', color: 'inherit' }}>{t('settings.connection.firstStep')}</p>
          <button type="button" onClick={() => openConnection(true)} style={buttonStyle(false, 'primary')}>{t('settings.connection.configure')}</button>
        </div>
      )}

      <section aria-labelledby={`${ids}-voice-title`} style={cardStyle}>
        <div className="fish-tts-voice-heading">
          <h3 id={`${ids}-voice-title`} style={headingStyle}>{t('settings.voices.section')}</h3>
          {(activeVoice !== '' || canStopTest) && <button type="button" disabled={testDisabled} onClick={() => { void onTest() }} style={buttonStyle(testDisabled, keyConfigured || canStopTest)}>{t(canStopTest ? 'settings.test.stop' : 'settings.test')}</button>}
        </div>
        <div style={fieldStyle}>
          <label htmlFor={`${ids}-manual-id`}>{t('settings.voice')}</label>
          <div className="fish-tts-id-controls">
            <input id={`${ids}-manual-id`} value={manualVoiceDraft} maxLength={256} disabled={fieldsDisabled} onChange={event => { setManualVoiceDraft(event.target.value); setManualVoiceFeedback(null); setTestError(null) }} onKeyDown={event => { if (event.key === 'Enter' && manualVoiceDirty && !fieldsDisabled) void onApplyManualVoice() }} placeholder={t('settings.voice.placeholder')} style={monoInputStyle} />
            <button type="button" disabled={fieldsDisabled || !manualVoiceDirty} onClick={() => { void onApplyManualVoice() }} style={buttonStyle(fieldsDisabled || !manualVoiceDirty, 'primary')}>{t(savingAction === 'manualVoice' ? 'settings.saving' : manualVoiceDraft.trim() === '' && activeVoice !== '' ? 'settings.voice.clear' : 'settings.voice.apply')}</button>
          </div>
          <FeedbackMessage feedback={manualVoiceFeedback} />
        </div>
        {savedVoices.length > 0 && (
          <div style={fieldStyle}>
            <div style={{ ...actionsStyle, justifyContent: 'space-between' }}>
              <label htmlFor={`${ids}-switch`}>{t('settings.voices')}</label>
              {currentVoice !== undefined && <button type="button" className="fish-tts-quiet-button" disabled={fieldsDisabled} onClick={() => openEditVoice(currentVoice)} style={buttonStyle(fieldsDisabled)}>{t('settings.voices.editCurrent')}</button>}
            </div>
            <select id={`${ids}-switch`} value={currentVoice?.id ?? ''} disabled={fieldsDisabled} onChange={event => { void onSelectVoice(event.target.value) }} style={inputStyle}>
              <option value="" disabled>{t('settings.voices.choose')}</option>
              {savedVoices.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
            {currentVoice?.note && <p style={{ ...hintStyle, whiteSpace: 'pre-wrap' }}>{currentVoice.note}</p>}
          </div>
        )}
        {manualVoiceDirty && <p role="status" style={{ margin: 0, overflowWrap: 'anywhere' }}>{t('settings.voice.unapplied')}</p>}
        {testing && !isTestPlaying && <p role="status" aria-live="polite" style={hintStyle}>{t('settings.test.playing')}</p>}
        {connectionDirty && activeVoice !== '' && (
          <div style={actionsStyle}>
            <p style={{ ...hintStyle, flex: '1 1 200px' }}>{t('settings.test.savedConnection')}</p>
            <button type="button" onClick={() => openConnection(false)} style={buttonStyle(false)}>{t('settings.connection.review')}</button>
          </div>
        )}
        {testError !== null && <p role="alert" style={feedbackErrorStyle}>{t('settings.test.failed')}: {testError}</p>}
        <FeedbackMessage feedback={voiceFeedback} />

        {voiceEditor !== null && (
          <form noValidate aria-labelledby={`${ids}-editor-title`} onSubmit={event => { event.preventDefault(); void onSaveVoice() }} style={{ ...stackStyle, gap: '10px', marginTop: '4px', padding: '12px', borderRadius: '8px', border: `1px solid ${colors.border}`, background: 'transparent' }}>
            <h4 id={`${ids}-editor-title`} style={headingStyle}>{t(voiceEditor.mode === 'add' ? 'settings.voices.add' : 'settings.voices.editTitle')}</h4>
            <div style={fieldStyle}>
              <label htmlFor={`${ids}-name`}>{t('settings.voices.name')}</label>
              <input id={`${ids}-name`} ref={nameInput} autoFocus value={voiceEditor.name} required aria-required="true" aria-invalid={!!voiceErrors.name} aria-describedby={voiceErrors.name ? `${ids}-name-error` : undefined} maxLength={80} disabled={fieldsDisabled} onChange={event => updateVoiceEditor('name', event.target.value)} placeholder={t('settings.voices.name.placeholder')} style={inputStyle} />
              {voiceErrors.name && <p id={`${ids}-name-error`} role="alert" style={errorStyle}>{voiceErrors.name}</p>}
            </div>
            <div style={fieldStyle}>
              <label htmlFor={`${ids}-id`}>{t('settings.voice.required')}</label>
              <input id={`${ids}-id`} value={voiceEditor.id} required aria-required="true" aria-invalid={!!voiceErrors.id || duplicateVoice !== undefined} aria-describedby={voiceErrors.id || duplicateVoice ? `${ids}-id-error` : undefined} readOnly={voiceEditor.mode === 'edit'} maxLength={256} disabled={fieldsDisabled} onChange={event => updateVoiceEditor('id', event.target.value)} placeholder={t('settings.voice.placeholder')} title={t(voiceEditor.mode === 'edit' ? 'settings.voices.idReadOnly' : 'settings.voice.hint')} style={monoInputStyle} />
              {(voiceErrors.id || duplicateVoice) && <p id={`${ids}-id-error`} role="alert" style={errorStyle}>{voiceErrors.id ?? t('settings.voices.duplicate')}</p>}
            </div>
            <div style={fieldStyle}>
              <label htmlFor={`${ids}-note`}>{t('settings.voices.note')}</label>
              <textarea id={`${ids}-note`} value={voiceEditor.note} maxLength={500} rows={3} disabled={fieldsDisabled} aria-invalid={!!voiceErrors.note} aria-describedby={voiceErrors.note ? `${ids}-note-error` : undefined} onChange={event => updateVoiceEditor('note', event.target.value)} placeholder={t('settings.voices.note.placeholder')} style={{ ...inputStyle, resize: 'vertical' }} />
              {voiceErrors.note && <p id={`${ids}-note-error`} role="alert" style={errorStyle}>{voiceErrors.note}</p>}
            </div>
            {voiceErrors.form && <p role="alert" style={errorStyle}>{voiceErrors.form}</p>}
            <div style={actionsStyle}>
              <button type="submit" disabled={fieldsDisabled} style={buttonStyle(fieldsDisabled, 'primary')}>{t(savingAction === 'voice' ? 'settings.saving' : voiceEditor.mode === 'add' ? 'settings.voices.save' : 'settings.voices.saveEdit')}</button>
              <button type="button" disabled={savingAction === 'voice'} onClick={cancelVoiceEditor} style={buttonStyle(savingAction === 'voice')}>{t('settings.cancel')}</button>
            </div>
          </form>
        )}

        <div className="fish-tts-voice-tools" style={{ ...actionsStyle, ...(savedVoices.length > 0 ? { borderTop: `1px solid ${colors.divider}`, paddingTop: '10px' } : {}) }}>
          <button type="button" className="fish-tts-quiet-button" disabled={fieldsDisabled} onClick={() => openAddVoice(currentVoice === undefined ? activeVoice : '')} style={buttonStyle(fieldsDisabled)}>
            {t(activeVoice !== '' && currentVoice === undefined ? 'settings.voices.nameCurrent' : 'settings.voices.add')}
          </button>
          {savedVoices.length > 0 && <details style={{ flex: '1 1 180px', minWidth: 0 }}>
            <summary style={{ cursor: 'pointer', fontWeight: 500, justifyContent: 'flex-end' }}>{t('settings.voices.manage')}{savedVoices.length > 0 ? ` (${savedVoices.length})` : ''}</summary>
            <div style={{ ...stackStyle, marginTop: '10px' }}>
              {savedVoices.map(entry => (
                <div key={entry.id} style={{ ...stackStyle, gap: '8px', padding: '10px 0', borderBottom: `1px solid ${colors.divider}` }}>
                  <div style={{ ...actionsStyle, justifyContent: 'space-between' }}>
                    <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                      <p style={{ margin: 0, fontWeight: 500, overflowWrap: 'anywhere' }}>{entry.name}{entry.id === activeVoice && <span style={{ ...hintStyle, marginLeft: '8px' }}>{t('settings.voices.inUse')}</span>}</p>
                      {entry.note && <p title={entry.note} style={{ margin: 0, whiteSpace: 'pre-line', overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{entry.note}</p>}
                    </div>
                    <div style={actionsStyle}>
                      <button type="button" disabled={fieldsDisabled || (entry.id === activeVoice && !manualVoiceDirty)} aria-label={`${t('settings.voices.use')} ${entry.name}`} onClick={() => { void onSelectVoice(entry.id) }} style={buttonStyle(fieldsDisabled || (entry.id === activeVoice && !manualVoiceDirty))}>{t('settings.voices.use')}</button>
                      <button type="button" disabled={fieldsDisabled} aria-label={`${t('settings.voices.edit')} ${entry.name}`} onClick={() => openEditVoice(entry)} style={buttonStyle(fieldsDisabled)}>{t('settings.voices.edit')}</button>
                      <button type="button" disabled={fieldsDisabled} aria-label={`${t('settings.voices.remove')} ${entry.name}`} onClick={() => requestRemoval(entry)} style={buttonStyle(fieldsDisabled)}>{t('settings.voices.remove')}</button>
                    </div>
                  </div>
                  {pendingRemoval === entry.id && (
                    <div style={{ ...stackStyle, gap: '6px', padding: '10px 12px', borderRadius: '6px', border: '1px solid rgba(220, 38, 38, 0.45)', background: 'rgba(220, 38, 38, 0.06)' }}>
                      <p style={{ margin: 0, overflowWrap: 'anywhere' }}>{t('settings.voices.confirmRemove')} “{entry.name}”?</p>
                      <p style={hintStyle}>{t('settings.voices.removeHint')}</p>
                      <div style={actionsStyle}>
                        <button type="button" disabled={fieldsDisabled} onClick={() => { void onRemoveVoice() }} style={buttonStyle(fieldsDisabled, 'danger')}>{t('settings.voices.confirm')}</button>
                        <button type="button" disabled={savingAction === 'remove'} onClick={() => setPendingRemoval(null)} style={buttonStyle(savingAction === 'remove')}>{t('settings.cancel')}</button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
              {activeVoice !== '' && currentVoice === undefined && <button type="button" disabled={fieldsDisabled} onClick={() => openAddVoice()} style={{ ...buttonStyle(fieldsDisabled), alignSelf: 'flex-start' }}>{t('settings.voices.addOther')}</button>}
            </div>
          </details>}
        </div>
        <FeedbackMessage feedback={managementFeedback} />
      </section>

      <section aria-label={t('settings.connection.title')} style={sectionStyle}>
        <details ref={connectionDetails} open={connectionOpen} onToggle={event => setConnectionOpen(event.currentTarget.open)}>
          <summary style={{ cursor: 'pointer', overflowWrap: 'anywhere' }}>
            <span className="fish-tts-summary-label" style={headingStyle}>{t('settings.connection.title')}</span>
            <span className="fish-tts-summary-state">{connectionDirty ? t('settings.connection.unsaved') : savedConfig !== null ? t(keyConfigured ? 'settings.status.keyOk' : 'settings.status.keyMissing') : ''}</span>
          </summary>
          <div style={{ ...stackStyle, gap: '16px', marginTop: '16px' }}>
            <div style={fieldStyle}>
              <label htmlFor={`${ids}-key`}>{t('settings.apiKey')}</label>
              <input id={`${ids}-key`} ref={keyInput} type="password" value={connectionDraft.apiKey} disabled={fieldsDisabled} onChange={event => editConnection('apiKey', event.target.value)} placeholder={keyConfigured ? t('settings.apiKey.placeholder') : t('settings.apiKey.newPlaceholder')} autoComplete="off" style={monoInputStyle} />
              {savedConfig?.hasStoredKey && <button type="button" disabled={fieldsDisabled} onClick={() => setPendingKeyClear(true)} style={{ ...buttonStyle(fieldsDisabled, 'danger'), alignSelf: 'flex-start' }}>{t('settings.apiKey.clear')}</button>}
              {pendingKeyClear && (
                <div style={{ ...stackStyle, gap: '6px', padding: '10px 12px', borderRadius: '6px', border: '1px solid rgba(220, 38, 38, 0.45)', background: 'rgba(220, 38, 38, 0.06)' }}>
                  <p style={{ margin: 0, overflowWrap: 'anywhere' }}>{t('settings.apiKey.clearConfirm')}</p>
                  <div style={actionsStyle}>
                    <button type="button" disabled={fieldsDisabled} onClick={() => { void onClearKey() }} style={buttonStyle(fieldsDisabled, 'danger')}>{t('settings.apiKey.clearYes')}</button>
                    <button type="button" disabled={savingAction === 'clearKey'} onClick={() => setPendingKeyClear(false)} style={buttonStyle(savingAction === 'clearKey')}>{t('settings.cancel')}</button>
                  </div>
                </div>
              )}
            </div>
            <div style={fieldStyle}>
              <label htmlFor={`${ids}-model`}>{t('settings.model')}</label>
              <input id={`${ids}-model`} list={`${ids}-models`} value={connectionDraft.model} disabled={fieldsDisabled} onChange={event => editConnection('model', event.target.value)} placeholder="s2.1-pro-free" style={monoInputStyle} />
              <datalist id={`${ids}-models`}>{modelOptions.map(id => <option key={id} value={id} />)}</datalist>
              {modelsError && <p role="status" style={errorStyle}>{t('settings.modelsFailed')}</p>}
            </div>
            <div style={fieldStyle}>
              <label htmlFor={`${ids}-proxy`}>{t('settings.proxy')}</label>
              <input id={`${ids}-proxy`} value={connectionDraft.proxy} disabled={fieldsDisabled} onChange={event => editConnection('proxy', event.target.value)} placeholder={t('settings.proxy.placeholder')} style={monoInputStyle} />
            </div>
            <div style={actionsStyle}>
              <button type="button" disabled={fieldsDisabled || !connectionDirty} onClick={() => { void onSaveConnection() }} style={buttonStyle(fieldsDisabled || !connectionDirty, 'primary')}>{t(savingAction === 'connection' ? 'settings.saving' : 'settings.connection.save')}</button>
            </div>
            <FeedbackMessage feedback={connectionFeedback} />
          </div>
        </details>
      </section>

      <section aria-labelledby={`${ids}-preferences`} style={sectionStyle}>
        <div style={{ ...actionsStyle, justifyContent: 'space-between' }}>
          <h3 id={`${ids}-preferences`} style={headingStyle}>{t('settings.preferences.title')}</h3>
          <span style={hintStyle}>{t('settings.preferences.noSave')}</span>
        </div>
        <div style={fieldStyle}>
          <div title={t('settings.autoplay.hint')} style={{ ...actionsStyle, justifyContent: 'space-between' }}>
            <label htmlFor={`${ids}-autoplay`}>{t('settings.autoplay')}</label>
            <input id={`${ids}-autoplay`} type="checkbox" checked={enabled} aria-describedby={`${ids}-autoplay-description`} onChange={() => { const next = !enabled; setEnabled(next); setAutoPlay(next) }} style={{ width: '18px', height: '18px', accentColor: colors.primary }} />
          </div>
          <span id={`${ids}-autoplay-description`} hidden>{t('settings.autoplay.hint')}</span>
        </div>
        <div style={fieldStyle}>
          <div style={{ ...actionsStyle, justifyContent: 'space-between' }}>
            <label htmlFor={`${ids}-volume`}>{t('settings.volume')}</label>
            <div className="fish-tts-range-controls">
              <input id={`${ids}-volume`} type="range" min={0} max={1} step={0.05} value={vol} aria-describedby={`${ids}-volume-description`} onChange={event => { const next = Number(event.target.value); setVol(next); setVolume(next) }} style={rangeStyle(vol, 0, 1)} />
              <output htmlFor={`${ids}-volume`}>{Math.round(vol * 100)}%</output>
            </div>
          </div>
          <p id={`${ids}-volume-description`} style={hintStyle}>{t('settings.volume.hint')}</p>
        </div>
        <div style={{ ...actionsStyle, justifyContent: 'space-between' }}>
          <label htmlFor={`${ids}-speed`}>{t('settings.speed')}</label>
          <div className="fish-tts-range-controls">
            <input id={`${ids}-speed`} type="range" min={0.5} max={2} step={0.25} value={speedOk ? spd : 1} disabled={!speedOk} onChange={event => { const next = Number(event.target.value); setSpd(next); setSpeed(next) }} style={rangeStyle(speedOk ? spd : 1, 0.5, 2)} />
            <output htmlFor={`${ids}-speed`}>{Number((speedOk ? spd : 1).toFixed(2))}×</output>
          </div>
        </div>
        {!speedOk && <p style={errorStyle}>{t('settings.speed.unsupported')}</p>}
      </section>

      <section aria-labelledby={`${ids}-speak-title`} style={{ ...sectionStyle, borderBottom: 0 }}>
        <details>
          <summary style={{ cursor: 'pointer', overflowWrap: 'anywhere' }}>
            <span id={`${ids}-speak-title`} className="fish-tts-summary-label" style={headingStyle}>{t('settings.speak.section')}</span>
            <span className="fish-tts-summary-state">{speakDraft === null ? '' : speakDraft.enabled ? t('settings.speak.statusOn') : t('settings.speak.statusOff')}</span>
          </summary>
          <div style={{ ...stackStyle, gap: '12px', marginTop: '14px' }}>
            <p style={hintStyle}>{t('settings.speak.hint')}</p>
            {speakDraft !== null && (
              <>
                <div style={{ ...actionsStyle, justifyContent: 'space-between' }}>
                  <label htmlFor={`${ids}-speak-enabled`}>{t('settings.speak.enabled')}</label>
                  <input id={`${ids}-speak-enabled`} type="checkbox" checked={speakDraft.enabled} disabled={fieldsDisabled || savingAction === 'speak'} onChange={() => { const next = !speakDraft.enabled; editSpeakDraft({ enabled: next }); void saveSpeak({ enabled: next }) }} style={{ width: '18px', height: '18px', accentColor: colors.primary }} />
                </div>
                <div style={{ ...actionsStyle, justifyContent: 'space-between' }}>
                  <label htmlFor={`${ids}-speak-format`}>{t('settings.speak.format')}</label>
                  <select id={`${ids}-speak-format`} value={speakDraft.format} disabled={fieldsDisabled || savingAction === 'speak' || !speakDraft.enabled} onChange={event => { const next = event.target.value; if (next === 'mp3' || next === 'wav' || next === 'opus') { editSpeakDraft({ format: next }); void saveSpeak({ format: next }) } }} style={{ ...inputStyle, flex: '0 1 160px', width: 'auto' }}>
                    <option value="mp3">mp3</option>
                    <option value="wav">wav</option>
                    <option value="opus">opus</option>
                  </select>
                </div>
                <div style={{ ...actionsStyle, justifyContent: 'space-between' }}>
                  <label htmlFor={`${ids}-speak-maxchars`}>{t('settings.speak.maxChars')}</label>
                  <input id={`${ids}-speak-maxchars`} type="number" min={50} max={1000} step={10} value={speakDraft.maxChars} disabled={fieldsDisabled || savingAction === 'speak' || !speakDraft.enabled} onChange={event => editSpeakDraft({ maxChars: Number(event.target.value) })} onBlur={event => commitSpeakNumber('maxChars', event.target.value)} onKeyDown={event => { if (event.key === 'Enter') commitSpeakNumber('maxChars', (event.target as HTMLInputElement).value) }} style={{ ...inputStyle, flex: '0 1 160px', width: 'auto' }} />
                </div>
                <div style={{ ...actionsStyle, justifyContent: 'space-between' }}>
                  <label htmlFor={`${ids}-speak-perminute`}>{t('settings.speak.perMinute')}</label>
                  <input id={`${ids}-speak-perminute`} type="number" min={0} max={30} step={1} value={speakDraft.perMinute} disabled={fieldsDisabled || savingAction === 'speak' || !speakDraft.enabled} onChange={event => editSpeakDraft({ perMinute: Number(event.target.value) })} onBlur={event => commitSpeakNumber('perMinute', event.target.value)} onKeyDown={event => { if (event.key === 'Enter') commitSpeakNumber('perMinute', (event.target as HTMLInputElement).value) }} style={{ ...inputStyle, flex: '0 1 160px', width: 'auto' }} />
                </div>
                <div style={fieldStyle}>
                  <div style={{ ...actionsStyle, justifyContent: 'space-between' }}>
                    <label htmlFor={`${ids}-speak-loudness`}>{t('settings.speak.loudness')}</label>
                    <input id={`${ids}-speak-loudness`} type="checkbox" checked={speakDraft.loudness} disabled={fieldsDisabled || savingAction === 'speak' || !speakDraft.enabled} onChange={() => { const next = !speakDraft.loudness; editSpeakDraft({ loudness: next }); void saveSpeak({ loudness: next }) }} style={{ width: '18px', height: '18px', accentColor: colors.primary }} />
                  </div>
                  <p style={hintStyle}>{t('settings.speak.loudness.hint')}</p>
                </div>
                <div style={fieldStyle}>
                  <div style={{ ...actionsStyle, justifyContent: 'space-between' }}>
                    <label htmlFor={`${ids}-speak-volume`}>{t('settings.speak.volumeDb')}</label>
                    <output htmlFor={`${ids}-speak-volume`}>{speakDraft.volumeDb > 0 ? `+${speakDraft.volumeDb}` : speakDraft.volumeDb} dB</output>
                  </div>
                  <input id={`${ids}-speak-volume`} type="range" min={-20} max={20} step={1} value={speakDraft.volumeDb} disabled={fieldsDisabled || savingAction === 'speak' || !speakDraft.enabled} onChange={event => editSpeakDraft({ volumeDb: Number(event.target.value) })} onPointerUp={commitSpeakVolume} onBlur={commitSpeakVolume} onKeyUp={commitSpeakVolume} style={{ ...rangeStyle(speakDraft.volumeDb, -20, 20), minWidth: 0, width: '100%' }} />
                </div>
              </>
            )}
            <FeedbackMessage feedback={speakFeedback} />
          </div>
        </details>
      </section>
    </div>
  )
}
