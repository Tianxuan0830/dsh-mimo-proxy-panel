/**
 * MiMo proxy panel — Host half.
 *
 * Everything that must happen outside the browser lives here:
 *  - owns the embedded OpenAI-compatible proxy (`proxy.mjs`): one in-process
 *    server per plugin fiber, started automatically when the plugin loads,
 *    so installing this bundle is enough — no separate `mimo-openai-proxy`
 *    checkout, no spawned `server.mjs`, no runtime beyond the Harness;
 *  - claims same-origin `/mimo-proxy` routes on the DSH Web server, so the
 *    Settings page never talks to the proxy cross-origin (no CORS involved);
 *  - stores the proxy settings (API key, upstream, port, timeout) and the
 *    panel's TTS test defaults in a per-user data directory that works on
 *    every platform, migrating any legacy `mimo-openai-proxy` checkout on
 *    first run so an existing key survives the upgrade;
 *  - registers the DSH speech provider that forwards dictation recordings to
 *    the embedded proxy's MiMo ASR model.
 *
 * The data directory is `MIMO_PROXY_DIR` when set, otherwise `~/.dsh-mimo-proxy`.
 * Saving settings applies key/upstream/timeout changes instantly; a port or
 * host change restarts the embedded listener so it actually rebinds.
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createProxyServer } from './proxy.mjs'
import { normalizeWave } from './audio.mjs'

/** Route prefix claimed on the DSH Web server; the Client fetches it same-origin. */
const ROUTE_PREFIX = '/mimo-proxy'
/** Cross-platform data directory; `MIMO_PROXY_DIR` overrides it for operators. */
const DATA_DIR = process.env.MIMO_PROXY_DIR && process.env.MIMO_PROXY_DIR.trim() !== ''
  ? process.env.MIMO_PROXY_DIR.trim()
  : join(homedir(), '.dsh-mimo-proxy')
/**
 * Old proxy checkouts whose files are imported once when the data directory
 * is still empty: the v1 default path, the root-user path used on phones, and
 * the classic `~/mimo-openai-proxy`. Copy only, never delete.
 */
const LEGACY_DATA_DIRS = [
  'D:\\接受\\Deepseek Work\\mimo-openai-proxy',
  '/root/mimo-openai-proxy',
  join(homedir(), 'mimo-openai-proxy'),
].filter((dir) => dir !== DATA_DIR)
const ENV_FILE = join(DATA_DIR, '.env')
const PANEL_FILE = join(DATA_DIR, 'panel.json')
/** voiceclone reference sample stored next to panel.json, written only by the Host. */
const SAMPLE_FILE = join(DATA_DIR, 'voice-sample.wav')
/** Custom voice library manifest and per-voice sample directory. */
const VOICES_FILE = join(DATA_DIR, 'voices.json')
const VOICES_DIR = join(DATA_DIR, 'voices')
/** Names reserved by MiMo presets and OpenAI aliases — cannot be used for custom voices. */
const RESERVED_VOICE_NAMES = new Set([
  'mimo_default',
  '冰糖',
  '茉莉',
  '苏打',
  '白桦',
  'mia',
  'chloe',
  'milo',
  'dean',
  'alloy',
  'echo',
  'fable',
  'onyx',
  'nova',
  'shimmer',
  'ballad',
  'ash',
  'coral',
  'sage',
  'verse',
])
const HEALTH_TIMEOUT_MS = 4000
const TTS_TIMEOUT_MS = 90000
const ASR_TIMEOUT_MS = 180000
const MAX_BODY_BYTES = 64 * 1024
/** Upload cap for the voiceclone reference sample (MiMo accepts up to 10 MB). */
const MAX_SAMPLE_BYTES = 10 * 1024 * 1024
/** Playback cap for the synthesized audio returned to the page (raw bytes). */
const MAX_TTS_AUDIO_BYTES = 8 * 1024 * 1024

/** This bundle's speech provider id: the recognizer that calls the embedded proxy. */
const PROXY_PROVIDER_ID = 'mimo-proxy-asr'
/** MiMo ASR accepts only these hints; the DSH default is `auto`. */
const SPEECH_LANGUAGES = ['auto', 'zh', 'en']
const ASR_MODEL = 'mimo-v2.5-asr'

/** `.env` keys the page may edit, and their defaults (mirroring the proxy core). */
const ENV_DEFAULTS = {
  MIMO_API_KEY: '',
  MIMO_BASE_URL: 'https://token-plan-cn.xiaomimimo.com/v1',
  HOST: '127.0.0.1',
  PORT: '8787',
  MIMO_TIMEOUT_MS: '180000',
  MAX_BODY_BYTES: '67108864',
  LOG_VERBOSE: '0',
}
const ENV_KEYS = Object.keys(ENV_DEFAULTS)

/** The panel's own TTS smoke-test defaults; they live in panel.json, not .env. */
const PANEL_DEFAULTS = {
  ttsModel: 'mimo-v2.5-tts',
  voice: '冰糖',
  speed: 1,
  format: 'mp3',
  testText: '你好，这是 MiMo 代理的语音快速测试。',
  voiceDesignPrompt: '一个自然、清晰、友好的声音，语速适中，吐字清楚。',
  /** Style directive carried as the MiMo user message; never spoken aloud. */
  instructions: '',
  /** voicedesign only: let MiMo polish (or generate) the utterance text. */
  optimizeTextPreview: false,
  asrPrompt: '',
  asrLanguage: 'auto',
}
/** Sample metadata the Host writes itself; the page may only read it. */
const PANEL_SAMPLE_KEYS = { sampleName: '', sampleBytes: 0 }
const TTS_MODELS = ['mimo-v2.5-tts', 'mimo-v2.5-tts-voiceclone', 'mimo-v2.5-tts-voicedesign']
const TTS_FORMATS = ['mp3', 'wav']
const VERBOSE_VALUES = ['0', '1']

/** Numeric ranges for the `.env` keys that carry numbers. */
const ENV_RANGES = {
  PORT: [1, 65535],
  MIMO_TIMEOUT_MS: [1, 86400000],
  MAX_BODY_BYTES: [1, 1073741824],
}

/**
 * Keys whose new value only reaches the running listener after a rebind.
 * Key, upstream and timeout are read per request and apply instantly.
 */
const ENV_REBIND_KEYS = new Set(['HOST', 'PORT'])

/** Write one JSON response (no-store: the panel is always live state). */
function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

/** Answer 405 with the allowed methods. */
function sendMethodNotAllowed(res, allow) {
  res.statusCode = 405
  res.setHeader('allow', allow)
  res.end()
}

/** Drain a tiny JSON body without letting an unread upload hold the socket. */
async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.byteLength
    if (size > maxBytes) {
      req.resume()
      return null
    }
    chunks.push(chunk)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } catch {
    return null
  }
}

/** Resolve true when a TCP listener accepts a connection on host:port. */
function probePort(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    let settled = false
    const finish = (open) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

/* ------------------------------------------------------------------ */
/* Data directory: legacy migration and the .env / panel.json pair      */
/* ------------------------------------------------------------------ */

/**
 * Create the data directory and import files from a legacy proxy checkout
 * once, so upgrading from v1 keeps the saved key and TTS defaults. Only
 * copies; the legacy directory is never touched.
 */
function migrateLegacyData() {
  try {
    mkdirSync(DATA_DIR, { recursive: true })
  } catch {
    return
  }
  for (const name of ['.env', 'panel.json', 'voice-sample.wav']) {
    const target = join(DATA_DIR, name)
    if (existsSync(target)) continue
    for (const dir of LEGACY_DATA_DIRS) {
      const source = join(dir, name)
      try {
        if (existsSync(source)) {
          copyFileSync(source, target)
          break
        }
      } catch {
        // Try the next legacy candidate.
      }
    }
  }
}

/** Read the proxy's `.env` as plain values, falling back to known defaults. */
function readEnvFile() {
  const values = { ...ENV_DEFAULTS }
  try {
    const text = readFileSync(ENV_FILE, 'utf8')
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
      if (!m || !ENV_KEYS.includes(m[1])) continue
      let value = m[2].trim()
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      values[m[1]] = value
    }
  } catch {
    // A missing file simply means "use the defaults", like the proxy itself.
  }
  return values
}

