/**
 * MiMo proxy panel — audio intake.
 *
 * One job: turn whatever WAV a user picks (any sample rate, any channel
 * count, 8/16/24/32-bit integer or float) into the one shape MiMo's speech
 * endpoint accepts — 16 kHz, mono, 16-bit PCM — instead of rejecting the file
 * outright. A file that is already in that shape is returned untouched, so
 * dictation recordings pay no re-encode cost and lose no samples.
 *
 * Format ids follow the RIFF/WAVE specification:
 *   0x0001 PCM, 0x0003 IEEE float, 0xFFFE WAVE_FORMAT_EXTENSIBLE (whose
 *   SubFormat GUID's first two bytes carry the real id).
 *
 * Pure functions with no I/O and no dependencies: the Host half imports the
 * normalizer, and `test/audio.test.mjs` exercises it under plain Node.
 */

/** The sample rate every MiMo speech request uses. */
export const TARGET_SAMPLE_RATE = 16000

/** Integer sample widths the decoder understands, in bytes. */
const INTEGER_WIDTHS = new Set([1, 2, 3, 4])

/**
 * Read four ASCII bytes at an offset as a chunk id.
 * @param bytes - the whole file.
 * @param offset - chunk id start.
 * @returns the id, e.g. `'fmt '`.
 */
function chunkId(bytes, offset) {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3])
}

/**
 * Decode one interleaved WAV body into per-channel float samples.
 * @param body - offset of the first sample byte.
 * @param view - DataView over the file.
 * @param bytes - the file.
 * @param fmt - `{ formatTag, channels, bitsPerSample }`.
 * @param frames - complete frames to read.
 * @returns one Float32Array per channel, values in [-1, 1].
 */
function decodeFrames(body, view, bytes, fmt, frames) {
  const { channels, bitsPerSample } = fmt
  const width = bitsPerSample / 8
  const blockAlign = channels * width
  const channelData = Array.from({ length: channels }, () => new Float32Array(frames))
  const isFloat = fmt.formatTag === 3
  for (let frame = 0; frame < frames; frame += 1) {
    const base = body + frame * blockAlign
    for (let channel = 0; channel < channels; channel += 1) {
      const at = base + channel * width
      let value
      if (isFloat) {
        value = bitsPerSample === 32 ? view.getFloat32(at, true) : view.getFloat64(at, true)
      } else if (bitsPerSample === 8) {
        // 8-bit WAV is unsigned with 128 as zero.
        value = (bytes[at] - 128) / 128
      } else if (bitsPerSample === 16) {
        value = view.getInt16(at, true) / 32768
      } else if (bitsPerSample === 24) {
        const raw = view.getUint8(at) | (view.getUint8(at + 1) << 8) | (view.getUint8(at + 2) << 16)
        value = (raw & 0x800000 ? raw - 0x1000000 : raw) / 8388608
      } else {
        value = view.getInt32(at, true) / 2147483648
      }
      if (value > 1) value = 1
      else if (value < -1) value = -1
      channelData[channel][frame] = value
    }
  }
  return channelData
}

/**
 * Average every channel into one mono track.
 * @param channelData - per-channel samples, equal length.
 * @returns the mono track.
 */
function toMono(channelData) {
  if (channelData.length === 1) return channelData[0]
  const frames = channelData[0].length
  const mono = new Float32Array(frames)
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0
    for (let channel = 0; channel < channelData.length; channel += 1) sum += channelData[channel][frame]
    mono[frame] = sum / channelData.length
  }
  return mono
}

/**
 * Resample mono float samples with a short area filter: when lowering the rate
 * every output sample averages the source span it covers (that removes the
 * aliasing a naive point-sampling decimator would fold in), and when raising
 * it, linear interpolation between neighbours.
 * @param samples - mono float samples.
 * @param srcRate - source sample rate in Hz.
 * @param dstRate - destination sample rate in Hz.
 * @returns the resampled track.
 */
