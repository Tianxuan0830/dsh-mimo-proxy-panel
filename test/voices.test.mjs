/**
 * Panel voice library tests — run with `node --test test/voices.test.mjs`.
 *
 * A custom voice stored in the panel library must resolve by name on
 * POST /v1/audio/speech: clone voices switch to the voiceclone model and
 * send the stored sample, design voices switch to voicedesign and send the
 * stored description, while preset voices keep the original behavior. A
 * v1.5.0 mapped voice (model plus optional baseUrl/apiKey/voice/extraParams)
 * is relayed to the OpenAI-compatible service it binds instead, with the
 * entry's model/voice winning over the caller's body.
 */

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'

import { createProxyServer } from '../proxy.mjs'

const CONFIG = { current: { baseUrl: 'https://example.test/v1', apiKey: 'k', timeoutMs: 5000 } }
const MAPPED_BASE = 'https://mapped.test/v1'

const VOICES = [
  // Legacy rows: no model/baseUrl/apiKey fields at all (v1.4.0 format).
  { name: '我的克隆', kind: 'clone', sampleDataUrl: 'data:audio/wav;base64,AAAA', sampleBytes: 4 },
  { name: '温柔女声', kind: 'design', description: '温柔、清晰、语速适中的女声' },
  // v1.5.0 mapping rows: one binds its own service, one leaves baseUrl and
  // apiKey empty on purpose to prove both fallbacks.
  { name: '外部音色', kind: 'mapped', model: 'gpt-x-tts', baseUrl: MAPPED_BASE, apiKey: 'sk-up', voice: 'alloy', extraParams: { speed: 1.5 }, note: '绑定外部服务' },
  { name: '默认绑定', kind: 'mapped', model: 'plain-tts' },
]

const FAKE_AUDIO = Buffer.from('fake-audio')
const FAKE_AUDIO_B64 = FAKE_AUDIO.toString('base64')

const originalFetch = globalThis.fetch
const realFetch = originalFetch.bind(globalThis)
let captured = null
let relayed = null
let proxy = null
let base = ''

before(async () => {
  // Fake upstream: only the configured example.test endpoint is intercepted,
  // so the test client's own requests still go out over the real network.
  globalThis.fetch = async (url, init) => {
    const target = String(url)
    // Any upstream `/v1/audio/speech` POST is a mapped-voice relay (the bound
    // service, or the default upstream standing in for one); the test
    // client's own POSTs go to a loopback proxy and must fall through to it.
    // MiMo itself uses the chat endpoint.
    const loopback = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])([:/]|$)/.test(target)
    if (target.includes('/v1/audio/speech') && !loopback) {
      relayed = {
        url: target,
        auth: (init && init.headers && (init.headers.Authorization ?? init.headers.authorization)) || null,
        body: init && init.body ? JSON.parse(init.body) : null,
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'audio/mpeg' : null) },
        text: async () => FAKE_AUDIO.toString('utf8'),
        arrayBuffer: async () => FAKE_AUDIO.buffer.slice(FAKE_AUDIO.byteOffset, FAKE_AUDIO.byteOffset + FAKE_AUDIO.byteLength),
      }
    }
    if (target.startsWith(CONFIG.current.baseUrl)) {
      captured = init && init.body ? JSON.parse(init.body) : null
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          id: 'x',
          choices: [{ message: { audio: { data: FAKE_AUDIO_B64 } } }],
        }),
      }
    }
    return realFetch(url, init)
  }
  proxy = createProxyServer({ config: CONFIG, voices: () => VOICES })
  const started = await proxy.listen('127.0.0.1', 0)
  assert.equal(started.ok, true, started.message)
  base = `http://127.0.0.1:${proxy.server.address().port}`
})

after(async () => {
  globalThis.fetch = originalFetch
  if (proxy) await proxy.close()
})