/**
 * Write known keys back into `.env`, keeping comments, unknown keys and
 * their order; keys not present yet are appended at the end.
 * @param updates - `{ KEY: value }` for the keys that changed.
 */
function writeEnvFile(updates) {
  let text = ''
  try {
    text = readFileSync(ENV_FILE, 'utf8')
  } catch {
    text = ''
  }
  const pending = new Map(Object.entries(updates))
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(lines[i])
    if (!m || !pending.has(m[1])) continue
    lines[i] = `${m[1]}=${pending.get(m[1])}`
    pending.delete(m[1])
  }
  if (pending.size > 0) {
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
    if (lines.length > 0) lines.push('')
    for (const [key, value] of pending) lines.push(`${key}=${value}`)
  }
  mkdirSync(DATA_DIR, { recursive: true })
  writeFileSync(ENV_FILE, `${lines.join('\n')}\n`, 'utf8')
}

/** Read the panel's own defaults; a missing or broken file means defaults. */
function readPanelFile() {
  try {
    const parsed = JSON.parse(readFileSync(PANEL_FILE, 'utf8'))
    const panel = { ...PANEL_DEFAULTS, ...PANEL_SAMPLE_KEYS }
    for (const key of Object.keys({ ...PANEL_DEFAULTS, ...PANEL_SAMPLE_KEYS })) {
      if (parsed[key] !== undefined) panel[key] = parsed[key]
    }
    return panel
  } catch {
    return { ...PANEL_DEFAULTS, ...PANEL_SAMPLE_KEYS }
  }
}

/** Merge a validated patch into panel.json and return the stored result. */
function writePanelFile(patch) {
  const panel = { ...readPanelFile(), ...patch }
  mkdirSync(DATA_DIR, { recursive: true })
  writeFileSync(PANEL_FILE, `${JSON.stringify(panel, null, 2)}\n`, 'utf8')
  return panel
}

/**
 * Validate one `panel.json` key against its expected shape. The save path
 * rejects the whole patch on a bad value; the tts-test draft drops just
 * that key — both read the same rules here so the two can never disagree.
 * @param key - a key of PANEL_DEFAULTS.
 * @param value - the raw value from the page.
 * @returns `{ ok: true, value }` cleaned, or `{ ok: false, code, key }`.
 */
function cleanPanelValue(key, value) {
  if (key === 'ttsModel') {
    if (typeof value !== 'string' || !TTS_MODELS.includes(value)) return { ok: false, code: 'bad-value', key }
    return { ok: true, value }
  }
  if (key === 'format') {
    if (typeof value !== 'string' || !TTS_FORMATS.includes(value)) return { ok: false, code: 'bad-value', key }
    return { ok: true, value }
  }
  if (key === 'voice') {
    if (typeof value !== 'string' || value === '' || value.length > 4096) return { ok: false, code: 'bad-value', key }
    return { ok: true, value }
  }
  if (key === 'voiceDesignPrompt') {
    if (typeof value !== 'string' || value === '' || value.length > 2000) return { ok: false, code: 'bad-value', key }
    return { ok: true, value }
  }
  if (key === 'instructions') {
    if (typeof value !== 'string' || value.length > 2000) return { ok: false, code: 'bad-value', key }
    return { ok: true, value }
  }
  if (key === 'optimizeTextPreview') {
    if (typeof value !== 'boolean') return { ok: false, code: 'bad-value', key }
    return { ok: true, value }
  }
  if (key === 'asrPrompt') {
    if (typeof value !== 'string' || value.length > 1000) return { ok: false, code: 'bad-value', key }
    return { ok: true, value }
  }
  if (key === 'asrLanguage') {
    if (typeof value !== 'string' || !SPEECH_LANGUAGES.includes(value)) return { ok: false, code: 'bad-value', key }
    return { ok: true, value }
  }
  if (key === 'speed') {
    const n = Number(value)
    if (!Number.isFinite(n) || n < 0.25 || n > 4) return { ok: false, code: 'bad-value', key }
    return { ok: true, value: Math.round(n * 100) / 100 }
  }
  if (key === 'testText') {
    if (typeof value !== 'string' || value.trim() === '' || value.length > 2000) return { ok: false, code: 'bad-value', key }
    return { ok: true, value }
  }
  // No rule for this key yet: treat it like an unknown key and drop it.
  return { ok: false, code: 'bad-value', key }
}

/**
 * Validate a config patch against the known shapes; unknown keys are
 * ignored so the page can send the whole draft back safely.
 * @param body - the parsed request body.
 * @returns `{ env, panel }` with cleaned values, or `{ code, key }` to reject.
 */
function validateConfig(body) {
  const rawEnv = body?.env
  const rawPanel = body?.panel
  if (typeof rawEnv !== 'object' || rawEnv === null || typeof rawPanel !== 'object' || rawPanel === null) {
    return { code: 'bad-body' }
  }
  const env = {}
  for (const [key, value] of Object.entries(rawEnv)) {
    if (!ENV_KEYS.includes(key)) continue
    if (typeof value !== 'string') return { code: 'bad-value', key }
    const text = value.trim()
    if (/[\r\n]/.test(text)) return { code: 'bad-value', key }
    if (key in ENV_RANGES) {
      if (!/^\d+$/.test(text)) return { code: 'bad-value', key }
      const [min, max] = ENV_RANGES[key]
      const n = Number(text)
      if (n < min || n > max) return { code: 'bad-value', key }
    }
    if (key === 'LOG_VERBOSE' && !VERBOSE_VALUES.includes(text)) return { code: 'bad-value', key }
    if (key === 'MIMO_BASE_URL' && !/^https?:\/\/[^\s]+$/.test(text)) return { code: 'bad-value', key }
    if (key === 'HOST' && !/^[A-Za-z0-9.:[\]-]+$/.test(text)) return { code: 'bad-value', key }
    env[key] = text
  }
  const panel = {}
  for (const [key, value] of Object.entries(rawPanel)) {
    if (!(key in PANEL_DEFAULTS)) continue
    const cleaned = cleanPanelValue(key, value)
    if (cleaned.ok !== true) return { code: cleaned.code, key: cleaned.key }
    panel[key] = cleaned.value
  }
  return { env, panel }
}

/** `panel.json` keys one unsaved test draft may override, never more. */
const TTS_DRAFT_KEYS = [
  'ttsModel',
  'format',
  'voice',
  'instructions',
  'voiceDesignPrompt',
  'optimizeTextPreview',
  'testText',
  'speed',
]

/**
 * Whitelist the page's unsaved TTS draft for a single test run: unknown or
 * invalid keys are dropped instead of rejected, so a stale form never fails
 * the test. The result is merged in memory only — panel.json is never
 * written from here, and the reference sample still comes from disk.
 * @param raw - `body.panel` of the tts-test request, or undefined.
 * @returns a cleaned partial panel, possibly empty.
 */
function panelDraftOf(raw) {
  const draft = {}
  if (typeof raw !== 'object' || raw === null) return draft
  for (const key of TTS_DRAFT_KEYS) {
    if (!(key in raw)) continue
    const cleaned = cleanPanelValue(key, raw[key])
    if (cleaned.ok === true) draft[key] = cleaned.value
  }
  return draft
}