function resample(samples, srcRate, dstRate) {
  if (srcRate === dstRate) return samples
  const srcLen = samples.length
  const dstLen = Math.max(1, Math.round((srcLen * dstRate) / srcRate))
  const out = new Float32Array(dstLen)
  const ratio = srcRate / dstRate
  if (dstRate < srcRate) {
    for (let i = 0; i < dstLen; i += 1) {
      const start = i * ratio
      const end = Math.min(srcLen, start + ratio)
      let sum = 0
      let weight = 0
      for (let idx = Math.floor(start); idx < end; idx += 1) {
        const lo = Math.max(start, idx)
        const hi = Math.min(end, idx + 1)
        const span = hi - lo
        if (span <= 0) continue
        sum += samples[idx] * span
        weight += span
      }
      out[i] = weight > 0 ? sum / weight : 0
    }
    return out
  }
  for (let i = 0; i < dstLen; i += 1) {
    const pos = (i * srcRate) / dstRate
    const lo = Math.floor(pos)
    const hi = Math.min(srcLen - 1, lo + 1)
    const frac = pos - lo
    out[i] = samples[lo] * (1 - frac) + samples[hi] * frac
  }
  return out
}

/**
 * Encode mono float samples as a canonical 16-bit PCM WAV.
 * @param samples - mono float samples in [-1, 1].
 * @param sampleRate - output sample rate in Hz.
 * @returns the complete WAV file bytes.
 */
export function encodeMonoWav16(samples, sampleRate = TARGET_SAMPLE_RATE) {
  const dataBytes = samples.length * 2
  const file = Buffer.alloc(44 + dataBytes)
  file.write('RIFF', 0, 'ascii')
  file.writeUInt32LE(36 + dataBytes, 4)
  file.write('WAVE', 8, 'ascii')
  file.write('fmt ', 12, 'ascii')
  file.writeUInt32LE(16, 16)
  file.writeUInt16LE(1, 20) // PCM
  file.writeUInt16LE(1, 22) // mono
  file.writeUInt32LE(sampleRate, 24)
  file.writeUInt32LE(sampleRate * 2, 28)
  file.writeUInt16LE(2, 32)
  file.writeUInt16LE(16, 34)
  file.write('data', 36, 'ascii')
  file.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i]
    const clamped = value > 1 ? 1 : value < -1 ? -1 : value
    file.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2)
  }
  return file
}

/**
 * Parse a WAV file into mono float samples plus its source description.
 * @param bytes - complete file bytes.
 * @returns `{ ok: true, samples, sampleRate, channels, bitsPerSample }` or
 *   `{ ok: false, message }` with a stable `wave-*` code.
 */