/** POST one TTS request against the running proxy. */
function speak(body, origin = base) {
  return fetch(`${origin}/v1/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

test('library clone voice switches to the voiceclone model', async () => {
  const res = await speak({ model: 'mimo-v2.5-tts', input: '你好', voice: '我的克隆' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'audio/mpeg')
  assert.equal(res.headers.get('x-mimo-model'), 'mimo-v2.5-tts-voiceclone')
  assert.equal(captured.model, 'mimo-v2.5-tts-voiceclone')
  assert.equal(captured.audio.voice, 'data:audio/wav;base64,AAAA')
})

test('library clone voice matches with surrounding whitespace', async () => {
  const res = await speak({ model: 'mimo-v2.5-tts', input: '你好', voice: ' 我的克隆 ' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-mimo-model'), 'mimo-v2.5-tts-voiceclone')
  assert.equal(captured.model, 'mimo-v2.5-tts-voiceclone')
  assert.equal(captured.audio.voice, 'data:audio/wav;base64,AAAA')
})

test('library design voice switches to voicedesign with its description', async () => {
  const res = await speak({ model: 'mimo-v2.5-tts', input: '你好', voice: '温柔女声' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-mimo-model'), 'mimo-v2.5-tts-voicedesign')
  assert.equal(captured.model, 'mimo-v2.5-tts-voicedesign')
  assert.ok(captured.messages[0].content.includes('温柔、清晰'), captured.messages[0].content)
  assert.equal(Object.hasOwn(captured.audio, 'voice'), false)
})

test('preset voice keeps the plain tts model', async () => {
  const res = await speak({ model: 'mimo-v2.5-tts', input: '你好', voice: '冰糖' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-mimo-model'), 'mimo-v2.5-tts')
  assert.equal(captured.model, 'mimo-v2.5-tts')
  assert.equal(captured.audio.voice, '冰糖')
})

test('GET /v1/audio/voices lists the panel library as custom', async () => {
  const res = await fetch(`${base}/v1/audio/voices`)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.custom.length, 4)
  assert.deepEqual(body.custom[0], { id: '我的克隆', name: '我的克隆', kind: 'clone', sampleBytes: 4, model: '', note: '' })
  assert.deepEqual(body.custom[1], { id: '温柔女声', name: '温柔女声', kind: 'design', sampleBytes: 0, model: '', note: '' })
  assert.deepEqual(body.custom[2], { id: '外部音色', name: '外部音色', kind: 'mapped', sampleBytes: 0, model: 'gpt-x-tts', note: '绑定外部服务' })
  assert.deepEqual(body.custom[3], { id: '默认绑定', name: '默认绑定', kind: 'mapped', sampleBytes: 0, model: 'plain-tts', note: '' })
  assert.ok(body.models['mimo-v2.5-tts'].note.includes('自定义音色'))
  assert.ok(body.models['mimo-v2.5-tts-voiceclone'].note.includes('自定义音色'))
  assert.ok(body.models['mimo-v2.5-tts-voicedesign'].note.includes('自定义音色'))
})

test('clone voice without a stored sample fails with voice-sample-missing', async () => {
  const bare = createProxyServer({
    config: CONFIG,
    voices: () => [{ name: '缺样本', kind: 'clone' }],
  })
  const started = await bare.listen('127.0.0.1', 0)
  assert.equal(started.ok, true, started.message)
  captured = null
  try {
    const origin = `http://127.0.0.1:${bare.server.address().port}`
    const res = await speak({ model: 'mimo-v2.5-tts', input: '你好', voice: '缺样本' }, origin)
    assert.equal(res.status, 400)
    const body = await res.json()
    assert.equal(body.error.code, 'voice-sample-missing')
    assert.equal(captured, null) // rejected before any upstream call
  } finally {
    await bare.close()
  }
})

test('mapped voice relays to its bound service with entry model/voice and extraParams', async () => {
  captured = null
  relayed = null
  const res = await speak({ model: 'mimo-v2.5-tts', input: '你好', voice: '外部音色', response_format: 'mp3' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'audio/mpeg')
  assert.equal(res.headers.get('x-mimo-model'), 'gpt-x-tts')
  assert.equal(res.headers.get('x-voice-binding'), 'mapped')
  assert.ok(relayed, 'the bound upstream was called')
  assert.equal(relayed.url, `${MAPPED_BASE}/audio/speech`)
  assert.equal(relayed.auth, 'Bearer sk-up')
  assert.equal(relayed.body.model, 'gpt-x-tts') // the entry dictates the model
  assert.equal(relayed.body.voice, 'alloy') // the entry overrides the voice
  assert.equal(relayed.body.speed, 1.5) // extraParams merged underneath
  assert.equal(relayed.body.input, '你好') // the caller's own fields survive
  assert.equal(captured, null) // never reached the MiMo chat endpoint
})

test('mapped voice without baseUrl or key falls back to the default upstream', async () => {
  captured = null
  relayed = null
  const res = await speak({ model: 'mimo-v2.5-tts', input: '你好', voice: '默认绑定' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-mimo-model'), 'plain-tts')
  assert.ok(relayed, 'the default upstream was called')
  assert.equal(relayed.url, `${CONFIG.current.baseUrl}/audio/speech`)
  assert.equal(relayed.auth, 'Bearer k') // the proxy's default key
  assert.equal(relayed.body.model, 'plain-tts')
  // The entry carries no voice, so the caller's own value stays untouched.
  assert.equal(relayed.body.voice, '默认绑定')
  assert.equal(captured, null)
})

test('legacy rows without mapping fields keep the MiMo path untouched', async () => {
  captured = null
  relayed = null
  const res = await speak({ model: 'mimo-v2.5-tts', input: '你好', voice: '我的克隆' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-mimo-model'), 'mimo-v2.5-tts-voiceclone')
  assert.equal(relayed, null) // no relay for a v1.4.0 row
  assert.ok(captured)
})
