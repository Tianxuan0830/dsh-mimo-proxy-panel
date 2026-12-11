/**
 * MiMo OpenAI-compatible proxy — embedded core.
 *
 * The full proxy implementation of `mimo-openai-proxy/server.mjs`, rebuilt as
 * an embeddable module for this bundle: the Host half owns one instance per
 * plugin fiber, so installing the bundle is enough — no separate checkout,
 * no spawned process, no runtime beyond the Harness itself.
 *
 * Differences from the standalone server:
 *  - configuration is injected (`config` reference) instead of read from `.env`,
 *    so the panel's saved settings take effect without a restart;
 *  - logging is injected (`log`), quiet by default;
 *  - `createProxyServer()` returns `listen`/`close` handles instead of calling
 *    `server.listen` and installing signal handlers.
 *
 * The wire protocol is unchanged: GET /health, /v1/models, /v1/audio/voices,
 * POST /v1/audio/transcriptions (Whisper-compatible), POST /v1/audio/speech
 * (OpenAI TTS-compatible), all translated to MiMo's chat/completions shape.
 */

import http from 'node:http'

/* ------------------------------------------------------------------ */
/* Models and voice metadata                                            */
/* ------------------------------------------------------------------ */

const AUDIO_MODELS = [
  { id: 'mimo-v2.5-asr', kind: 'asr', owned_by: 'xiaomi' },
  { id: 'mimo-v2.5-tts', kind: 'tts', owned_by: 'xiaomi' },
  { id: 'mimo-v2.5-tts-voiceclone', kind: 'tts-clone', owned_by: 'xiaomi' },
  { id: 'mimo-v2.5-tts-voicedesign', kind: 'tts-design', owned_by: 'xiaomi' },
]
const MODEL_IDS = new Set(AUDIO_MODELS.map((m) => m.id))

/** MiMo preset voices (mimo-v2.5-tts only). */
const PRESET_VOICES = [
  { id: 'mimo_default', name: 'MiMo-默认', lang: '随集群', gender: '—', note: '中国集群默认=冰糖，其他集群默认=Mia' },
  { id: '冰糖', name: '冰糖', lang: '中文', gender: '女' },
  { id: '茉莉', name: '茉莉', lang: '中文', gender: '女' },
  { id: '苏打', name: '苏打', lang: '中文', gender: '男' },
  { id: '白桦', name: '白桦', lang: '中文', gender: '男' },
  { id: 'Mia', name: 'Mia', lang: '英文', gender: '女' },
  { id: 'Chloe', name: 'Chloe', lang: '英文', gender: '女' },
  { id: 'Milo', name: 'Milo', lang: '英文', gender: '男' },
  { id: 'Dean', name: 'Dean', lang: '英文', gender: '男' },
]
const PRESET_VOICE_IDS = new Set(PRESET_VOICES.map((v) => v.id.toLowerCase()))

/** OpenAI voice names → closest MiMo preset voice. */
const OPENAI_VOICE_ALIAS = {
  alloy: 'mimo_default',
  echo: '苏打',
  fable: 'Chloe',
  onyx: '白桦',
  nova: '冰糖',
  shimmer: '茉莉',
  ballad: 'Chloe',
  ash: 'Dean',
  coral: '冰糖',
  sage: '茉莉',
  verse: 'Milo',
}

/** OpenAI response_format → MiMo audio.format. */
const FORMAT_MAP = {
  mp3: { mimo: 'mp3', mime: 'audio/mpeg', ext: 'mp3' },
  wav: { mimo: 'wav', mime: 'audio/wav', ext: 'wav' },
  pcm: { mimo: 'pcm16', mime: 'audio/pcm', ext: 'pcm' },
}
const UNSUPPORTED_TTS_FORMATS = new Set(['opus', 'aac', 'flac'])
const UNSUPPORTED_ASR_FORMATS = new Set(['mp4', 'm4a', 'webm', 'ogg', 'flac', 'opus', 'aac'])

/* ------------------------------------------------------------------ */
/* Errors and transport helpers                                         */
/* ------------------------------------------------------------------ */

export class ApiError extends Error {
  constructor(message, status = 400, type = 'invalid_request_error', param = null, code = null) {
    super(message)
    this.status = status
    this.type = type
    this.param = param
    this.code = code
  }
}

function sendJson(res, status, obj) {
  const buf = Buffer.from(JSON.stringify(obj))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': buf.length,
    'Access-Control-Allow-Origin': '*',
  })
  res.end(buf)
}

function sendError(res, err) {
  const status = err instanceof ApiError ? err.status : 500
  const type = err instanceof ApiError ? err.type : 'internal_error'
  const body = {
    error: {
      message: err.message || 'internal error',
      type,
      param: err instanceof ApiError ? err.param : null,
      code: err instanceof ApiError ? err.code : null,
    },
  }
  sendJson(res, status, body)
}

