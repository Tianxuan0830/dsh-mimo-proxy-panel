/**
 * Panel voice library tests — run with `node --test test/voices.test.mjs`.
 *
 * A custom voice stored in the panel library must resolve by name on
 * POST /v1/audio/speech: clone voices switch to the voiceclone model and
 * send the stored sample, design voices switch to voicedesign and send the
 * stored description, while preset voices keep the original behavior.
 */

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'

import { createProxyServer } from '../proxy.mjs'

const CONFIG = { current: { baseUrl: 'https://example.test/v1', apiKey: 'k', timeoutMs: 5000 } }

const VOICES = [
  { name: '我的克隆', kind: 'clone', sampleDataUrl: 'data:audio/wav;base64,AAAA', sampleBytes: 4 },
  { name: '温柔女声', kind: 'design', description: '温柔、清晰、语速适中的女声' },
]

const FAKE_AUDIO_B64 = Buffer.from('fake-audio').toString('base64')

const originalFetch = globalThis.fetch
const realFetch = originalFetch.bind(globalThis)
let captured = null
let proxy = null
let base = ''

before(async () => {
  // Fake upstream: only the configured example.test endpoint is intercepted,
  // so the test client's own requests still go out over the real network.
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith(CONFIG.current.baseUrl)) {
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
  assert.equal(body.custom.length, 2)
  assert.deepEqual(body.custom[0], { id: '我的克隆', name: '我的克隆', kind: 'clone', sampleBytes: 4 })
  assert.deepEqual(body.custom[1], { id: '温柔女声', name: '温柔女声', kind: 'design', sampleBytes: 0 })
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
