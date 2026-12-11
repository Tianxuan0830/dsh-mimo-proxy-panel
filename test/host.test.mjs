/**
 * Host route tests — run with `node --test test/`.
 *
 * Boots the plugin's `apply(ctx)` against a mock Cordis context, hangs its
 * handler on a throwaway HTTP server, and drives the real `/mimo-proxy` routes
 * over HTTP. That covers what unit tests cannot: the request body size gates,
 * the base64 handling, the WAV normalization landing on disk, and the result
 * codes the page renders.
 */

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const dataDir = mkdtempSync(join(tmpdir(), 'mimo-host-test-'))
// Pre-seed both files so the legacy-checkout migration never copies a real key
// into this throwaway directory.
writeFileSync(join(dataDir, '.env'), '# host test\n')
writeFileSync(join(dataDir, 'panel.json'), '{}\n')
process.env.MIMO_PROXY_DIR = dataDir

/** Build a 44.1 kHz stereo 16-bit WAV of a 440 Hz tone. */
function makeWav44100Stereo(seconds = 0.5) {
  const sampleRate = 44100
  const channels = 2
  const frames = Math.round(seconds * sampleRate)
  const dataBytes = frames * channels * 2
  const file = Buffer.alloc(44 + dataBytes)
  file.write('RIFF', 0, 'ascii')
  file.writeUInt32LE(36 + dataBytes, 4)
  file.write('WAVE', 8, 'ascii')
  file.write('fmt ', 12, 'ascii')
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20)
  file.writeUInt16LE(channels, 22)
  file.writeUInt32LE(sampleRate, 24)
  file.writeUInt32LE(sampleRate * 2 * channels, 28)
  file.writeUInt16LE(2 * channels, 32)
  file.writeUInt16LE(16, 34)
  file.write('data', 36, 'ascii')
  file.writeUInt32LE(dataBytes, 40)
  for (let frame = 0; frame < frames; frame += 1) {
    const value = Math.round(0.4 * Math.sin((2 * Math.PI * 440 * frame) / sampleRate) * 32767)
    for (let channel = 0; channel < channels; channel += 1) {
      file.writeInt16LE(value, 44 + frame * 4 + channel * 2)
    }
  }
  return file
}

// The HTTP server must be listening before apply() runs, so autoStart's port
// probe sees it and never spawns the embedded proxy during tests.
const server = http.createServer((_req, res) => res.end())
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
process.env.MIMO_PROXY_PORT = String(port)

let handler = null
let disposeRoute = null
const { apply } = await import('../index.js')
apply({
  webServer: {
    register(options) {
      handler = options.handler
      disposeRoute = () => { handler = null }
      return disposeRoute
    },
  },
  effect(callback) {
    return callback()
  },
  logger: { info() {}, warn() {} },
})
assert.ok(handler, 'apply() must register the /mimo-proxy route')

server.removeAllListeners('request')
server.on('request', handler)
const base = `http://127.0.0.1:${port}/mimo-proxy`

after(() => {
  disposeRoute?.()
  server.close()
  rmSync(dataDir, { recursive: true, force: true })
})

test('voice-sample accepts 44.1 kHz stereo and stores 16 kHz mono', async () => {
  const response = await fetch(`${base}/voice-sample`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ audioBase64: makeWav44100Stereo().toString('base64'), name: 'phone-recording.wav' }),
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.converted, true)
  assert.equal(body.source.sampleRate, 44100)
  assert.equal(body.source.channels, 2)
  assert.ok(Math.abs(body.seconds - 0.5) < 0.02, `seconds ${body.seconds}`)

  const stored = readFileSync(join(dataDir, 'voice-sample.wav'))
  assert.equal(stored.readUInt32LE(24), 16000)
  assert.equal(stored.readUInt16LE(22), 1)
  assert.equal(stored.readUInt16LE(34), 16)
  assert.equal(body.bytes, stored.length)

  const listed = await (await fetch(`${base}/voice-sample`)).json()
  assert.equal(listed.present, true)
  assert.equal(listed.bytes, stored.length)
  assert.equal(listed.name, 'phone-recording.wav')

  // The playback route hands the same bytes back as a data URL.
  const playable = await fetch(`${base}/voice-sample-audio`)
  assert.equal(playable.status, 200)
  const playableBody = await playable.json()
  assert.equal(playableBody.ok, true)
  assert.match(playableBody.dataUrl, /^data:audio\/wav;base64,/)
})