/** Read a request body with a size cap. */
function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > maxBytes) {
        reject(new ApiError(`请求体超过上限 ${maxBytes} 字节`, 413, 'invalid_request_error'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/**
 * Parse multipart/form-data without dependencies.
 * @returns `{ fields: {name: string}, files: {name: {filename, contentType, data: Buffer}} }`.
 */
function parseMultipart(buf, boundary) {
  const fields = {}
  const files = {}
  const delim = Buffer.from(`--${boundary}`)
  let pos = buf.indexOf(delim)
  if (pos === -1) throw new ApiError('multipart 格式错误：未找到 boundary', 400)

  while (pos !== -1) {
    let start = pos + delim.length
    // The closing marker "--" ends the body.
    if (buf[start] === 0x2d && buf[start + 1] === 0x2d) break
    if (buf[start] === 0x0d && buf[start + 1] === 0x0a) start += 2
    const next = buf.indexOf(delim, start)
    if (next === -1) break
    let end = next
    if (buf[end - 2] === 0x0d && buf[end - 1] === 0x0a) end -= 2
    const part = buf.subarray(start, end)

    const headerEnd = part.indexOf('\r\n\r\n')
    const headerStr = headerEnd === -1 ? part.toString('utf8') : part.subarray(0, headerEnd).toString('utf8')
    const content = headerEnd === -1 ? Buffer.alloc(0) : part.subarray(headerEnd + 4)

    const nameMatch = headerStr.match(/name="([^"]*)"/i)
    if (nameMatch) {
      const name = nameMatch[1]
      const fileMatch = headerStr.match(/filename="([^"]*)"/i)
      const typeMatch = headerStr.match(/content-type:\s*([^\r\n]+)/i)
      if (fileMatch) {
        files[name] = {
          filename: fileMatch[1] || name,
          contentType: (typeMatch ? typeMatch[1] : 'application/octet-stream').trim(),
          data: content,
        }
      } else {
        fields[name] = content.toString('utf8')
      }
    }
    pos = next
  }
  return { fields, files }
}

/** Detect the audio format from magic bytes. */
function detectAudioFormat(buf) {
  if (!buf || buf.length < 12) return null
  const ascii = (o, n) => buf.subarray(o, o + n).toString('latin1')
  if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WAVE') return { format: 'wav', mime: 'audio/wav' }
  if (ascii(0, 4) === 'fLaC') return { format: 'flac', mime: 'audio/flac' }
  if (ascii(0, 4) === 'OggS') return { format: 'ogg', mime: 'audio/ogg' }
  if (ascii(4, 4) === 'ftyp') return { format: 'm4a', mime: 'audio/mp4' }
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return { format: 'webm', mime: 'audio/webm' }
  // MP3: ID3 tag or MPEG frame sync.
  if (ascii(0, 3) === 'ID3') return { format: 'mp3', mime: 'audio/mpeg' }
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return { format: 'mp3', mime: 'audio/mpeg' }
  return null
}

/** Decode a data URL or plain base64 string into bytes. */
function decodeBase64MaybeDataUrl(s) {
  if (typeof s !== 'string') return null
  const m = s.match(/^data:([^;,]+)?(?:;base64)?,(.*)$/s)
  if (m) {
    const mime = m[1] || null
    return { mime, data: Buffer.from(m[2], 'base64') }
  }
  try {
    return { mime: null, data: Buffer.from(s, 'base64') }
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* Upstream calls                                                       */
/* ------------------------------------------------------------------ */

/** POST one JSON payload to MiMo's chat/completions endpoint. */
async function callMiMo(cfg, payload) {
  const url = `${cfg.baseUrl}/chat/completions`
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), cfg.timeoutMs)
  const started = Date.now()
  let res
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'api-key': cfg.apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: ac.signal,
    })
  } catch (e) {
    clearTimeout(timer)
    if (e?.name === 'AbortError') throw new ApiError(`MiMo 上游超时（${cfg.timeoutMs}ms）`, 504, 'upstream_timeout')
    throw new ApiError(`无法连接 MiMo 上游：${e?.message || e}`, 502, 'upstream_error')
  }
  const text = await res.text()
  clearTimeout(timer)
  const ms = Date.now() - started
  if (cfg.verbose) cfg.log(`  ← upstream ${res.status} ${ms}ms ${text.slice(0, 200)}`)
  if (!res.ok) {
    let msg = text
    let code = null
    let param = null
    try {
      const j = JSON.parse(text)
      msg = j?.error?.message || j?.error?.msg || j?.message || text
      code = j?.error?.code || j?.code || null
      param = j?.error?.param || null
    } catch { /* keep the raw text */ }
    const type = res.status === 401 || res.status === 403 ? 'authentication_error'
      : res.status === 404 ? 'not_found_error'
      : res.status === 429 ? 'rate_limit_error'
      : 'upstream_error'
    // The upstream puts the useful detail in `param` when `message` is terse.
    const detail = param ? `${String(msg).slice(0, 500)}（${String(param).slice(0, 200)}）` : String(msg).slice(0, 500)
    throw new ApiError(`MiMo 上游返回 ${res.status}：${detail}`, res.status, type, null, code)
  }
  try {
    return JSON.parse(text)
  } catch {
    throw new ApiError(`MiMo 上游返回了非 JSON 响应：${text.slice(0, 200)}`, 502, 'upstream_error')
  }
}