/**
 * The live listen target: `.env` wins over the built-in defaults, and a
 * wildcard bind is probed through loopback like any local client would.
 */
function runtimeTarget() {
  const env = readEnvFile()
  const rawHost = env.HOST.trim() === '' ? '127.0.0.1' : env.HOST.trim()
  const host = rawHost === '0.0.0.0' || rawHost === '::' ? '127.0.0.1' : rawHost
  // MIMO_PROXY_PORT keeps its old meaning as an operator override above .env.
  const portText = process.env.MIMO_PROXY_PORT && /^\d+$/.test(process.env.MIMO_PROXY_PORT)
    ? process.env.MIMO_PROXY_PORT
    : env.PORT
  const port = /^\d+$/.test(portText) ? Math.min(65535, Math.max(1, Number(portText))) : 8787
  const authority = host.includes(':') ? `[${host}]` : host
  return { env, host, port, base: `http://${authority}:${port}` }
}

/* ------------------------------------------------------------------ */
/* Proxy readers (talk to the embedded server over loopback)            */
/* ------------------------------------------------------------------ */

/** Read `/health`; never throws, reports reachability instead. */
async function readHealth(base) {
  try {
    const response = await fetch(`${base}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
    const body = await response.json().catch(() => undefined)
    if (!response.ok) {
      return { reachable: true, status: response.status, health: body, error: `HTTP ${response.status}` }
    }
    return { reachable: true, status: response.status, health: body, error: null }
  } catch (error) {
    return { reachable: false, status: 0, health: null, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Read the OpenAI-compatible model list; an unreachable proxy yields an empty list. */
async function readModels(base) {
  try {
    const response = await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
    if (!response.ok) return []
    const body = await response.json()
    const data = Array.isArray(body?.data) ? body.data : []
    const ids = []
    for (const item of data) {
      if (typeof item?.id === 'string' && item.id !== '') ids.push(item.id)
    }
    return ids
  } catch {
    return []
  }
}

/** Read the preset voice list for the config form's datalist; offline yields []. */
async function readVoices(base) {
  try {
    const response = await fetch(`${base}/v1/audio/voices`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) })
    if (!response.ok) return []
    const body = await response.json()
    const presets = Array.isArray(body?.presets) ? body.presets : []
    const voices = []
    for (const item of presets) {
      if (typeof item?.id !== 'string' || item.id === '') continue
      voices.push({
        id: item.id,
        name: typeof item.name === 'string' && item.name !== '' ? item.name : item.id,
        lang: typeof item.lang === 'string' ? item.lang : '',
      })
    }
    return voices
  } catch {
    return []
  }
}

/**
 * The stored voiceclone reference as a WAV data URL, or null when no usable
 * sample exists. The bytes never leave the Host any other way.
 * @returns `data:audio/wav;base64,…` or null.
 */
function readSampleDataUrl() {
  try {
    const bytes = readFileSync(SAMPLE_FILE)
    if (bytes.length === 0 || bytes.length > MAX_SAMPLE_BYTES) return null
    return `data:audio/wav;base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* Custom voice library                                                 */
/* ------------------------------------------------------------------ */

/** Normalize a proposed voice name; return null when it violates the rules. */
function cleanVoiceName(name) {
  if (typeof name !== 'string') return null
  const trimmed = name.trim().replace(/\s+/g, ' ')
  if (trimmed === '' || trimmed.length > 40) return null
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return null
  return trimmed
}

/** Case and spacing-insensitive key for name matching. */
function voiceNameKey(name) {
  return String(name).trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Parse and validate the v1.5.0 mapping fields of a voices request. A
 * string `extraParams` is accepted too, because the page sends the textarea
 * contents as typed; only a JSON object survives.
 * @param body - the raw request body.
 * @param requireModel - mapped entries must carry a non-empty model.
 * @returns `{ ok: true, value }` or `{ ok: false, message }`.
 */
function parseVoiceMapping(body, requireModel) {
  const model = typeof body.model === 'string' ? body.model.trim() : ''
  if (model.length > 200 || (requireModel && model === '')) {
    return { ok: false, message: 'bad-model' }
  }
  const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : ''
  if (baseUrl !== '') {
    let parsed
    try {
      parsed = new URL(baseUrl)
    } catch {
      return { ok: false, message: 'bad-url' }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, message: 'bad-url' }
    }
  }
  const apiKey = typeof body.apiKey === 'string' ? body.apiKey : ''
  const voice = typeof body.voice === 'string' ? body.voice.trim().slice(0, 200) : ''
  let extraParams = null
  if (body.extraParams !== undefined && body.extraParams !== null && body.extraParams !== '') {
    let parsed = body.extraParams
    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed)
      } catch {
        return { ok: false, message: 'bad-extra-params' }
      }
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { ok: false, message: 'bad-extra-params' }
    }
    extraParams = parsed
  }
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : ''
  return { ok: true, value: { model, baseUrl, apiKey, voice, extraParams, note } }
}

/** Find one library voice by its display name, ignoring case and spacing. */
function findLibraryVoice(library, voiceName) {
  if (library === undefined || library.voices === undefined) return undefined
  const key = voiceNameKey(voiceName)
  return library.voices.find((voice) => voiceNameKey(voice.name) === key)
}

/**
 * Read the persisted voice library; a missing or damaged file returns an
 * empty library. Invalid entries are filtered out so a single bad record
 * cannot break the whole list. v1.5.0 mapping fields (`model`, `baseUrl`,
 * `apiKey`, `voice`, `extraParams`, `note`) are optional: records written
 * by earlier versions keep working and simply read back as empty values.
 * @returns `{ version: 1, voices: [...] }`.
 */
function readVoiceLibrary() {
  try {
    const parsed = JSON.parse(readFileSync(VOICES_FILE, 'utf8'))
    const voices = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.voices) ? parsed.voices : [])
    const valid = []
    for (const voice of voices) {
      if (!voice || typeof voice !== 'object') continue
      const id = typeof voice.id === 'string' ? voice.id.trim() : ''
      const name = cleanVoiceName(voice.name)
      const kind = voice.kind === 'clone' || voice.kind === 'design' || voice.kind === 'mapped' ? voice.kind : ''
      if (id === '' || name === null || kind === '') continue
      valid.push({
        id,
        name,
        kind,
        description: typeof voice.description === 'string' ? voice.description : '',
        sampleName: typeof voice.sampleName === 'string' ? voice.sampleName : '',
        sampleBytes: typeof voice.sampleBytes === 'number' ? voice.sampleBytes : 0,
        createdAt: typeof voice.createdAt === 'string' ? voice.createdAt : new Date().toISOString(),
        model: typeof voice.model === 'string' ? voice.model : '',
        baseUrl: typeof voice.baseUrl === 'string' ? voice.baseUrl : '',
        apiKey: typeof voice.apiKey === 'string' ? voice.apiKey : '',
        voice: typeof voice.voice === 'string' ? voice.voice : '',
        extraParams: voice.extraParams !== null && typeof voice.extraParams === 'object' && !Array.isArray(voice.extraParams)
          ? voice.extraParams
          : null,
        note: typeof voice.note === 'string' ? voice.note : '',
      })
    }
    return { version: 1, voices: valid }
  } catch {
    return { version: 1, voices: [] }
  }
}

/** Persist the whole library back to disk. */
function writeVoiceLibrary(voices) {
  mkdirSync(DATA_DIR, { recursive: true })
  writeFileSync(VOICES_FILE, `${JSON.stringify({ version: 1, voices }, null, 2)}\n`, 'utf8')
}

/**
 * Read one custom clone sample as a WAV data URL.
 * @returns `data:audio/wav;base64,…` or null.
 */