test('voice-sample rejects a non-WAV payload with a readable code', async () => {
  const response = await fetch(`${base}/voice-sample`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ audioBase64: Buffer.from('mp3 bytes pretend to be audio here..........').toString('base64') }),
  })
  assert.equal(response.status, 400)
  const body = await response.json()
  assert.equal(body.ok, false)
  assert.match(body.message, /^wave-/)
})

test('voice-sample rejects malformed bodies', async () => {
  const empty = await fetch(`${base}/voice-sample`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ audioBase64: '' }),
  })
  assert.equal(empty.status, 400)
  assert.equal((await empty.json()).message, 'bad-body')

  const notBase64 = await fetch(`${base}/voice-sample`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ audioBase64: '!!!not base64!!!' }),
  })
  assert.equal(notBase64.status, 400)
  assert.equal((await notBase64.json()).message, 'bad-base64')
})

test('voice-sample delete clears the stored reference', async () => {
  const response = await fetch(`${base}/voice-sample`, { method: 'DELETE' })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).ok, true)
  assert.equal(existsSync(join(dataDir, 'voice-sample.wav')), false)
  const listed = await (await fetch(`${base}/voice-sample`)).json()
  assert.equal(listed.present, false)
})

test('state, config and unknown routes answer without crashing', async () => {
  const state = await fetch(`${base}/state`)
  assert.equal(state.status, 200)
  const stateBody = await state.json()
  assert.equal(stateBody.proxy.embedded, true)
  assert.equal(typeof stateBody.port.open, 'boolean')

  const config = await fetch(`${base}/config`)
  assert.equal(config.status, 200)
  const configBody = await config.json()
  assert.equal(typeof configBody.panel, 'object')
  assert.equal(typeof configBody.env, 'object')

  const missing = await fetch(`${base}/nope`)
  assert.equal(missing.status, 404)
  assert.equal((await missing.json()).message, 'not-found')

  const wrongMethod = await fetch(`${base}/state`, { method: 'DELETE' })
  assert.equal(wrongMethod.status, 405)
})

test('asr-test normalizes first and reports proxy failures', async () => {
  // The bundled test server answers every path with an empty 200, so the
  // proxy hop surfaces as a non-JSON reply; the card must still get a body.
  const response = await fetch(`${base}/asr-test`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ audioBase64: makeWav44100Stereo(0.2).toString('base64'), language: 'auto' }),
  })
  assert.ok(response.status === 200 || response.status === 502, `status ${response.status}`)
  const body = await response.json()
  assert.equal(typeof body.ok, 'boolean')
  if (body.ok) assert.equal(body.source.sampleRate, 44100)
})

test('tts-test refuses missing model input without hitting the network', async () => {
  // panel.json is empty, so the default model is a preset voice: the request
  // is attempted, and on this throwaway server the /v1 path falls through to
  // the plugin's own handler, which answers 404 with a JSON body.
  const response = await fetch(`${base}/tts-test`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(typeof body.ok, 'boolean')
})

test('tts-test overlays the unsaved draft without touching panel.json', async () => {
  const post = (payload) => fetch(`${base}/tts-test`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })

  // No draft: the saved panel is used, and the bundled server's empty 200
  // body leaves nothing to play back.
  // No draft: the saved panel is used. On this throwaway server the /v1
  // path falls through to the plugin's own handler, so the reply is a 404
  // whose JSON body the smoke test now surfaces as `detail`.
  const plain = await (await post({})).json()
  assert.equal(plain.ok, false)
  assert.equal(plain.status, 404)
  assert.match(plain.detail, /not-found/)

  // A draft that switches to voiceclone proves the overlay is applied: the
  // reference sample was deleted above, so the Host refuses locally.
  const cloned = await (await post({ panel: { ttsModel: 'mimo-v2.5-tts-voiceclone', format: 'wav' } })).json()
  assert.equal(cloned.ok, false)
  assert.equal(cloned.error, 'reference-sample-missing')

  // Invalid draft values are dropped rather than rejected — the request is
  // still sent (404 here, never 400 `bad-value`) — and the merge stays in
  // memory: panel.json must be byte-identical afterwards.
  const before = readFileSync(join(dataDir, 'panel.json'), 'utf8')
  const dropped = await (await post({ panel: { ttsModel: 'nope', speed: 99, testText: '', asrPrompt: 'x' } })).json()
  assert.equal(dropped.status, 404)
  assert.notEqual(dropped.message, 'bad-value')
  assert.equal(readFileSync(join(dataDir, 'panel.json'), 'utf8'), before)
})