/** Streaming upstream call (SSE), yielding parsed JSON chunks. */
async function* streamMiMo(cfg, payload) {
  const url = `${cfg.baseUrl}/chat/completions`
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), cfg.timeoutMs)
  let res
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'api-key': cfg.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, stream: true }),
      signal: ac.signal,
    })
  } catch (e) {
    clearTimeout(timer)
    throw new ApiError(`无法连接 MiMo 上游：${e?.message || e}`, 502, 'upstream_error')
  }
  if (!res.ok) {
    const text = await res.text()
    clearTimeout(timer)
    throw new ApiError(`MiMo 上游返回 ${res.status}：${text.slice(0, 300)}`, res.status, 'upstream_error')
  }
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buf += decoder.decode(value, { stream: true })
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '')
        buf = buf.slice(i + 1)
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (!data || data === '[DONE]') continue
        try { yield JSON.parse(data) } catch { /* skip a malformed chunk */ }
      }
    }
  } finally {
    clearTimeout(timer)
    try { reader.releaseLock() } catch { /* noop */ }
  }
}

/* ------------------------------------------------------------------ */
/* Request normalization                                                */
/* ------------------------------------------------------------------ */

const LANG_MAP = {
  auto: 'auto', zh: 'zh', en: 'en',
  chinese: 'zh', '中文': 'zh', cmn: 'zh', 'zh-cn': 'zh', zh_cn: 'zh', mandarin: 'zh',
  english: 'en', '英文': 'en', eng: 'en', 'en-us': 'en',
}

function normalizeLanguage(v) {
  if (!v) return 'auto'
  return LANG_MAP[String(v).toLowerCase()] || 'auto'
}

function normalizeModel(requested, fallback) {
  if (!requested) return fallback
  if (MODEL_IDS.has(requested)) return requested
  // Unknown OpenAI-compatible names fall back to the endpoint's default.
  return fallback
}

/** Voice normalization: preset voice / OpenAI alias / clone sample data URL. */
function normalizeVoice(voice, model) {
  if (!voice) return null
  const v = String(voice).trim()
  if (v.startsWith('data:')) return v // voiceclone reference audio
  const lower = v.toLowerCase()
  if (PRESET_VOICE_IDS.has(lower)) {
    // Keep original casing: Mia / Chloe and friends are case-sensitive upstream.
    const hit = PRESET_VOICES.find((p) => p.id.toLowerCase() === lower)
    return hit ? hit.id : v
  }
  if (OPENAI_VOICE_ALIAS[lower]) return OPENAI_VOICE_ALIAS[lower]
  return v // validated upstream (voicedesign may pass a description here)
}