function readVoiceSampleDataUrl(id) {
  try {
    const bytes = readFileSync(join(VOICES_DIR, `${id}.wav`))
    if (bytes.length === 0 || bytes.length > MAX_SAMPLE_BYTES) return null
    return `data:audio/wav;base64,${bytes.toString('base64')}`
  } catch {
    return null
  }
}

/** Write a normalized WAV as the sample for one custom clone voice. */
function writeVoiceSample(id, wave) {
  mkdirSync(VOICES_DIR, { recursive: true })
  writeFileSync(join(VOICES_DIR, `${id}.wav`), wave.audio)
}

/** Best-effort removal of a custom clone sample file. */
function deleteVoiceSample(id) {
  try {
    const file = join(VOICES_DIR, `${id}.wav`)
    if (existsSync(file)) unlinkSync(file)
  } catch {
    // Ignore: the entry is already gone from the library.
  }
}

/**
 * Build the proxy-facing voice list used by `createProxyServer`.
 * The mapping fields ride along so the proxy can relay a mapped voice to
 * the OpenAI-compatible service it binds.
 * @returns `{ name, kind, description, sampleDataUrl, sampleBytes, model,
 *   baseUrl, apiKey, voice, extraParams, note }[]`.
 */
function readVoiceLibraryForProxy() {
  const library = readVoiceLibrary()
  return library.voices.map((voice) => ({
    name: voice.name,
    kind: voice.kind,
    description: voice.description,
    sampleDataUrl: voice.kind === 'clone' ? (readVoiceSampleDataUrl(voice.id) ?? '') : '',
    sampleBytes: voice.sampleBytes,
    model: voice.model,
    baseUrl: voice.baseUrl,
    apiKey: voice.apiKey,
    voice: voice.voice,
    extraParams: voice.extraParams,
    note: voice.note,
  }))
}

/**
 * Assemble the `/v1/audio/speech` body. Custom voices match first by name and
 * switch to the clone/design model automatically; otherwise the saved
 * `ttsModel` decides between preset voice, uploaded sample, or description.
 * @param panel - the saved panel defaults, possibly overlaid with a draft.
 * @param library - the custom voice library.
 * @returns the request body, or null when a required model input is missing.
 */
function buildTtsBody(panel, library = { voices: [] }) {
  const input = String(panel.testText ?? '')
  const responseFormat = panel.format === 'wav' ? 'wav' : 'mp3'
  const speed = Number(panel.speed) || 1
  const instructions = typeof panel.instructions === 'string' ? panel.instructions.trim() : ''
  const voiceName = String(panel.voice ?? '').trim()
  const custom = voiceName !== '' ? findLibraryVoice(library, voiceName) : undefined

  if (custom !== undefined) {
    // A v1.5.0 mapping voice: the proxy relays this body to the service the
    // entry binds and overwrites model/voice there, so this side only has to
    // hand over the caller's own fields under the entry's model.
    if (custom.kind === 'mapped' || (typeof custom.model === 'string' && custom.model !== '')) {
      const body = {
        model: custom.model || 'mimo-v2.5-tts',
        input,
        response_format: responseFormat,
        speed,
        voice: voiceName,
      }
      if (instructions !== '') body.instructions = instructions
      return body
    }
    if (custom.kind === 'clone') {
      const sampleDataUrl = readVoiceSampleDataUrl(custom.id)
      if (sampleDataUrl === null) return null
      const body = {
        model: 'mimo-v2.5-tts-voiceclone',
        input,
        response_format: responseFormat,
        speed,
        voice: sampleDataUrl,
      }
      if (instructions !== '') body.instructions = instructions
      return body
    }
    if (custom.kind === 'design') {
      const description = typeof custom.description === 'string' ? custom.description.trim() : ''
      if (description === '') return null
      const body = {
        model: 'mimo-v2.5-tts-voicedesign',
        input,
        response_format: responseFormat,
        speed,
        voice: description,
      }
      if (instructions !== '') body.instructions = instructions
      if (panel.optimizeTextPreview === true) body.optimize_text_preview = true
      return body
    }
  }

  const model = TTS_MODELS.includes(panel.ttsModel) ? panel.ttsModel : 'mimo-v2.5-tts'
  const body = { model, input, response_format: responseFormat, speed }
  if (instructions !== '') body.instructions = instructions
  if (model === 'mimo-v2.5-tts-voicedesign') {
    const description = String(panel.voiceDesignPrompt ?? '').trim()
    if (description === '') return null
    body.voice = description
    if (panel.optimizeTextPreview === true) body.optimize_text_preview = true
  } else if (model === 'mimo-v2.5-tts-voiceclone') {
    const sample = readSampleDataUrl()
    if (sample === null) return null
    body.voice = sample
  } else {
    body.voice = voiceName || 'mimo_default'
  }
  return body
}

/**
 * POST one TTS request with the saved defaults plus an optional draft
 * override, and keep the synthesized audio so the page can play it back.
 * A failed upstream reply carries its first 2000 characters as `detail`,
 * because the real reason usually lives in the body, not the status code.
 * @param base - proxy origin, e.g. `http://127.0.0.1:8787`.
 * @param panel - saved panel merged with this test's draft values.
 * @returns `{ ok, status, elapsedMs, bytes }` plus `audioBase64`/`contentType`,
 *   `audioOmitted: true` when the audio is too large, or `detail` on failure.
 */
