/**
 * Audio intake tests — run with `node --test test/`.
 *
 * These cover the cases a real user hits when they upload a reference sample:
 * phone recordings (44.1/48 kHz stereo), music files (24-bit, float), mono
 * dictation (already conforming), odd layouts (EXTENSIBLE), and broken files.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { TARGET_SAMPLE_RATE, normalizeWave } from '../audio.mjs'

/**
 * Build a synthetic WAV in memory.
 * @param options - `{ seconds, sampleRate, channels, bitsPerSample, formatTag,
 *   extensible, amplitude }`.
 * @returns the file bytes.
 */
function makeWav({
  seconds = 0.5,
  sampleRate = 44100,
  channels = 1,
  bitsPerSample = 16,
  formatTag = 1,
  extensible = false,
  amplitude = 0.5,
} = {}) {
  const frames = Math.round(seconds * sampleRate)
  const width = bitsPerSample / 8
  const blockAlign = channels * width
  const dataBytes = frames * blockAlign
  const fmtBody = extensible ? 40 : 16
  const file = Buffer.alloc(12 + 8 + fmtBody + 8 + dataBytes + (dataBytes % 2))
  file.write('RIFF', 0, 'ascii')
  file.writeUInt32LE(file.length - 8, 4)
  file.write('WAVE', 8, 'ascii')
  file.write('fmt ', 12, 'ascii')
  file.writeUInt32LE(fmtBody, 16)
  file.writeUInt16LE(extensible ? 0xfffe : formatTag, 20)
  file.writeUInt16LE(channels, 22)
  file.writeUInt32LE(sampleRate, 24)
  file.writeUInt32LE(sampleRate * blockAlign, 28)
  file.writeUInt16LE(blockAlign, 32)
  file.writeUInt16LE(bitsPerSample, 34)
  if (extensible) {
    file.writeUInt16LE(22, 36) // cbSize
    file.writeUInt16LE(bitsPerSample, 38) // valid bits
    file.writeUInt32LE(channels === 2 ? 3 : 1, 40) // channel mask
    file.writeUInt16LE(formatTag, 44) // SubFormat GUID begins with the real tag
    for (let i = 46; i < 60; i += 1) file[i] = i === 57 ? 0x10 : 0 // rest of GUID
  }
  const dataTagAt = 20 + fmtBody
  file.write('data', dataTagAt, 'ascii')
  file.writeUInt32LE(dataBytes, dataTagAt + 4)
  const body = dataTagAt + 8
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  for (let frame = 0; frame < frames; frame += 1) {
    const value = amplitude * Math.sin((2 * Math.PI * 440 * frame) / sampleRate)
    for (let channel = 0; channel < channels; channel += 1) {
      const at = body + frame * blockAlign + channel * width
      if (formatTag === 3) view.setFloat32(at, value, true)
      else if (bitsPerSample === 8) file[at] = Math.max(0, Math.min(255, Math.round(128 + value * 127)))
      else if (bitsPerSample === 16) view.setInt16(at, Math.round(value * 32767), true)
      else if (bitsPerSample === 24) {
        const raw = Math.round(value * 8388607) & 0xffffff
        file[at] = raw & 0xff
        file[at + 1] = (raw >> 8) & 0xff
        file[at + 2] = (raw >> 16) & 0xff
      } else view.setInt32(at, Math.round(value * 2147483647), true)
    }
  }
  return file
}

/**
 * Read peak amplitude out of the normalized file's payload.
 * @param wav - a 16-bit mono PCM WAV.
 * @returns the largest absolute sample as a fraction of full scale.
 */
function peakOf(wav) {
  let peak = 0
  for (let at = 44; at + 1 < wav.length; at += 2) {
    const value = Math.abs(wav.readInt16LE(at))
    if (value > peak) peak = value
  }
  return peak / 32768
}