/** Normalize a panel library voice name: trim, collapse spaces, lowercase. */
function normalizeVoiceNameKey(v) {
  return String(v).trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Find a panel library voice by `name` (or `id`), ignoring case and spacing.
 * A blank, non-string, or `data:` voice never matches — those keep following
 * the built-in preset / voiceclone data URL paths.
 */
function findLibraryVoice(list, voice) {
  if (typeof voice !== 'string') return null
  const v = voice.trim()
  if (!v || v.startsWith('data:')) return null
  const key = normalizeVoiceNameKey(v)
  const arr = Array.isArray(list) ? list : []
  for (const item of arr) {
    if (!item) continue
    const nameKey = typeof item.name === 'string' ? normalizeVoiceNameKey(item.name) : null
    const idKey = typeof item.id === 'string' ? normalizeVoiceNameKey(item.id) : null
    if ((nameKey && nameKey === key) || (idKey && idKey === key)) return item
  }
  return null
}

/** Read the injected panel voice library (`options.voices`) defensively. */
function readLibraryVoices(readVoices) {
  if (typeof readVoices !== 'function') return []
  try {
    const list = readVoices()
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

/** Translate OpenAI speed into a natural-language pace hint MiMo understands. */
function speedToInstruction(speed) {
  const n = Number(speed)
  if (!Number.isFinite(n) || n <= 0) return null
  if (Math.abs(n - 1) < 0.02) return null // 1.0 needs no hint
  const pct = Math.round(n * 100)
  let hint
  if (n <= 0.5) hint = '非常慢，每个字都清晰拖长'
  else if (n <= 0.75) hint = '明显放慢语速，从容不迫'
  else if (n <= 1.0) hint = '比正常语速稍慢'
  else if (n <= 1.3) hint = '比正常语速稍快'
  else if (n <= 1.8) hint = '语速较快，紧凑流畅'
  else hint = '语速非常快，近乎连珠炮'
  return `请将语速控制在正常语速的 ${n.toFixed(2)} 倍（约 ${pct}%），${hint}。`
}

function mapTtsFormat(fmt) {
  const f = String(fmt || 'mp3').toLowerCase()
  if (UNSUPPORTED_TTS_FORMATS.has(f)) {
    throw new ApiError(
      `MiMo 语音合成不支持 response_format="${f}"。可用值：mp3、wav、pcm（pcm 为 24kHz 16bit 单声道小端）。`,
      400, 'invalid_request_error', 'response_format', 'unsupported_format',
    )
  }
  const m = FORMAT_MAP[f]
  if (!m) {
    throw new ApiError(
      `未知的 response_format="${f}"。可用值：mp3、wav、pcm。`,
      400, 'invalid_request_error', 'response_format', 'invalid_format',
    )
  }
  return m
}

/* ------------------------------------------------------------------ */
/* Endpoint handlers                                                    */
/* ------------------------------------------------------------------ */

/** Appended to every TTS model note in GET /v1/audio/voices. */
const LIBRARY_VOICE_NOTE = 'voice 也可以传面板音色库里保存的自定义音色名称（克隆、设计或绑定外部服务的映射音色），代理会自动按该绑定转发。'

/**
 * Relay one request for a *mapped* library voice to the OpenAI-compatible
 * service the entry binds: the caller's body wins everywhere except
 * `model` (the entry dictates it) and `voice` (the entry overrides it
 * when it carries a value), with `extraParams` merged underneath those.
 * The audio — or the upstream's own error — comes back byte for byte.
 * @param cfg - the effective proxy config (`baseUrl`, `apiKey`, `timeoutMs`).
 * @param entry - the library row: `{ model, baseUrl?, apiKey?, voice?, extraParams? }`.
 * @param body - the parsed `/v1/audio/speech` request body.
 * @returns `{ buf, contentType, ext, model, format }` for the response head.
 */
async function forwardMappedSpeech(cfg, entry, body) {
  // `root` is the service's API root, in the same format as `.env`'s
  // MIMO_BASE_URL. Both spellings are accepted — `https://host` and
  // `https://host/v1` — because an OpenAI-compatible service always
  // exposes `/v1/audio/speech`, and the default upstream already
  // carries that segment.
  let root = String(entry.baseUrl || cfg.baseUrl || '').replace(/\/+$/, '')
  if (!/\/v1$/.test(root)) root = `${root}/v1`
  const url = `${root}/audio/speech`
  const key = String(entry.apiKey || cfg.apiKey || '')
  const extra = entry.extraParams && typeof entry.extraParams === 'object' && !Array.isArray(entry.extraParams)
    ? entry.extraParams
    : {}
  const payload = { ...body, ...extra }
  payload.model = String(entry.model)
  if (typeof entry.voice === 'string' && entry.voice !== '') payload.voice = entry.voice

  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), cfg.timeoutMs)
  let res
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'audio/*, application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify(payload),
      signal: ac.signal,
    })
  } catch (e) {
    clearTimeout(timer)
    if (e?.name === 'AbortError') throw new ApiError(`映射上游超时（${cfg.timeoutMs}ms）`, 504, 'upstream_timeout')
    throw new ApiError(`无法连接映射上游 ${root}：${e?.message || e}`, 502, 'upstream_error')
  }
  const buf = Buffer.from(await res.arrayBuffer())
  clearTimeout(timer)
  if (cfg.verbose) cfg.log(`  ← mapped ${root} ${res.status} ${buf.length}B ${payload.model}`)
  if (!res.ok) {
    const text = buf.toString('utf8')
    let msg = text
    let code = null
    try {
      const j = JSON.parse(text)
      msg = j?.error?.message || j?.message || text
      code = j?.error?.code || j?.code || null
    } catch { /* keep the raw text */ }
    const type = res.status === 401 || res.status === 403 ? 'authentication_error'
      : res.status === 404 ? 'not_found_error'
      : res.status === 429 ? 'rate_limit_error'
      : 'upstream_error'
    throw new ApiError(`映射上游返回 ${res.status}：${String(msg).slice(0, 500)}`, res.status, type, null, code)
  }
  const declared = typeof res.headers?.get === 'function' ? res.headers.get('content-type') : null
  const contentType = typeof declared === 'string' && declared.trim() !== '' ? declared.trim() : 'audio/mpeg'
  const ext = contentType.includes('wav') ? 'wav' : contentType.includes('pcm') ? 'pcm' : 'mp3'
  return { buf, contentType, ext, model: payload.model, format: String(body.response_format || 'mp3') }
}

function handleModels(res, t0) {
  sendJson(res, 200, {
    object: 'list',
    data: AUDIO_MODELS.map((m) => ({
      id: m.id,
      object: 'model',
      created: Math.floor(t0 / 1000),
      owned_by: m.owned_by,
    })),
  })
}