async function runTtsSmokeTest(base, panel, library = { voices: [] }) {
  const started = Date.now()
  const body = buildTtsBody(panel, library)
  if (body === null) {
    // A missing model-specific input is a configuration problem, not a
    // transport failure; say so before touching the network.
    const custom = findLibraryVoice(library, panel.voice)
    const error = custom !== undefined
      ? (custom.kind === 'design' ? 'description-missing' : 'voice-sample-missing')
      : (panel.ttsModel === 'mimo-v2.5-tts-voiceclone'
        ? 'reference-sample-missing'
        : 'voice-design-description-missing')
    return {
      ok: false,
      status: 0,
      elapsedMs: 0,
      bytes: 0,
      error,
    }
  }
  try {
    const response = await fetch(`${base}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
    })
    const bytes = Buffer.from(await response.arrayBuffer())
    const elapsedMs = Date.now() - started
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        elapsedMs,
        bytes: bytes.length,
        detail: bytes.toString('utf8').slice(0, 2000),
      }
    }
    if (bytes.length === 0) {
      // Nothing came back to play; the status line still reports the trip.
      return { ok: true, status: response.status, elapsedMs, bytes: 0 }
    }
    if (bytes.length > MAX_TTS_AUDIO_BYTES) {
      // Base64 would bloat the JSON far past the browser's comfort zone.
      return { ok: true, status: response.status, elapsedMs, bytes: bytes.length, audioOmitted: true }
    }
    const declared = response.headers.get('content-type')
    const contentType = declared !== null && declared.trim() !== ''
      ? declared.trim()
      : (panel.format === 'wav' ? 'audio/wav' : 'audio/mpeg')
    return {
      ok: true,
      status: response.status,
      elapsedMs,
      bytes: bytes.length,
      audioBase64: bytes.toString('base64'),
      contentType,
    }
  } catch (error) {
    return {
      ok: false,
      status: 0,
      elapsedMs: Date.now() - started,
      bytes: 0,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/* ------------------------------------------------------------------ */
/* Voice input provider (DSH speech-to-text seam)                       */
/* ------------------------------------------------------------------ */

/**
 * Send one recording to the proxy's OpenAI-compatible transcription
 * endpoint; the embedded core wraps the MiMo ASR model.
 * @param base - proxy origin, e.g. `http://127.0.0.1:8787`.
 * @param audio - validated WAV bytes.
 * @param language - `auto` | `zh` | `en`.
 * @param prompt - optional style hint forwarded as MiMo's `prompt`.
 * @returns `{ ok, text, seconds, inferenceMs }` or `{ ok: false, message }`.
 */
async function transcribeAsr(base, audio, language, prompt) {
  const started = Date.now()
  try {
    // The proxy accepts multipart or a JSON body carrying the WAV as a data
    // URL; JSON keeps the request free of multipart boundary handling.
    const payload = {
      model: ASR_MODEL,
      language,
      response_format: 'json',
      file: `data:audio/wav;base64,${audio.toString('base64')}`,
    }
    if (prompt !== '') payload.prompt = prompt
    const response = await fetch(`${base}/v1/audio/transcriptions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(ASR_TIMEOUT_MS),
    })
    const raw = await response.text()
    let parsed = null
    try { parsed = JSON.parse(raw) } catch { /* non-JSON reply */ }
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        message: typeof parsed?.error?.message === 'string' ? parsed.error.message : `HTTP ${response.status}`,
      }
    }
    const text = typeof parsed?.text === 'string' ? parsed.text : ''
    const seconds = typeof parsed?.duration === 'number' ? parsed.duration : null
    return { ok: true, text, seconds, inferenceMs: Date.now() - started }
  } catch (error) {
    return { ok: false, status: 0, message: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * The speech provider this bundle contributes to the DSH voice input
 * subsystem: one cloud recognizer that forwards recordings to the embedded
 * OpenAI-compatible proxy, which wraps the MiMo ASR model.
 * @returns a `SpeechProvider` accepted by `ctx.speechToText.register()`.
 */
function mimoProxyProvider() {
  return {
    info: {
      id: PROXY_PROVIDER_ID,
      name: 'MiMo proxy ASR',
      location: 'cloud',
      languages: SPEECH_LANGUAGES,
    },
    async transcribe(input, signal) {
      const target = runtimeTarget()
      if (!(await probePort(target.host, target.port))) {
        throw new Error('MiMo proxy is not running — start it in Settings → MiMo proxy')
      }
      signal.throwIfAborted()
      const wave = normalizeWave(input.audio)
      if (!wave.ok) throw new Error(`Unsupported recording format (${wave.message})`)
      const panel = readPanelFile()
      const hint = typeof panel.asrPrompt === 'string' ? panel.asrPrompt : ''
      const result = await transcribeAsr(target.base, wave.audio, input.language, hint)
      signal.throwIfAborted()
      if (!result.ok) throw new Error(result.message || 'Transcription failed')
      return {
        text: result.text,
        audioSeconds: wave.seconds,
        inferenceSeconds: (result.inferenceMs ?? 0) / 1000,
      }
    },
  }
}

/**
 * Everything the voice input card renders: the DSH speech roster and the
 * current default selection, plus this proxy's own state.
 * @param target - from runtimeTarget().
 * @param speech - the speechToText service, when it is mounted.
 */
const collectSpeechInput = async (target, speech) => {
  const panel = readPanelFile()
  const open = await probePort(target.host, target.port)
  const sampleBytes = Number(panel.sampleBytes) || 0
  let roster = null
  if (speech !== undefined && typeof speech.snapshot === 'function') {
    try {
      const snapshot = speech.snapshot()
      roster = {
        providers: snapshot.providers.map((provider) => ({
          id: provider.id,
          name: provider.name,
          location: provider.location,
          languages: provider.languages,
          phase: provider.preparation?.phase ?? 'ready',
        })),
        selection: snapshot.selection,
      }
    } catch {
      roster = null
    }
  }
  return {
    baseUrl: target.base,
    proxyUp: open,
    roster,
    providerId: PROXY_PROVIDER_ID,
    voiceDesignPrompt: typeof panel.voiceDesignPrompt === 'string' ? panel.voiceDesignPrompt : '',
    asrPrompt: typeof panel.asrPrompt === 'string' ? panel.asrPrompt : '',
    ttsModel: panel.ttsModel,
    voice: panel.voice,
    speed: panel.speed,
    hasSample: sampleBytes > 0,
    sampleName: typeof panel.sampleName === 'string' ? panel.sampleName : '',
    sampleBytes,
  }
}

/** The Web server must exist for this panel: it is the Client's only data path. */
export const inject = ['webServer']

/**
 * Claim `/mimo-proxy` and own the embedded proxy for this plugin fiber.
 * @param ctx - the Host plugin context.
 */
export function apply(ctx) {
  const webServer = ctx.webServer

  // One migration per machine: import a legacy checkout into DATA_DIR once.
  migrateLegacyData()

  /**
   * The live proxy configuration: key, upstream and timeout are read per
   * request, so saving them takes effect immediately; only a host/port
   * change rebinds the listener.
   */
  const configRef = { current: {} }
  const refreshProxyConfig = () => {
    const env = readEnvFile()
    configRef.current = {
      baseUrl: env.MIMO_BASE_URL,
      apiKey: env.MIMO_API_KEY,
      timeoutMs: Number(env.MIMO_TIMEOUT_MS) || 180000,
      maxBodyBytes: Number(env.MAX_BODY_BYTES) || 67108864,
      verbose: env.LOG_VERBOSE === '1',
    }
  }
  refreshProxyConfig()

  const proxyLog = (...args) => {
    const logger = typeof ctx.logger?.info === 'function' ? ctx.logger : null
    if (logger !== null) logger.info('mimo-proxy:', ...args)
  }

  /** The embedded proxy instance this plugin started, while it is listening. */
  const state = { proxy: null, startedAt: 0 }
  const managedProxy = () => (state.proxy !== null && state.proxy.server.listening ? state.proxy : null)

  /** Stop the embedded proxy, if any, and forget it. */
  const stopProxy = async () => {
    const proxy = state.proxy
    if (proxy === null) return { ok: false, message: 'not-managed' }
    state.proxy = null
    if (!proxy.server.listening) return { ok: false, message: 'not-running' }
    await proxy.close()
    return { ok: true, message: 'stopped' }
  }

  /**
   * Start the embedded proxy once against the current `.env` target. A
   * managed listener on an old port is stopped first, so a port change never
   * leaks a socket. A port already serving something else is left untouched.
   * @param target - from runtimeTarget().
   */
  const startProxy = async (target) => {
    const existing = managedProxy()
    if (existing !== null) {
      if (await probePort(target.host, target.port)) return { ok: false, message: 'already-running' }
      await stopProxy()
    } else if (await probePort(target.host, target.port)) {
      return { ok: false, message: 'port-in-use' }
    }
    const proxy = createProxyServer({ config: configRef, log: proxyLog, voices: () => readVoiceLibraryForProxy() })
    const result = await proxy.listen(target.host, target.port)
    if (!result.ok) return result
    state.proxy = proxy
    state.startedAt = Date.now()
    return { ok: true, message: 'started' }
  }

  /**
   * One in-flight start shared by the auto-start below and the page's own
   * Start action, so a click during boot never binds the port twice.
   */
  let starting = null
  const startOnce = (target) => {
    if (starting === null) {
      starting = Promise.resolve()
        .then(() => startProxy(target))
        .finally(() => { starting = null })
    }
    return starting
  }

  /**
   * Bring the embedded proxy up once per DSH start, in the background: voice
   * input and the panel are dead until something listens on the proxy port,
   * and nothing else starts it. A proxy somebody else already serves on the
   * port is detected by the probe and left untouched, exactly like the Start
   * button would.
   */
  const autoStart = async () => {
    try {
      const target = runtimeTarget()
      if (await probePort(target.host, target.port)) return
      const result = await startOnce(target)
      if (!result.ok) {
        const logger = typeof ctx.logger?.warn === 'function' ? ctx.logger : null
        if (logger !== null) logger.warn(`mimo-proxy-panel: auto-start skipped (${result.message})`)
      }
    } catch (error) {
      const logger = typeof ctx.logger?.warn === 'function' ? ctx.logger : null
      if (logger !== null) logger.warn('mimo-proxy-panel: auto-start failed', error)
    }
  }

  /**
   * The DSH speech service, once the voice input bundle has mounted it, and
   * this bundle's registration of the proxy-backed recognizer. `inject` keeps
   * the panel working when voice input itself is disabled.
   */
  let speechService
  if (typeof ctx.inject === 'function') {
    ctx.inject(['speechToText'], (speech) => {
      // The inject callback runs in a child fiber that declares speechToText,
      // so resolve the Service instance here. HTTP handlers run in this
      // plugin's own fiber and cannot read ctx-proxy service properties
      // themselves (Cordis rejects them with "without inject"); plain
      // closures over the instance work from any stack.
      const service = speech.speechToText
      speechService = service === undefined ? undefined : {
        snapshot: () => service.snapshot(),
        configure: (patch) => service.configure(patch),
      }
      ctx.effect(() => {
        let dispose
        try {
          dispose = service.register(mimoProxyProvider())
        } catch (error) {
          // A duplicate id means a previous registration already serves it.
          const logger = typeof ctx.logger?.warn === 'function' ? ctx.logger : null
          if (logger !== null) logger.warn('mimo-proxy-panel: speech provider skipped', error)
          return () => {}
        }
        return () => { void dispose?.() }
      }, 'mimo-proxy-panel: mimo-proxy-asr speech provider')
    })
  }

  /** Everything the panel renders, assembled on the Host. */
  const collectState = async (target) => {
    const [portOpen, health] = await Promise.all([probePort(target.host, target.port), readHealth(target.base)])
    const models = portOpen && health.reachable ? await readModels(target.base) : []
    const proxy = managedProxy()
    return {
      proxy: {
        baseUrl: target.base,
        host: target.host,
        port: target.port,
        dir: DATA_DIR,
        embedded: true,
        managed: proxy !== null,
        pid: null,
        startedAt: proxy === null ? null : state.startedAt,
      },
      port: { open: portOpen },
      health: health.reachable ? health.health ?? null : null,
      healthError: health.error,
      models,
    }
  }

  /** The full config payload the form edits: `.env`, panel defaults, voices. */
  const collectConfig = async (target) => ({
    env: target.env,
    envExists: existsSync(ENV_FILE),
    panel: readPanelFile(),
    voices: await readVoices(target.base),
    customVoices: readVoiceLibrary().voices.map((voice) => ({ id: voice.id, name: voice.name, kind: voice.kind, model: voice.model || '', note: voice.note || '' })),
    defaults: { env: { ...ENV_DEFAULTS }, panel: { ...PANEL_DEFAULTS } },
  })

  /** Official Host/Origin fence plus the authenticated-Peer requirement. */
  const rejectUntrusted = (req, res) => {
    const connection = typeof ctx.get === 'function' ? ctx.get('connection') : undefined
    if (connection === undefined || typeof connection.requestRejection !== 'function') return false
    let rejection
    try {
      rejection = connection.requestRejection(req)
    } catch {
      return false
    }
    if (rejection === undefined) return false
    res.statusCode = rejection
    res.end()
    return true
  }

  const handle = async (req, res) => {
    if (rejectUntrusted(req, res)) return
    let pathname
    try {
      pathname = new URL(String(req.url ?? '/'), 'http://localhost').pathname
    } catch {
      sendJson(res, 400, { ok: false, message: 'bad-request' })
      return
    }
    const action = pathname.slice(ROUTE_PREFIX.length).replace(/^\/+/, '').replace(/\/+$/, '')
    try {
      if (req.method === 'GET' && action === 'state') {
        sendJson(res, 200, await collectState(runtimeTarget()))
        return
      }
      if (req.method === 'GET' && action === 'config') {
        const target = runtimeTarget()
        sendJson(res, 200, await collectConfig(target))
        return
      }
      if (req.method === 'GET' && action === 'speech-input') {
        sendJson(res, 200, await collectSpeechInput(runtimeTarget(), speechService))
        return
      }
      if (req.method === 'POST' && action === 'speech-default') {
        const body = await readJsonBody(req)
        if (body === null || typeof body !== 'object') {
          sendJson(res, 400, { ok: false, message: 'bad-body' })
          return
        }
        if (speechService === undefined || typeof speechService.configure !== 'function') {
          sendJson(res, 503, { ok: false, message: 'no-speech-service' })
          return
        }
        const patch = {}
        if (typeof body.providerId === 'string' && body.providerId !== '') patch.providerId = body.providerId
        if (typeof body.language === 'string' && body.language !== '') patch.language = body.language
        if (Object.keys(patch).length === 0) {
          sendJson(res, 400, { ok: false, message: 'bad-body' })
          return
        }
        try {
          await speechService.configure(patch)
          const snapshot = speechService.snapshot()
          sendJson(res, 200, { ok: true, selection: snapshot.selection })
        } catch (error) {
          sendJson(res, 400, { ok: false, message: error instanceof Error ? error.message : String(error) })
        }
        return
      }
      if (req.method === 'POST' && action === 'config') {
        const body = await readJsonBody(req)
        if (body === null) {
          sendJson(res, 400, { ok: false, message: 'bad-body' })
          return
        }
        const check = validateConfig(body)
        if ('code' in check) {
          sendJson(res, 400, { ok: false, message: check.code, key: check.key ?? null })
          return
        }
        const before = readEnvFile()
        if (Object.keys(check.env).length > 0) writeEnvFile(check.env)
        const panel = Object.keys(check.panel).length > 0 ? writePanelFile(check.panel) : readPanelFile()
        // Key, upstream, timeout and friends are read per request: just
        // refresh the live reference and they apply at once.
        refreshProxyConfig()
        const changedEnv = Object.keys(check.env).filter((key) => before[key] !== check.env[key])
        const needsRebind = changedEnv.some((key) => ENV_REBIND_KEYS.has(key))
        // A managed listener rebinds automatically; anything else serving the
        // port is left alone and reported as needsRestart.
        let restart = null
        if (needsRebind && managedProxy() !== null) {
          const stopped = await stopProxy()
          const started = stopped.ok ? await startOnce(runtimeTarget()) : { ok: false, message: 'not-stopped' }
          restart = { attempted: true, stopped: stopped.ok, started: started.ok, message: started.message }
        }
        const target = runtimeTarget()
        sendJson(res, 200, {
          ok: true,
          changed: { env: changedEnv, panel: Object.keys(check.panel) },
          needsRestart: needsRebind,
          restart,
          state: await collectState(target),
          config: await collectConfig(target),
        })
        return
      }
      if (req.method === 'POST' && action === 'start') {
        const body = await readJsonBody(req)
        if (body === null) {
          sendJson(res, 400, { ok: false, message: 'bad-body' })
          return
        }
        const result = await startOnce(runtimeTarget())
        sendJson(res, result.ok ? 200 : 409, { ...result, state: await collectState(runtimeTarget()) })
        return
      }
      if (req.method === 'POST' && action === 'stop') {
        const body = await readJsonBody(req)
        if (body === null) {
          sendJson(res, 400, { ok: false, message: 'bad-body' })
          return
        }
        const result = await stopProxy()
        sendJson(res, result.ok ? 200 : 409, { ...result, state: await collectState(runtimeTarget()) })
        return
      }
      if (req.method === 'POST' && action === 'tts-test') {
        const body = await readJsonBody(req)
        if (body === null) {
          sendJson(res, 400, { ok: false, message: 'bad-body' })
          return
        }
        const target = runtimeTarget()
        if (!(await probePort(target.host, target.port))) {
          sendJson(res, 409, { ok: false, message: 'not-running' })
          return
        }
        // The page sends its unsaved draft so "changed but not saved" tests
        // what the user actually sees. Only whitelisted keys are honoured
        // and the merge stays in memory: panel.json is never written here.
        const panel = { ...readPanelFile(), ...panelDraftOf(body.panel) }
        const library = readVoiceLibrary()
        sendJson(res, 200, await runTtsSmokeTest(target.base, panel, library))
        return
      }
      if (req.method === 'GET' && action === 'voices/audio') {
        const query = new URL(String(req.url ?? '/'), 'http://localhost').searchParams
        const id = query.get('id') ?? ''
        const library = readVoiceLibrary()
        const voice = library.voices.find((v) => v.id === id)
        if (voice === undefined) {
          sendJson(res, 404, { ok: false, message: 'voice-not-found' })
          return
        }
        if (voice.kind !== 'clone') {
          sendJson(res, 400, { ok: false, message: 'voice-not-clone' })
          return
        }
        const dataUrl = readVoiceSampleDataUrl(id)
        if (dataUrl === null) {
          sendJson(res, 404, { ok: false, message: 'voice-not-found' })
          return
        }
        sendJson(res, 200, { ok: true, dataUrl })
        return
      }
      if (req.method === 'GET' && action === 'voices') {
        const library = readVoiceLibrary()
        const target = runtimeTarget()
        const voices = library.voices.map((voice) => ({
          id: voice.id,
          name: voice.name,
          kind: voice.kind,
          description: voice.description || '',
          sampleName: voice.sampleName || '',
          sampleBytes: voice.sampleBytes || 0,
          createdAt: voice.createdAt,
          model: voice.model || '',
          baseUrl: voice.baseUrl || '',
          apiKey: voice.apiKey || '',
          voice: voice.voice || '',
          extraParams: voice.extraParams ?? null,
          note: voice.note || '',
          call: {
            url: `${target.base}/v1/audio/speech`,
            body: {
              model: voice.model || 'mimo-v2.5-tts',
              input: '你好，这是自定义音色的试听。',
              voice: voice.name,
              response_format: 'mp3',
            },
          },
        }))
        sendJson(res, 200, { ok: true, voices })
        return
      }
      if (req.method === 'POST' && action === 'voices') {
        const body = await readJsonBody(req, MAX_SAMPLE_BYTES * 2)
        if (body === null || typeof body !== 'object') {
          sendJson(res, 400, { ok: false, message: 'bad-body' })
          return
        }
        // v1.5.0: an omitted kind with a model is a mapping entry; the
        // legacy clone/design payloads keep their exact behaviour.
        const kind = body.kind === 'clone' || body.kind === 'design'
          ? body.kind
          : (body.kind === 'mapped' || (body.kind === undefined && typeof body.model === 'string' && body.model.trim() !== '')
            ? 'mapped'
            : null)
        if (kind === null) {
          sendJson(res, 400, { ok: false, message: 'bad-kind' })
          return
        }
        const name = cleanVoiceName(String(body.name ?? ''))
        if (name === null) {
          sendJson(res, 400, { ok: false, message: 'voice-invalid-name' })
          return
        }
        const key = voiceNameKey(name)
        if (RESERVED_VOICE_NAMES.has(key)) {
          sendJson(res, 400, { ok: false, message: 'voice-name-reserved' })
          return
        }
        const library = readVoiceLibrary()
        if (library.voices.some((v) => voiceNameKey(v.name) === key)) {
          sendJson(res, 400, { ok: false, message: 'voice-name-taken' })
          return
        }
        let voice
        if (kind === 'mapped') {
          const mapping = parseVoiceMapping(body, true)
          if (!mapping.ok) {
            sendJson(res, 400, { ok: false, message: mapping.message })
            return
          }
          voice = {
            id: randomUUID(),
            name,
            kind: 'mapped',
            description: '',
            sampleName: '',
            sampleBytes: 0,
            createdAt: new Date().toISOString(),
            ...mapping.value,
          }
        } else if (kind === 'clone') {
          const encoded = typeof body.audioBase64 === 'string' ? body.audioBase64 : ''
          if (encoded === '') {
            sendJson(res, 400, { ok: false, message: 'bad-base64' })
            return
          }
          const bytes = Buffer.from(encoded, 'base64')
          if (bytes.toString('base64') !== encoded) {
            sendJson(res, 400, { ok: false, message: 'bad-base64' })
            return
          }
          if (bytes.length === 0 || bytes.length > MAX_SAMPLE_BYTES) {
            sendJson(res, 400, { ok: false, message: 'bad-size' })
            return
          }
          const wave = normalizeWave(bytes)
          if (!wave.ok) {
            sendJson(res, 400, { ok: false, message: wave.message })
            return
          }
          const rawName = typeof body.sampleName === 'string' && body.sampleName.trim() !== ''
            ? body.sampleName.trim()
            : 'sample.wav'
          const sampleName = rawName.replace(/[^\w.\-一-鿿 ]+/g, '').slice(0, 120) || 'sample.wav'
          voice = {
            id: randomUUID(),
            name,
            kind: 'clone',
            description: typeof body.description === 'string' ? body.description : '',
            sampleName,
            sampleBytes: wave.audio.length,
            createdAt: new Date().toISOString(),
          }
          writeVoiceSample(voice.id, wave)
        } else {
          const description = typeof body.description === 'string' ? body.description.trim() : ''
          if (description === '' || description.length > 2000) {
            sendJson(res, 400, { ok: false, message: 'description-missing' })
            return
          }
          voice = {
            id: randomUUID(),
            name,
            kind: 'design',
            description,
            sampleName: '',
            sampleBytes: 0,
            createdAt: new Date().toISOString(),
          }
        }
        writeVoiceLibrary([...library.voices, voice])
        sendJson(res, 200, { ok: true, voice })
        return
      }
      if (req.method === 'PUT' && action === 'voices') {
        const body = await readJsonBody(req)
        if (body === null || typeof body !== 'object') {
          sendJson(res, 400, { ok: false, message: 'bad-body' })
          return
        }
        const library = readVoiceLibrary()
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const index = library.voices.findIndex((v) => v.id === id)
        if (index === -1) {
          sendJson(res, 404, { ok: false, message: 'voice-not-found' })
          return
        }
        const existing = library.voices[index]
        let newName = existing.name
        if ('name' in body) {
          const cleaned = cleanVoiceName(String(body.name ?? ''))
          if (cleaned === null) {
            sendJson(res, 400, { ok: false, message: 'voice-invalid-name' })
            return
          }
          const nameKey = voiceNameKey(cleaned)
          if (RESERVED_VOICE_NAMES.has(nameKey)) {
            sendJson(res, 400, { ok: false, message: 'voice-name-reserved' })
            return
          }
          if (library.voices.some((v, i) => i !== index && voiceNameKey(v.name) === nameKey)) {
            sendJson(res, 400, { ok: false, message: 'voice-name-taken' })
            return
          }
          newName = cleaned
        }
        let newDescription = existing.description
        if ('description' in body) {
          newDescription = body.description === null ? '' : String(body.description).trim()
          if (newDescription.length > 2000) {
            sendJson(res, 400, { ok: false, message: 'description-missing' })
            return
          }
        }
        if (existing.kind === 'design' && newDescription === '') {
          sendJson(res, 400, { ok: false, message: 'description-missing' })
          return
        }
        const voice = { ...existing, name: newName, description: newDescription }
        // v1.5.0 mapping fields ride along when the form sends them: a
        // legacy entry that gains a model becomes a mapping entry, while a
        // mapping entry can never drop its required model.
        const hasMapping = ['model', 'baseUrl', 'apiKey', 'voice', 'extraParams', 'note'].some((key) => key in body)
        if (hasMapping) {
          // Only keys the request actually carries are rewritten, so a
          // note-only or name-only edit can never blank the binding; a
          // mapped entry may drop its model only by not sending it at all.
          const mapping = parseVoiceMapping(body, existing.kind === 'mapped' && 'model' in body)
          if (!mapping.ok) {
            sendJson(res, 400, { ok: false, message: mapping.message })
            return
          }
          for (const key of ['model', 'baseUrl', 'apiKey', 'voice', 'extraParams', 'note']) {
            if (key in body) voice[key] = mapping.value[key]
          }
          if (existing.kind !== 'mapped' && typeof body.model === 'string' && body.model.trim() !== '') {
            voice.kind = 'mapped'
          }
        }
        library.voices[index] = voice
        writeVoiceLibrary(library.voices)
        sendJson(res, 200, { ok: true, voice })
        return
      }
      if (req.method === 'DELETE' && action === 'voices') {
        const body = await readJsonBody(req)
        if (body === null || typeof body !== 'object') {
          sendJson(res, 400, { ok: false, message: 'bad-body' })
          return
        }
        const library = readVoiceLibrary()
        const id = typeof body.id === 'string' ? body.id.trim() : ''
        const index = library.voices.findIndex((v) => v.id === id)
        if (index === -1) {
          sendJson(res, 404, { ok: false, message: 'voice-not-found' })
          return
        }
        library.voices.splice(index, 1)
        writeVoiceLibrary(library.voices)
        deleteVoiceSample(id)
        sendJson(res, 200, { ok: true })
        return
      }
      if (req.method === 'GET' && action === 'voice-sample') {
        // The reference audio itself never round-trips through the browser;
        // only its metadata does, so the page can show what is stored.
        if (!existsSync(SAMPLE_FILE)) {
          sendJson(res, 200, { present: false, bytes: 0, name: '' })
          return
        }
        const stat = readPanelFile()
        sendJson(res, 200, {
          present: true,
          bytes: Number(stat.sampleBytes) || 0,
          name: typeof stat.sampleName === 'string' ? stat.sampleName : '',
        })
        return
      }
      if (req.method === 'GET' && action === 'voice-sample-audio') {
        // Same handler (same fence and origin checks) as every route above;
        // the page needs the bytes only to build a local <audio> source.
        const dataUrl = readSampleDataUrl()
        if (dataUrl === null) {
          sendJson(res, 404, { ok: false, message: 'no-sample' })
          return
        }
        sendJson(res, 200, { ok: true, dataUrl })
        return
      }
      if (req.method === 'POST' && action === 'voice-sample') {
        const body = await readJsonBody(req, MAX_SAMPLE_BYTES * 2)
        if (body === null || typeof body !== 'object') {
          sendJson(res, 400, { ok: false, message: 'bad-body' })
          return
        }
        const encoded = typeof body.audioBase64 === 'string' ? body.audioBase64 : ''
        if (encoded === '') {
          sendJson(res, 400, { ok: false, message: 'bad-body' })
          return
        }
        const bytes = Buffer.from(encoded, 'base64')
        if (bytes.toString('base64') !== encoded) {
          sendJson(res, 400, { ok: false, message: 'bad-base64' })
          return
        }
        if (bytes.length === 0 || bytes.length > MAX_SAMPLE_BYTES) {
          sendJson(res, 400, { ok: false, message: 'bad-size' })
          return
        }
        const wave = normalizeWave(bytes)
        if (!wave.ok) {
          sendJson(res, 400, { ok: false, message: wave.message })
          return
        }
        const rawName = typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim() : 'sample.wav'
        const name = rawName.replace(/[^\w.\-一-鿿 ]+/g, '').slice(0, 120) || 'sample.wav'
        try {
          mkdirSync(DATA_DIR, { recursive: true })
          writeFileSync(SAMPLE_FILE, wave.audio)
        } catch (error) {
          sendJson(res, 500, { ok: false, message: 'sample-write-failed', error: error instanceof Error ? error.message : String(error) })
          return
        }
        writePanelFile({ sampleName: name, sampleBytes: wave.audio.length })
        sendJson(res, 200, {
          ok: true,
          bytes: wave.audio.length,
          seconds: wave.seconds,
          name,
          converted: wave.converted,
          source: wave.source,
        })
        return
      }
      if (req.method === 'DELETE' && action === 'voice-sample') {
        try {
          if (existsSync(SAMPLE_FILE)) unlinkSync(SAMPLE_FILE)
        } catch (error) {
          sendJson(res, 500, { ok: false, message: 'sample-delete-failed', error: error instanceof Error ? error.message : String(error) })
          return
        }
        writePanelFile({ sampleName: '', sampleBytes: 0 })
        sendJson(res, 200, { ok: true })
        return
      }
      if (req.method === 'POST' && action === 'asr-test') {
        const body = await readJsonBody(req, MAX_SAMPLE_BYTES * 2)
        if (body === null || typeof body !== 'object') {
          sendJson(res, 400, { ok: false, message: 'bad-body' })
          return
        }
        const target = runtimeTarget()
        if (!(await probePort(target.host, target.port))) {
          sendJson(res, 409, { ok: false, message: 'not-running' })
          return
        }
        const encoded = typeof body.audioBase64 === 'string' ? body.audioBase64 : ''
        const audio = Buffer.from(encoded, 'base64')
        if (encoded === '' || audio.toString('base64') !== encoded) {
          sendJson(res, 400, { ok: false, message: 'bad-base64' })
          return
        }
        const wave = normalizeWave(audio)
        if (!wave.ok) {
          sendJson(res, 400, { ok: false, message: wave.message })
          return
        }
        const language = SPEECH_LANGUAGES.includes(String(body.language)) ? String(body.language) : 'auto'
        const prompt = typeof body.prompt === 'string' ? body.prompt.slice(0, 1000) : ''
        const result = await transcribeAsr(target.base, wave.audio, language, prompt)
        if (result.ok) {
          result.seconds = wave.seconds
          result.source = wave.source
        }
        sendJson(res, result.ok ? 200 : (result.status === 409 ? 409 : 502), result)
        return
      }
      if (action === 'state' || action === 'speech-input' || action === 'voice-sample' || action === 'voice-sample-audio') {
        sendMethodNotAllowed(res, action === 'voice-sample' ? 'GET, POST, DELETE' : 'GET')
        return
      }
      if (action === 'voices') {
        sendMethodNotAllowed(res, 'GET, POST, PUT, DELETE')
        return
      }
      if (action === 'voices/audio') {
        sendMethodNotAllowed(res, 'GET')
        return
      }
      if (action === 'config') {
        sendMethodNotAllowed(res, 'GET, POST')
        return
      }
      if (action === '' || action === 'start' || action === 'stop' || action === 'tts-test' || action === 'asr-test' || action === 'speech-default') {
        sendMethodNotAllowed(res, 'POST')
        return
      }
      sendJson(res, 404, { ok: false, message: 'not-found' })
    } catch (error) {
      sendJson(res, 500, { ok: false, message: 'internal', error: error instanceof Error ? error.message : String(error) })
    }
  }

  // One effect owns the route and the embedded proxy: unloading the plugin
  // releases both, and a request never observes a half-registered route.
  ctx.effect(() => {
    const disposeRoute = webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler: handle })
    return () => {
      disposeRoute()
      const proxy = state.proxy
      state.proxy = null
      if (proxy !== null) void proxy.close()
    }
  }, 'mimo-proxy-panel: /mimo-proxy routes and embedded proxy')

  // Fire and forget: apply must not block DSH startup on a port probe.
  void autoStart()
}