function parseWave(bytes) {
  if (bytes.length < 44) return { ok: false, message: 'wave-too-short' }
  if (chunkId(bytes, 0) !== 'RIFF' || chunkId(bytes, 8) !== 'WAVE') {
    return { ok: false, message: 'wave-not-riff' }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let fmt = null
  let dataStart = -1
  let dataBytes = 0
  let pos = 12
  while (pos + 8 <= bytes.length) {
    const id = chunkId(bytes, pos)
    // A RIFF file ends with its chunks; trailing bytes that do not start a
    // printable four-byte id (padding, a recorder's trailer) end the walk
    // instead of being read as a bogus chunk header.
    if (!/^[\x20-\x7e]{4}$/.test(id)) break
    const size = view.getUint32(pos + 4, true)
    const body = pos + 8
    // A truncated tail is tolerated when the declared size merely overflows the
    // file; a chunk claiming more than a kilobyte of missing data is broken.
    if (body + size > bytes.length) {
      if (body + size - bytes.length > 1024) return { ok: false, message: 'wave-truncated' }
    }
    if (id === 'fmt ') {
      if (size < 16 || body + 16 > bytes.length) return { ok: false, message: 'wave-bad-fmt' }
      let formatTag = view.getUint16(body, true)
      const channels = view.getUint16(body + 2, true)
      const sampleRate = view.getUint32(body + 4, true)
      const bitsPerSample = view.getUint16(body + 14, true)
      if (formatTag === 0xfffe && size >= 40 && body + 40 <= bytes.length) {
        // WAVE_FORMAT_EXTENSIBLE: the SubFormat GUID starts 24 bytes in.
        formatTag = view.getUint16(body + 24, true)
      }
      fmt = { formatTag, channels, sampleRate, bitsPerSample }
    } else if (id === 'data') {
      dataStart = body
      dataBytes = Math.min(size, bytes.length - body)
    }
    pos = body + size + (size % 2)
  }
  if (fmt === null) return { ok: false, message: 'wave-no-fmt' }
  if (dataStart < 0 || dataBytes === 0) return { ok: false, message: 'wave-empty' }
  const width = fmt.bitsPerSample / 8
  if (fmt.formatTag !== 1 && fmt.formatTag !== 3) return { ok: false, message: 'wave-unsupported-codec' }
  if (fmt.formatTag === 3 && fmt.bitsPerSample !== 32 && fmt.bitsPerSample !== 64) {
    return { ok: false, message: 'wave-bad-fmt' }
  }
  if (fmt.formatTag === 1 && !INTEGER_WIDTHS.has(width)) return { ok: false, message: 'wave-bad-fmt' }
  if (fmt.channels < 1 || fmt.channels > 32) return { ok: false, message: 'wave-bad-fmt' }
  if (fmt.sampleRate < 1000 || fmt.sampleRate > 384000) return { ok: false, message: 'wave-bad-rate' }
  const blockAlign = fmt.channels * width
  const frames = Math.floor(dataBytes / blockAlign)
  if (frames === 0) return { ok: false, message: 'wave-empty' }
  const channelData = decodeFrames(dataStart, view, bytes, fmt, frames)
  return {
    ok: true,
    samples: toMono(channelData),
    sampleRate: fmt.sampleRate,
    channels: fmt.channels,
    bitsPerSample: fmt.bitsPerSample,
    payload: dataBytes,
  }
}

/**
 * Normalize any readable WAV into the 16 kHz mono 16-bit PCM WAV that MiMo's
 * speech endpoint requires. Already-conforming input is passed through
 * byte-for-byte, so a dictation recording is never re-encoded.
 * @param bytes - whatever the user uploaded.
 * @returns `{ ok: true, audio, seconds, source, converted }` or
 *   `{ ok: false, message }`.
 *   `source`: `{ sampleRate, channels, bitsPerSample }` of the input.
 *   `converted`: whether a new file had to be encoded.
 */
export function normalizeWave(bytes) {
  if (!(bytes instanceof Uint8Array) && !Buffer.isBuffer(bytes)) {
    return { ok: false, message: 'wave-not-riff' }
  }
  const input = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const parsed = parseWave(input)
  if (!parsed.ok) return parsed
  const source = {
    sampleRate: parsed.sampleRate,
    channels: parsed.channels,
    bitsPerSample: parsed.bitsPerSample,
  }
  const alreadyConforming = parsed.sampleRate === TARGET_SAMPLE_RATE
    && parsed.channels === 1
    && parsed.bitsPerSample === 16
  if (alreadyConforming
    && parsed.payload === parsed.samples.length * 2
    && input.length === 44 + parsed.payload) {
    // Already canonical: hand the original bytes straight on, no re-encode.
    return {
      ok: true,
      audio: input,
      seconds: parsed.samples.length / TARGET_SAMPLE_RATE,
      source,
      converted: false,
    }
  }
  const mono = parsed.samples
  const resampled = alreadyConforming ? mono : resample(mono, parsed.sampleRate, TARGET_SAMPLE_RATE)
  const audio = encodeMonoWav16(resampled, TARGET_SAMPLE_RATE)
  return {
    ok: true,
    audio,
    seconds: resampled.length / TARGET_SAMPLE_RATE,
    source,
    converted: true,
  }
}