function handleVoices(res, readVoices) {
  const custom = readLibraryVoices(readVoices).map((v) => ({
    id: v.name,
    name: v.name,
    kind: v.kind,
    sampleBytes: v.kind === 'clone' ? (v.sampleBytes || 0) : 0,
    model: typeof v.model === 'string' ? v.model : '',
    note: typeof v.note === 'string' ? v.note : '',
  }))
  sendJson(res, 200, {
    object: 'list',
    presets: PRESET_VOICES,
    aliases: OPENAI_VOICE_ALIAS,
    custom,
    models: {
      'mimo-v2.5-asr': {
        endpoint: '/v1/audio/transcriptions',
        params: ['model', 'file', 'language', 'prompt', 'temperature', 'response_format', 'timestamp_granularities[]'],
      },
      'mimo-v2.5-tts': {
        endpoint: '/v1/audio/speech',
        params: ['model', 'input', 'voice', 'response_format', 'speed', 'instructions', 'optimize_text_preview'],
        voices: PRESET_VOICES.map((v) => v.id),
        note: LIBRARY_VOICE_NOTE,
      },
      'mimo-v2.5-tts-voiceclone': {
        endpoint: '/v1/audio/speech',
        params: ['model', 'input', 'voice', 'response_format', 'speed', 'instructions'],
        note: `voice 传参考音频的 data URL（data:audio/wav;base64,... 或 data:audio/mpeg;base64,...），<=10MB。${LIBRARY_VOICE_NOTE}`,
      },
      'mimo-v2.5-tts-voicedesign': {
        endpoint: '/v1/audio/speech',
        params: ['model', 'input', 'voice', 'response_format', 'speed', 'optimize_text_preview'],
        note: `voice 传音色设计描述文本（1-4 句自然语言）；也可用 instructions 传。${LIBRARY_VOICE_NOTE}`,
      },
    },
  })
}

/** Single-segment subtitle output (MiMo returns no word timestamps). */
function toSrt(text, duration) {
  const end = duration || 1
  const fmt = (s) => {
    const h = String(Math.floor(s / 3600)).padStart(2, '0')
    const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
    const sec = String(Math.floor(s % 60)).padStart(2, '0')
    const ms = String(Math.round((s % 1) * 1000)).padStart(3, '0')
    return `${h}:${m}:${sec},${ms}`
  }
  return `1\n${fmt(0)} --> ${fmt(end)}\n${text}\n`
}

function toVtt(text, duration) {
  const end = duration || 1
  const fmt = (s) => {
    const h = String(Math.floor(s / 3600)).padStart(2, '0')
    const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
    const sec = String(Math.floor(s % 60)).padStart(2, '0')
    return `${h}:${m}:${sec}.${String(Math.round((s % 1) * 1000)).padStart(3, '0')}`
  }
  return `WEBVTT\n\n${fmt(0)} --> ${fmt(end)}\n${text}\n`
}