test('normalizes 44.1 kHz stereo to 16 kHz mono', () => {
  const result = normalizeWave(makeWav({ seconds: 1, sampleRate: 44100, channels: 2 }))
  assert.equal(result.ok, true)
  assert.equal(result.audio.readUInt32LE(24), TARGET_SAMPLE_RATE)
  assert.equal(result.audio.readUInt16LE(22), 1)
  assert.equal(result.audio.readUInt16LE(34), 16)
  assert.ok(Math.abs(result.seconds - 1) < 0.01, `seconds ${result.seconds}`)
  assert.ok(Math.abs(peakOf(result.audio) - 0.5) < 0.02, 'amplitude preserved')
  assert.equal(result.source.sampleRate, 44100)
  assert.equal(result.converted, true)
})

test('normalizes 48 kHz mono and keeps the duration', () => {
  const result = normalizeWave(makeWav({ seconds: 0.75, sampleRate: 48000, channels: 1 }))
  assert.equal(result.ok, true)
  assert.equal(result.audio.readUInt32LE(24), TARGET_SAMPLE_RATE)
  assert.ok(Math.abs(result.seconds - 0.75) < 0.01)
})

test('upsamples 8 kHz dictation to 16 kHz', () => {
  const result = normalizeWave(makeWav({ seconds: 0.4, sampleRate: 8000, channels: 1 }))
  assert.equal(result.ok, true)
  assert.equal(result.audio.readUInt32LE(24), TARGET_SAMPLE_RATE)
  assert.ok(Math.abs(result.seconds - 0.4) < 0.02)
  assert.ok(Math.abs(peakOf(result.audio) - 0.5) < 0.05)
})

test('decodes 24-bit and float32 sources', () => {
  const deep = normalizeWave(makeWav({ sampleRate: 22050, bitsPerSample: 24, channels: 2 }))
  assert.equal(deep.ok, true)
  assert.ok(Math.abs(peakOf(deep.audio) - 0.5) < 0.02)

  const float = normalizeWave(makeWav({ sampleRate: 48000, bitsPerSample: 32, formatTag: 3 }))
  assert.equal(float.ok, true)
  assert.ok(Math.abs(peakOf(float.audio) - 0.5) < 0.02)
})

test('decodes WAVE_FORMAT_EXTENSIBLE PCM', () => {
  const result = normalizeWave(makeWav({ sampleRate: 44100, channels: 2, extensible: true }))
  assert.equal(result.ok, true)
  assert.equal(result.source.channels, 2)
  assert.ok(Math.abs(peakOf(result.audio) - 0.5) < 0.02)
})

test('passes a conforming recording through untouched', () => {
  const input = makeWav({ sampleRate: 16000, channels: 1, bitsPerSample: 16 })
  const result = normalizeWave(input)
  assert.equal(result.ok, true)
  assert.equal(result.converted, false)
  assert.equal(result.audio, input)
})

test('mixed channel counts collapse to mono', () => {
  const surround = makeWav({ sampleRate: 44100, channels: 6 })
  const result = normalizeWave(surround)
  assert.equal(result.ok, true)
  assert.equal(result.audio.readUInt16LE(22), 1)
})

test('rejects non-WAV and broken files with stable codes', () => {
  // Long enough to clear the length gate, so the RIFF check is the one hit.
  assert.equal(
    normalizeWave(Buffer.from('this is definitely not a wave file, it carries plenty of bytes')).message,
    'wave-not-riff',
  )
  const short = normalizeWave(Buffer.alloc(10))
  assert.equal(short.message, 'wave-too-short')

  const truncated = makeWav({ seconds: 0.2 }).subarray(0, 3000)
  assert.equal(normalizeWave(truncated).ok, false)

  const empty = makeWav({ seconds: 0.2 })
  empty.writeUInt32LE(0, 40) // data length 0
  assert.equal(normalizeWave(empty).message, 'wave-empty')
})

test('normalized output is itself stable', () => {
  const once = normalizeWave(makeWav({ sampleRate: 44100, channels: 2 }))
  const twice = normalizeWave(once.audio)
  assert.equal(twice.ok, true)
  assert.equal(twice.converted, false)
  assert.ok(Math.abs(twice.seconds - once.seconds) < 0.001)
})
