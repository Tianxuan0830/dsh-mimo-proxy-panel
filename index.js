/**
 * MiMo proxy panel — Host half.
 *
 * Everything that must happen outside the browser lives here:
 *  - claims same-origin `/mimo-proxy` routes on the DSH Web server, so the
 *    Settings page never talks to the proxy cross-origin (no CORS involved);
 *  - reads and writes the proxy's `.env` (API key, upstream, port, timeout)
 *    and the panel's own TTS test defaults, so the page can edit them;
 *  - asks the local OpenAI-compatible proxy at 127.0.0.1 for health, model
 *    list, voice presets and one TTS smoke test;
 *  - spawns and stops the proxy process it started itself, never touching a
 *    process another user started. Saving a new `.env` value restarts a
 *    managed proxy so the change actually takes effect.
 *
 * The proxy checkout path can be overridden with MIMO_PROXY_DIR; every other
 * setting lives in the proxy's own `.env` and is edited through the page.
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { join } from 'node:path'

/** Route prefix claimed on the DSH Web server; the Client fetches it same-origin. */
const ROUTE_PREFIX = '/mimo-proxy'
const PROXY_DIR = process.env.MIMO_PROXY_DIR || 'D:\\接受\\Deepseek Work\\mimo-openai-proxy'
const PROXY_SCRIPT = 'server.mjs'
const ENV_FILE = join(PROXY_DIR, '.env')
const PANEL_FILE = join(PROXY_DIR, 'panel.json')
/** voiceclone reference sample stored next to panel.json, written only by the Host. */
const SAMPLE_FILE = join(PROXY_DIR, 'voice-sample.wav')
const HEALTH_TIMEOUT_MS = 4000
const TTS_TIMEOUT_MS = 90000
const ASR_TIMEOUT_MS = 180000
const STARTUP_WAIT_MS = 12000
const STARTUP_POLL_MS = 250
const STOP_WAIT_MS = 4000
const MAX_BODY_BYTES = 64 * 1024
/** Upload cap for the voiceclone reference sample (MiMo accepts up to 10 MB). */
const MAX_SAMPLE_BYTES = 10 * 1024 * 1024

/** This bundle's speech provider id: the recognizer that calls the local proxy. */
const PROXY_PROVIDER_ID = 'mimo-proxy-asr'
/** MiMo ASR accepts only these hints; the DSH default is `auto`. */
const SPEECH_LANGUAGES = ['auto', 'zh', 'en']
const ASR_MODEL = 'mimo-v2.5-asr'

/** `.env` keys the page may edit, and their defaults (mirroring server.mjs). */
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

/** Keys whose new value only reaches the running proxy after a restart. */
const ENV_RESTART_KEYS = new Set(['MIMO_API_KEY', 'MIMO_BASE_URL', 'HOST', 'PORT', 'MIMO_TIMEOUT_MS', 'MAX_BODY_BYTES', 'LOG_VERBOSE'])

/** The proxy's own env vars are cleared before spawn so `.env` always wins. */
const PROXY_ENV_KEYS = Object.keys(ENV_DEFAULTS)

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
/* Configuration files: the proxy's .env and the panel's panel.json     */
/* ------------------------------------------------------------------ */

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
  writeFileSync(PANEL_FILE, `${JSON.stringify(panel, null, 2)}\n`, 'utf8')
  return panel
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
    if (key === 'ttsModel') {
      if (typeof value !== 'string' || !TTS_MODELS.includes(value)) return { code: 'bad-value', key }
      panel[key] = value
    } else if (key === 'format') {
      if (typeof value !== 'string' || !TTS_FORMATS.includes(value)) return { code: 'bad-value', key }
      panel[key] = value
    } else if (key === 'voice') {
      if (typeof value !== 'string' || value === '' || value.length > 4096) return { code: 'bad-value', key }
      panel[key] = value
    } else if (key === 'voiceDesignPrompt') {
      if (typeof value !== 'string' || value === '' || value.length > 2000) return { code: 'bad-value', key }
      panel[key] = value
    } else if (key === 'instructions') {
      if (typeof value !== 'string' || value.length > 2000) return { code: 'bad-value', key }
      panel[key] = value
    } else if (key === 'optimizeTextPreview') {
      if (typeof value !== 'boolean') return { code: 'bad-value', key }
      panel[key] = value
    } else if (key === 'asrPrompt') {
      if (typeof value !== 'string' || value.length > 1000) return { code: 'bad-value', key }
      panel[key] = value
    } else if (key === 'asrLanguage') {
      if (typeof value !== 'string' || !SPEECH_LANGUAGES.includes(value)) return { code: 'bad-value', key }
      panel[key] = value
    } else if (key === 'speed') {
      const n = Number(value)
      if (!Number.isFinite(n) || n < 0.25 || n > 4) return { code: 'bad-value', key }
      panel[key] = Math.round(n * 100) / 100
    } else if (key === 'testText') {
      if (typeof value !== 'string' || value.trim() === '' || value.length > 2000) return { code: 'bad-value', key }
      panel[key] = value
    }
  }
  return { env, panel }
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
/* Proxy readers                                                        */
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