async function handleTranscriptions(cfg, req, res) {
  const raw = await readBody(req, cfg.maxBodyBytes)
  const contentType = String(req.headers['content-type'] || '')

  let fields = {}
  let fileData = null

  if (contentType.includes('multipart/form-data')) {
    const boundaryMatch = contentType.match(/boundary=(?:"([^"]+)"|([^;]+))/i)
    if (!boundaryMatch) throw new ApiError('multipart 缺少 boundary', 400)
    const boundary = boundaryMatch[1] || boundaryMatch[2]
    const parsed = parseMultipart(raw, boundary)
    fields = parsed.fields
    if (parsed.files.file) fileData = parsed.files.file.data
    else if (parsed.files.audio) fileData = parsed.files.audio.data
    else if (parsed.files.audio_file) fileData = parsed.files.audio_file.data
    else {
      const first = Object.values(parsed.files)[0]
      if (first) fileData = first.data
    }
  } else {
    // JSON shape: the audio sits in file / audio / audio_file as base64 or a data URL.
    let body
    try { body = JSON.parse(raw.toString('utf8') || '{}') } catch {
      throw new ApiError('请求体不是合法 JSON', 400)
    }
    fields = body
    const candidate = body.file || body.audio || body.audio_file || body.data
    if (candidate) {
      const decoded = decodeBase64MaybeDataUrl(
        typeof candidate === 'object' ? candidate.data || candidate.base64 : candidate,
      )
      if (decoded) fileData = decoded.data
    }
  }

  if (!fileData || fileData.length === 0) {
    throw new ApiError('缺少音频文件（multipart 字段名 file，或 JSON 字段 file/audio 的 base64）', 400, 'invalid_request_error', 'file')
  }

  const detected = detectAudioFormat(fileData)
  if (!detected) {
    throw new ApiError('无法识别音频格式。MiMo ASR 仅支持 wav 和 mp3。', 400, 'invalid_request_error', 'file', 'unsupported_audio_format')
  }
  if (UNSUPPORTED_ASR_FORMATS.has(detected.format)) {
    throw new ApiError(`MiMo ASR 仅支持 wav / mp3，收到的是 ${detected.format}。请先转码。`, 400, 'invalid_request_error', 'file', 'unsupported_audio_format')
  }

  const model = normalizeModel(fields.model, 'mimo-v2.5-asr')
  const language = normalizeLanguage(fields.language)
  const responseFormat = String(fields.response_format || 'json').toLowerCase()

  const payload = {
    model,
    messages: [{
      role: 'user',
      content: [{
        type: 'input_audio',
        input_audio: {
          data: `data:${detected.mime};base64,${fileData.toString('base64')}`,
          format: detected.format,
        },
      }],
    }],
    asr_options: { language },
  }

  // Optional pass-through fields (MiMo accepts unknown fields today).
  if (fields.temperature !== undefined && fields.temperature !== '') payload.temperature = Number(fields.temperature)
  if (fields.prompt) payload.prompt = String(fields.prompt)

  const upstream = await callMiMo(cfg, payload)
  const text = upstream?.choices?.[0]?.message?.content ?? ''
  const usage = upstream?.usage || {}
  const duration = typeof usage.seconds === 'number' ? usage.seconds : null

  if (responseFormat === 'text') {
    const buf = Buffer.from(text)
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': buf.length, 'Access-Control-Allow-Origin': '*' })
    res.end(buf)
    return { model, language, chars: text.length }
  }

  if (responseFormat === 'srt' || responseFormat === 'vtt') {
    const out = responseFormat === 'srt' ? toSrt(text, duration) : toVtt(text, duration)
    const buf = Buffer.from(out)
    res.writeHead(200, {
      'Content-Type': responseFormat === 'srt' ? 'application/x-subrip; charset=utf-8' : 'text/vtt; charset=utf-8',
      'Content-Length': buf.length,
      'Access-Control-Allow-Origin': '*',
    })
    res.end(buf)
    return { model, language, chars: text.length, format: responseFormat }
  }

  const body = {
    text,
    task: 'transcribe',
    language,
    duration,
    ...(responseFormat === 'verbose_json' ? {
      segments: duration
        ? [{ id: 0, seek: 0, start: 0, end: duration, text: ` ${text}`, tokens: [], temperature: 0, avg_logprob: 0, compression_ratio: 1, no_speech_prob: 0 }]
        : [],
    } : {}),
    usage: {
      type: 'duration',
      seconds: duration,
      input_tokens: usage.prompt_tokens ?? null,
      output_tokens: usage.completion_tokens ?? null,
      audio_tokens: usage.prompt_tokens_details?.audio_tokens ?? null,
    },
    mimo: { id: upstream?.id, model: upstream?.model },
  }
  sendJson(res, 200, body)
  return { model, language, chars: text.length }
}

/** Assemble the MiMo message list for one TTS request. */
function buildTtsMessages(model, { input, voice, instructions, speed, optimizeTextPreview, voiceDescription }) {
  const messages = []

  // 1) user message: style instructions / voice design description.
  let userText = ''
  if (model === 'mimo-v2.5-tts-voicedesign') {
    userText = voiceDescription || instructions || (voice && !PRESET_VOICE_IDS.has(String(voice).toLowerCase()) ? voice : '') || '一个自然、清晰、友好的声音。'
  } else {
    userText = instructions || ''
  }
  const speedHint = speedToInstruction(speed)
  if (speedHint) userText = userText ? `${userText}\n${speedHint}` : speedHint
  if (userText) messages.push({ role: 'user', content: userText })

  // 2) assistant message: the utterance to synthesize.
  if (input) messages.push({ role: 'assistant', content: input })
  else if (!optimizeTextPreview) {
    throw new ApiError('缺少 input（要合成的文本）', 400, 'invalid_request_error', 'input')
  }
  return messages
}

