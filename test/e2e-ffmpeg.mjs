/**
 * End-to-end check with real encoder output: ffmpeg writes the kinds of WAV a
 * user actually has, the normalizer converts them, ffprobe confirms the shape
 * MiMo receives. Deleted after it runs.
 */

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { normalizeWave } from '../audio.mjs'

const FFMPEG = 'ffmpeg'
const FFPROBE = 'ffprobe'
const work = mkdtempSync(join(tmpdir(), 'mimo-audio-e2e-'))

/** Run a command and return trimmed stdout. */
function run(bin, args) {
  return execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/** Describe one normalized file with ffprobe. */
function probeOk(path) {
  const out = run(FFPROBE, ['-v', 'error', '-show_entries', 'stream=sample_rate,channels,codec_name', '-of', 'json', path])
  const stream = JSON.parse(out).streams[0] ?? {}
  return { codec: stream.codec_name, rate: Number(stream.sample_rate), channels: Number(stream.channels) }
}

const cases = [
  { name: '44.1k stereo', args: ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le'] },
  { name: '48k mono 24-bit', args: ['-f', 'lavfi', '-i', 'sine=frequency=330:duration=0.8', '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s24le'] },
  { name: '22.05k float32 stereo', args: ['-f', 'lavfi', '-i', 'sine=frequency=220:duration=0.6', '-ar', '22050', '-ac', '2', '-c:a', 'pcm_f32le'] },
  { name: '16k mono (already conforming)', args: ['-f', 'lavfi', '-i', 'sine=frequency=500:duration=0.5', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le'] },
]

let failures = 0
for (const item of cases) {
  const input = join(work, `${item.name.replace(/[^\w]+/g, '-')}.wav`)
  const output = join(work, `out-${item.name.replace(/[^\w]+/g, '-')}.wav`)
  run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...item.args, input])
  const normalized = normalizeWave(readFileSync(input))
  if (!normalized.ok) {
    console.log(`FAIL ${item.name}: ${normalized.message}`)
    failures += 1
    continue
  }
  writeFileSync(output, normalized.audio)
  const probed = probeOk(output)
  const good = probed.codec === 'pcm_s16le' && probed.rate === 16000 && probed.channels === 1
  console.log(`${good ? 'PASS' : 'FAIL'} ${item.name}: seconds=${normalized.seconds.toFixed(3)} converted=${normalized.converted} -> ${probed.codec} ${probed.rate} Hz ${probed.channels}ch`)
  if (!good) failures += 1
}

rmSync(work, { recursive: true, force: true })
console.log(failures === 0 ? 'all ffmpeg cases passed' : `${failures} case(s) failed`)
process.exitCode = failures === 0 ? 0 : 1