/**
 * Assemble the `/v1/audio/speech` body the way the model's own manual says:
 * preset voices for `mimo-v2.5-tts`, the reference sample for `voiceclone`,
 * and the voice description plus the optional text-polish flag for
 * `voicedesign` (which rejects a preset voice outright).
 * @param panel - the saved panel defaults.
 * @returns the request body, or null when a required model input is missing.
 */
function buildTtsBody(panel) {
  const model = TTS_MODELS.includes(panel.ttsModel) ? panel.ttsModel : 'mimo-v2.5-tts'
  const body = {
    model,
    input: String(panel.testText ?? ''),
    response_format: panel.format === 'wav' ? 'wav' : 'mp3',
    speed: Number(panel.speed) || 1,
  }
  const instructions = typeof panel.instructions === 'string' ? panel.instructions.trim() : ''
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
    body.voice = String(panel.voice ?? '') || 'mimo_default'
  }
  return body
}

/** POST one TTS request using the panel's saved defaults. */
async function runTtsSmokeTest(base, panel) {
  const started = Date.now()
  const body = buildTtsBody(panel)
  if (body === null) {
    // A missing model-specific input is a configuration problem, not a
    // transport failure; say so before touching the network.
    return {
      ok: false,
      status: 0,
      elapsedMs: 0,
      bytes: 0,
      error: panel.ttsModel === 'mimo-v2.5-tts-voiceclone'
        ? 'reference-sample-missing'
        : 'voice-design-description-missing',
    }
  }
  try {
    const response = await fetch(`${base}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TTS_TIMEOUT_MS),
    })
    const bytes = (await response.arrayBuffer()).byteLength
    return { ok: response.ok, status: response.status, elapsedMs: Date.now() - started, bytes }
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
 * Validate a WAV the way the DSH Remote consumer does: canonical header,
 * consistent length, and a sample rate MiMo's ASR accepts.
 * @param audio - complete file bytes.
 * @returns `{ ok: true, seconds }` or `{ ok: false, message }`.
 */
function validateWave(audio) {
  if (audio.length < 44) return { ok: false, message: 'wave-too-short' }
  const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength)
  const tag = (offset) => String.fromCharCode(
    view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3))
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return { ok: false, message: 'wave-not-riff' }
  let pos = 12
  let fmt = null
  let dataBytes = 0
  while (pos + 8 <= audio.length) {
    const id = tag(pos)
    const size = view.getUint32(pos + 4, true)
    const body = pos + 8
    if (body + size > audio.length) return { ok: false, message: 'wave-truncated' }
    if (id === 'fmt ') {
      fmt = {
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      }
    } else if (id === 'data') {
      dataBytes = size
    }
    pos = body + size + (size % 2)
  }
  if (fmt === null) return { ok: false, message: 'wave-no-fmt' }
  if (fmt.channels !== 1) return { ok: false, message: 'wave-not-mono' }
  if (fmt.sampleRate !== 8000 && fmt.sampleRate !== 16000 && fmt.sampleRate !== 24000) {
    return { ok: false, message: 'wave-bad-rate' }
  }
  const bytesPerFrame = fmt.channels * (fmt.bitsPerSample / 8)
  if (bytesPerFrame === 0 || fmt.bitsPerSample % 8 !== 0) return { ok: false, message: 'wave-bad-fmt' }
  if (dataBytes === 0 || dataBytes % bytesPerFrame !== 0) return { ok: false, message: 'wave-bad-data' }
  return { ok: true, seconds: dataBytes / bytesPerFrame / fmt.sampleRate }
}

/**
 * Send one recording to the local proxy's OpenAI-compatible transcription
 * endpoint; the proxy wraps the MiMo ASR model.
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
 * subsystem: one cloud recognizer that forwards recordings to the local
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
      const wave = validateWave(input.audio)
      if (!wave.ok) throw new Error(`Unsupported recording format (${wave.message})`)
      const panel = readPanelFile()
      const hint = typeof panel.asrPrompt === 'string' ? panel.asrPrompt : ''
      const result = await transcribeAsr(target.base, input.audio, input.language, hint)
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
 * Claim `/mimo-proxy` and own the proxy child process for this plugin fiber.
 * @param ctx - the Host plugin context.
 */
export function apply(ctx) {
  const webServer = ctx.webServer
  const state = { child: null, startedAt: 0 }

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

  /** The child this plugin started, only while it is still alive. */
  const managedChild = () => (state.child !== null && state.child.exitCode === null ? state.child : null)

  /** Stop the managed child, if any, and forget it. */
  const stopChild = async () => {
    const child = state.child
    if (child === null) return { ok: false, message: 'not-managed' }
    state.child = null
    if (child.exitCode !== null) return { ok: false, message: 'not-running' }
    await new Promise((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        resolve()
      }
      child.once('exit', finish)
      try {
        child.kill()
      } catch {
        finish()
      }
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          // The process already went away between the two attempts.
        }
        finish()
      }, STOP_WAIT_MS)
      if (typeof timer.unref === 'function') timer.unref()
    })
    return { ok: true, message: 'stopped' }
  }

  /**
   * Start the proxy once against the current `.env` target. A managed child
   * on an old port is stopped first, so a port change never leaks a process.
   * @param target - from runtimeTarget().
   */
  const startProxy = async (target) => {
    const existing = managedChild()
    if (existing !== null) {
      if (await probePort(target.host, target.port)) return { ok: false, message: 'already-running' }
      await stopChild()
    } else if (await probePort(target.host, target.port)) {
      return { ok: false, message: 'port-in-use' }
    }
    if (!existsSync(join(PROXY_DIR, PROXY_SCRIPT))) return { ok: false, message: 'script-missing' }
    // Electron's own executable runs Node scripts with ELECTRON_RUN_AS_NODE=1;
    // a plain `dsh web` process already is a Node executable. The proxy's own
    // env vars are cleared so its .env file is the single source of truth.
    const executable = process.env.DSH_NODE_EXECUTABLE || process.execPath
    const childEnv = { ...process.env }
    for (const key of PROXY_ENV_KEYS) delete childEnv[key]
    let child
    try {
      child = spawn(executable, [PROXY_SCRIPT], {
        cwd: PROXY_DIR,
        env: { ...childEnv, ELECTRON_RUN_AS_NODE: '1' },
        stdio: 'ignore',
        windowsHide: true,
      })
    } catch (error) {
      return { ok: false, message: 'spawn-failed', error: error instanceof Error ? error.message : String(error) }
    }
    state.child = child
    state.startedAt = Date.now()
    let exited = null
    child.once('exit', (code, signal) => {
      exited = { code, signal }
      if (state.child === child) state.child = null
    })
    child.once('error', (error) => {
      exited = { code: null, signal: null, error: error instanceof Error ? error.message : String(error) }
    })
    const deadline = Date.now() + STARTUP_WAIT_MS
    while (Date.now() < deadline) {
      if (exited !== null) return { ok: false, message: 'exited', exit: exited }
      if (await probePort(target.host, target.port)) return { ok: true, message: 'started' }
      await new Promise((resolve) => setTimeout(resolve, STARTUP_POLL_MS))
    }
    await stopChild()
    return { ok: false, message: 'timeout' }
  }

  /**
   * One in-flight start shared by the auto-start below and the page's own
   * Start/restart actions, so a click during boot never spawns a second
   * server.mjs against the same port.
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
   * Bring the proxy up once per DSH start, in the background: voice input and
   * the panel are dead until something listens on the proxy port, and nothing
   * else starts it. An externally started proxy is detected by the probe and
   * left untouched, exactly like the Start button would.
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

  /** Everything the panel renders, assembled on the Host. */
  const collectState = async (target) => {
    const [portOpen, health] = await Promise.all([probePort(target.host, target.port), readHealth(target.base)])
    const models = portOpen && health.reachable ? await readModels(target.base) : []
    const child = managedChild()
    return {
      proxy: {
        baseUrl: target.base,
        host: target.host,
        port: target.port,
        dir: PROXY_DIR,
        managed: child !== null,
        pid: child === null ? null : child.pid ?? null,
        startedAt: child === null ? null : state.startedAt,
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
        const changedEnv = Object.keys(check.env).filter((key) => ENV_RESTART_KEYS.has(key) && before[key] !== check.env[key])
        const needsRestart = changedEnv.length > 0
        // A managed proxy picks up the new .env immediately; anything else the
        // page cannot restart is left alone and reported as needsRestart.
        let restart = null
        if (needsRestart && managedChild() !== null) {
          const stopped = await stopChild()
          const started = stopped.ok ? await startOnce(runtimeTarget()) : { ok: false, message: 'not-stopped' }
          restart = { attempted: true, stopped: stopped.ok, started: started.ok, message: started.message }
        }
        const target = runtimeTarget()
        sendJson(res, 200, {
          ok: true,
          changed: { env: changedEnv, panel: Object.keys(check.panel) },
          needsRestart,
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
        const result = await stopChild()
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
        sendJson(res, 200, await runTtsSmokeTest(target.base, readPanelFile()))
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
        const wave = validateWave(bytes)
        if (!wave.ok) {
          sendJson(res, 400, { ok: false, message: wave.message })
          return
        }
        const rawName = typeof body.name === 'string' && body.name.trim() !== '' ? body.name.trim() : 'sample.wav'
        const name = rawName.replace(/[^\w.\-一-鿿 ]+/g, '').slice(0, 120) || 'sample.wav'
        try {
          writeFileSync(SAMPLE_FILE, bytes)
        } catch (error) {
          sendJson(res, 500, { ok: false, message: 'sample-write-failed', error: error instanceof Error ? error.message : String(error) })
          return
        }
        writePanelFile({ sampleName: name, sampleBytes: bytes.length })
        sendJson(res, 200, { ok: true, bytes: bytes.length, seconds: wave.seconds, name })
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
        const wave = validateWave(audio)
        if (!wave.ok) {
          sendJson(res, 400, { ok: false, message: wave.message })
          return
        }
        const language = SPEECH_LANGUAGES.includes(String(body.language)) ? String(body.language) : 'auto'
        const prompt = typeof body.prompt === 'string' ? body.prompt.slice(0, 1000) : ''
        const result = await transcribeAsr(target.base, audio, language, prompt)
        sendJson(res, result.ok ? 200 : (result.status === 409 ? 409 : 502), result)
        return
      }
      if (action === 'state' || action === 'speech-input' || action === 'voice-sample') {
        sendMethodNotAllowed(res, action === 'voice-sample' ? 'GET, POST, DELETE' : 'GET')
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

  // One effect owns the route and the child process: unloading the plugin
  // releases both, and a request never observes a half-registered route.
  ctx.effect(() => {
    const disposeRoute = webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler: handle })
    return () => {
      disposeRoute()
      const child = state.child
      state.child = null
      if (child !== null && child.exitCode === null) {
        try {
          child.kill()
        } catch {
          // Already gone; disposal is best effort.
        }
      }
    }
  }, 'mimo-proxy-panel: /mimo-proxy routes and child process')

  // Fire and forget: apply must not block DSH startup on a 12 s port poll.
  void autoStart()
}