async function handleSpeech(cfg, req, res, readVoices) {
  const raw = await readBody(req, cfg.maxBodyBytes)
  let body
  try { body = JSON.parse(raw.toString('utf8') || '{}') } catch {
    throw new ApiError('请求体不是合法 JSON', 400)
  }

  // A mapped library voice binds an arbitrary OpenAI-compatible service:
  // relay the caller's body there as-is (entry model/voice win) instead of
  // assembling a MiMo chat/completions request.
  const bound = findLibraryVoice(readLibraryVoices(readVoices), body.voice)
  if (bound && typeof bound.model === 'string' && bound.model !== '') {
    const relay = await forwardMappedSpeech(cfg, bound, body)
    res.writeHead(200, {
      'Content-Type': relay.contentType,
      'Content-Length': relay.buf.length,
      'Content-Disposition': `inline; filename="speech.${relay.ext}"`,
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
      'X-MiMo-Model': relay.model,
      'X-Voice-Binding': 'mapped',
    })
    res.end(relay.buf)
    return { model: relay.model, format: relay.format, bytes: relay.buf.length, mapped: true }
  }

  let model = normalizeModel(body.model, 'mimo-v2.5-tts')

  // A panel library voice switches the model to its own MiMo counterpart.
  const library = findLibraryVoice(readLibraryVoices(readVoices), body.voice)
  if (library && library.kind === 'clone') {
    model = 'mimo-v2.5-tts-voiceclone'
    if (!library.sampleDataUrl) {
      throw new ApiError('自定义音色缺少参考音频样本，请在面板音色库重新上传', 400, 'invalid_request_error', 'voice', 'voice-sample-missing')
    }
  } else if (library && library.kind === 'design') {
    model = 'mimo-v2.5-tts-voicedesign'
  }

  const fmt = mapTtsFormat(body.response_format)
  const input = body.input !== undefined ? String(body.input) : ''
  if (!input && body.optimize_text_preview !== true) {
    throw new ApiError('缺少 input（要合成的文本）', 400, 'invalid_request_error', 'input')
  }

  const optimizeTextPreview = body.optimize_text_preview === true
  // Extension: pass MiMo's own audio fields straight through.
  const extraAudio = typeof body.audio === 'object' && body.audio ? { ...body.audio } : {}

  // A library design voice's description wins over the caller's own text.
  const voiceDescription = library && library.kind === 'design'
    ? (library.description || body.voice_description || extraAudio.voice_description)
    : (body.voice_description || extraAudio.voice_description)

  const messages = buildTtsMessages(model, {
    input,
    voice: body.voice,
    // A library clone voice stores the style instructions that were saved
    // with its sample; they apply when the caller brings none of their own.
    instructions: body.instructions || body.prompt || body.style
      || (library && library.kind === 'clone' && typeof library.description === 'string' && library.description !== ''
        ? library.description
        : ''),
    speed: body.speed,
    optimizeTextPreview,
    voiceDescription,
  })

  const audio = { ...extraAudio, format: fmt.mimo }
  delete audio.voice_description
  delete audio.format_override

  if (model === 'mimo-v2.5-tts') {
    audio.voice = normalizeVoice(body.voice, model) || 'mimo_default'
  } else if (model === 'mimo-v2.5-tts-voiceclone') {
    if (library && library.kind === 'clone') {
      audio.voice = library.sampleDataUrl // stored panel sample, validated above
    } else {
      const v = body.voice
      if (!v || !String(v).startsWith('data:')) {
        throw new ApiError(
          'mimo-v2.5-tts-voiceclone 需要 voice 传参考音频的 data URL，例如 data:audio/wav;base64,<...>（wav/mp3，≤10MB）',
          400, 'invalid_request_error', 'voice', 'missing_voice_sample',
        )
      }
      audio.voice = v
    }
  } else if (model === 'mimo-v2.5-tts-voicedesign') {
    delete audio.voice // the design model rejects the preset voice field
  }
  if (optimizeTextPreview) audio.optimize_text_preview = true
  if (body.language) audio.language = body.language

  const payload = { model, messages, audio }

  const wantStream = body.stream === true || String(body.stream) === 'true'
  const canStream = wantStream && fmt.mimo === 'pcm16'

  if (canStream) {
    // True streaming: MiMo SSE → binary chunked response.
    res.writeHead(200, {
      'Content-Type': fmt.mime,
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-cache',
      'Access-Control-Allow-Origin': '*',
      'X-MiMo-Model': model,
      'X-MiMo-Format': fmt.mimo,
    })
    let bytes = 0
    for await (const chunk of streamMiMo(cfg, payload)) {
      const b64 = chunk?.choices?.[0]?.delta?.audio?.data
      if (b64) {
        const buf = Buffer.from(b64, 'base64')
        bytes += buf.length
        res.write(buf)
      }
    }
    res.end()
    return { model, format: fmt.mimo, bytes, streamed: true }
  }

  const upstream = await callMiMo(cfg, payload)
  const b64 = upstream?.choices?.[0]?.message?.audio?.data
  if (!b64) {
    throw new ApiError('MiMo 未返回音频数据（choices[0].message.audio.data 为空）', 502, 'upstream_error')
  }
  const buf = Buffer.from(b64, 'base64')
  if (buf.length === 0) throw new ApiError('MiMo 返回了空音频', 502, 'upstream_error')

  res.writeHead(200, {
    'Content-Type': fmt.mime,
    'Content-Length': buf.length,
    'Content-Disposition': `inline; filename="speech.${fmt.ext}"`,
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*',
    'X-MiMo-Model': model,
    'X-MiMo-Format': fmt.mimo,
    'X-MiMo-Audio-Id': upstream?.choices?.[0]?.message?.audio?.id || '',
    'X-MiMo-Final-Text-Preview': encodeURIComponent(upstream?.choices?.[0]?.final_text_preview || ''),
  })
  res.end(buf)

  return {
    model,
    format: fmt.mimo,
    bytes: buf.length,
    finalTextPreview: upstream?.choices?.[0]?.final_text_preview || null,
  }
}

/* ------------------------------------------------------------------ */
/* Server factory                                                       */
/* ------------------------------------------------------------------ */