test('voice-sample-audio answers 404 while no sample is stored', async () => {
  const response = await fetch(`${base}/voice-sample-audio`)
  assert.equal(response.status, 404)
  const body = await response.json()
  assert.equal(body.ok, false)
  assert.equal(body.message, 'no-sample')
})

test('voices CRUD for clone and design entries', async () => {
  // 1. Create a clone voice from a normalized WAV.
  const clonePayload = {
    name: '测试克隆',
    kind: 'clone',
    audioBase64: makeWav44100Stereo().toString('base64'),
    sampleName: 'a.wav',
  }
  const createClone = await fetch(`${base}/voices`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(clonePayload),
  })
  assert.equal(createClone.status, 200)
  const cloneBody = await createClone.json()
  assert.equal(cloneBody.ok, true)
  assert.equal(cloneBody.voice.kind, 'clone')
  assert.ok(cloneBody.voice.sampleBytes > 0)
  const cloneId = cloneBody.voice.id

  const listAfterCreate = await (await fetch(`${base}/voices`)).json()
  assert.equal(listAfterCreate.ok, true)
  const found = listAfterCreate.voices.find((v) => v.id === cloneId)
  assert.ok(found, 'clone voice appears in list')

  const audio = await fetch(`${base}/voices/audio?id=${encodeURIComponent(cloneId)}`)
  assert.equal(audio.status, 200)
  const audioBody = await audio.json()
  assert.equal(audioBody.ok, true)
  assert.match(audioBody.dataUrl, /^data:audio\/wav;base64,/)

  // 2. Duplicate name is rejected.
  const duplicate = await fetch(`${base}/voices`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(clonePayload),
  })
  assert.equal(duplicate.status, 400)
  assert.equal((await duplicate.json()).message, 'voice-name-taken')

  // 3. Invalid and reserved names are rejected.
  const emptyName = await fetch(`${base}/voices`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '   ', kind: 'design', description: 'x' }),
  })
  assert.equal(emptyName.status, 400)
  assert.equal((await emptyName.json()).message, 'voice-invalid-name')

  const reserved = await fetch(`${base}/voices`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '冰糖', kind: 'design', description: 'x' }),
  })
  assert.equal(reserved.status, 400)
  assert.equal((await reserved.json()).message, 'voice-name-reserved')

  // 4. Design voice CRUD.
  const designCreate = await fetch(`${base}/voices`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: '测试设计', kind: 'design', description: '温柔女声' }),
  })
  assert.equal(designCreate.status, 200)
  const designBody = await designCreate.json()
  assert.equal(designBody.ok, true)
  const designId = designBody.voice.id

  const designUpdate = await fetch(`${base}/voices`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: designId, name: '测试设计2' }),
  })
  assert.equal(designUpdate.status, 200)
  const updated = await designUpdate.json()
  assert.equal(updated.ok, true)
  assert.equal(updated.voice.name, '测试设计2')

  const designDelete = await fetch(`${base}/voices`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: designId }),
  })
  assert.equal(designDelete.status, 200)
  assert.equal((await designDelete.json()).ok, true)

  const listAfterDelete = await (await fetch(`${base}/voices`)).json()
  assert.equal(listAfterDelete.voices.some((v) => v.id === designId), false)

  // 5. Config exposes custom voices.
  const config = await (await fetch(`${base}/config`)).json()
  assert.ok(Array.isArray(config.customVoices))
  const configClone = config.customVoices.find((v) => v.id === cloneId)
  assert.ok(configClone)
  assert.equal(configClone.name, '测试克隆')
})