/**
 * Create the embedded OpenAI-compatible proxy server.
 * @param options - `config` is a live reference (`{ current: {...} }`) or a
 *   getter returning `{ baseUrl, apiKey, timeoutMs, maxBodyBytes, verbose }`;
 *   saving panel settings can swap it in place without a restart. `log`
 *   receives optional request/upstream lines and may be omitted. `voices` is
 *   an optional getter returning the panel voice library (`{ name, kind,
 *   description?, sampleDataUrl?, sampleBytes?, model?, baseUrl?, apiKey?,
 *   voice?, extraParams?, note? }[]`); a `voice` matching a library name
 *   switches to the clone/design MiMo model, while an entry that carries a
 *   `model` is relayed to its bound OpenAI-compatible service instead.
 * @returns `{ server, listen, close, startedAt }` for the Host half to own.
 */
export function createProxyServer(options = {}) {
  const readConfig = typeof options.config === 'function' ? options.config : () => options.config?.current ?? {}
  const log = typeof options.log === 'function' ? options.log : () => {}
  const readVoices = typeof options.voices === 'function' ? options.voices : () => []
  const t0 = Date.now()

  /** The effective config for one request, with defaults mirroring server.mjs. */
  const cfg = () => {
    const raw = readConfig() || {}
    return {
      baseUrl: String(raw.baseUrl || 'https://token-plan-cn.xiaomimimo.com/v1').replace(/\/+$/, ''),
      apiKey: String(raw.apiKey || ''),
      timeoutMs: Number(raw.timeoutMs) > 0 ? Number(raw.timeoutMs) : 180000,
      maxBodyBytes: Number(raw.maxBodyBytes) > 0 ? Number(raw.maxBodyBytes) : 64 * 1024 * 1024,
      verbose: raw.verbose === true || raw.verbose === '1',
      log,
    }
  }

  const routes = {
    'POST /v1/audio/transcriptions': handleTranscriptions,
    'POST /v1/audio/speech': handleSpeech,
  }

  const server = http.createServer(async (req, res) => {
    const started = Date.now()
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    const pathname = url.pathname.replace(/\/+$/, '') || '/'
    const key = `${req.method} ${pathname}`
    const config = cfg()

    // CORS preflight for third-party OpenAI clients.
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, api-key',
        'Access-Control-Max-Age': '86400',
      })
      res.end()
      return
    }

    let info = ''
    try {
      if (pathname === '/') {
        sendJson(res, 200, {
          name: 'mimo-openai-proxy',
          version: 'embedded',
          upstream: config.baseUrl,
          endpoints: ['GET /v1/models', 'GET /v1/audio/voices', 'POST /v1/audio/transcriptions', 'POST /v1/audio/speech', 'GET /health'],
        })
        info = 'index'
      } else if (pathname === '/health') {
        sendJson(res, 200, { status: 'ok', uptime_seconds: Math.round((Date.now() - t0) / 1000), upstream: config.baseUrl, key_configured: Boolean(config.apiKey) })
        info = 'health'
      } else if (req.method === 'GET' && pathname === '/v1/models') {
        handleModels(res, t0)
        info = 'models'
      } else if (req.method === 'GET' && pathname === '/v1/audio/voices') {
        handleVoices(res, readVoices)
        info = 'voices'
      } else {
        const handler = routes[key]
        if (!handler) {
          throw new ApiError(`未知接口 ${key}`, 404, 'not_found_error')
        }
        if (!config.apiKey) {
          throw new ApiError('服务端未配置 MIMO_API_KEY（在 设置 → MiMo 代理 里填写）', 500, 'configuration_error')
        }
        const result = await handler(config, req, res, readVoices)
        info = result ? JSON.stringify(result) : ''
      }
    } catch (e) {
      if (!res.headersSent) {
        sendError(res, e)
      } else {
        try { res.end() } catch { /* noop */ }
      }
      info = `ERROR: ${e?.message || e}`
    } finally {
      const ms = Date.now() - started
      log(`${req.method} ${pathname} → ${res.statusCode} ${ms}ms ${info}`.trim())
    }
  })

  return {
    server,
    startedAt: t0,
    /** Resolve `{ ok, message }`; `port-in-use` on EADDRINUSE. */
    listen(host, port) {
      return new Promise((resolve) => {
        const onError = (error) => {
          server.removeListener('listening', onListening)
          resolve({
            ok: false,
            message: error?.code === 'EADDRINUSE' ? 'port-in-use' : 'listen-failed',
            error: error instanceof Error ? error.message : String(error),
          })
        }
        const onListening = () => {
          server.removeListener('error', onError)
          resolve({ ok: true, message: 'started' })
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(port, host)
      })
    },
    /** Close the listener and drop keep-alive sockets; resolves when done. */
    close() {
      return new Promise((resolve) => {
        if (!server.listening) {
          resolve()
          return
        }
        server.close(() => resolve())
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections()
      })
    },
  }
}
