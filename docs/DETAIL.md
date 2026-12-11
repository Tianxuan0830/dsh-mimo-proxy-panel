# MiMo voice proxy

A self-contained Settings page for the OpenAI-compatible MiMo voice proxy
that this bundle embeds. Installing the bundle is all it takes: the proxy
runs inside the plugin, wraps the Xiaomi MiMo ASR and TTS models, and needs
no separate checkout, process, or runtime.

## What it shows

- **Address and state** — the built-in proxy's base URL, whether its port
  accepts connections, and whether the built-in proxy serves it or another
  process already did.
- **Health** — the `/health` status line, uptime, and whether the API key
  is configured.
- **Models** — the model ids reported through `/v1/models`.

## What it does

- **Start / Stop proxy** — starts or stops the built-in proxy. Refuses to
  start when the port already belongs to another process. A port edit
  rebinds the listener with the new settings.
- **Test TTS** — sends the synthesis text through `/v1/audio/speech`
  assembled the way the selected model's manual prescribes (preset voice for
  `mimo-v2.5-tts`, the stored reference sample for `-voiceclone`, the voice
  description plus the optional text-polish flag for `-voicedesign`) and
  reports the HTTP status, elapsed time, and byte count. The request carries
  the config card's current, possibly unsaved values: a whitelist of panel
  keys overlays the saved ones in memory only — nothing is written back to
  `panel.json`, and the reference sample still comes from disk. The
  synthesized audio is kept (up to 8 MiB) and played back in a native
  `<audio>` player right under the result; larger audio is reported as
  omitted, and a failed reply includes the first 2000 characters of the
  upstream's error body as readable detail. A missing model-specific input
  is refused before any request is sent, with a hint pointing at the field
  that needs it.
- **Play reference sample** — the voiceclone block's Play button fetches
  `GET /mimo-proxy/voice-sample-audio` on demand and feeds the returned WAV
  data URL to the same player style; a missing sample answers 404
  `no-sample`, rendered as readable prose. Uploading or deleting the sample
  clears the held source.
- **Voice library** — binds an arbitrary OpenAI-compatible TTS service
  to a call name after the configuration card. Its kind switch creates
  mapping entries as well as the v1.4.0 paths — a clone row from an
  uploaded sample, a design row from a description — and while mapping
  rows edit through the form, clone/design rows keep the inline rename,
  delete, audition and call example. The entry stores the model
  (required), the endpoint base URL (empty = the default MiMo upstream,
  http/https only), the service key (empty = the proxy's default key), the
  upstream `voice` value (empty keeps the caller's own), an optional JSON
  object of `extraParams` merged into the upstream body, and a note. Names
  are 1–40 characters and may not clash with a preset. Each row shows the
  binding, renames inline, edits through the form, deletes, plays a
  v1.4.0 clone's stored sample on demand, and expands into a copyable
  call example — the `call.url` together with the JSON body the Host
  hands back. Calls go through `POST /v1/audio/speech` with `voice` =
  the name: the proxy relays the body to `entry.baseUrl` (or the default
  upstream) at `/v1/audio/speech` with `Authorization: Bearer
  (entry.apiKey || default key)`, the entry's `model` dictating the
  request, its `voice` overriding when set, and `extraParams` merged
  underneath — the audio and its content-type come back byte for byte,
  and upstream errors keep their status and body. Entries created before
  v1.5.0 (clone/design) keep their MiMo voiceclone/voicedesign
  switching untouched, so legacy `voices.json` records read and write
  normally with the new fields simply empty. Metadata is stored in
  `voices.json` and samples in `voices/<id>.wav` under the plugin data
  directory; `/v1/audio/voices` tags each library entry with `custom`
  plus its `model` and `note`.
- **Refresh** — re-reads the live state.
- **Configuration** — an editable form backed by two files in the plugin's
  data directory:
  - *Proxy settings* write `.env`: API key, upstream base URL, host, port,
    request timeout and verbose logging. Comments, unknown keys and key
    order are preserved. Key, upstream and timeout apply immediately; a
    host or port change rebinds the built-in listener.
  - *TTS model input* writes `panel.json`: model (`mimo-v2.5-tts`,
    `-voiceclone`, `-voicedesign`), and then a per-model input block —
    the preset voice picker (built-in manual table merged with the live
    `/v1/audio/voices` list and the custom voice library, language and
    gender shown per voice, library entries tagged Clone/Design/Mapping
    with their bound model), the
    voiceclone reference-sample uploader, or the voicedesign description
    with its smart text-preview toggle — followed by shared style
    instructions, synthesis text, speed and audio format. Each model
    carries a collapsed **How this model is customized** guide transcribed
    from the proxy manual's chapter 4. Under `-voiceclone` /
    `-voicedesign` a **Save as named voice** entry takes the current
    stored sample (with the optional style instructions) or the
    description plus an inline name and stores them as a library row
    (`kind=clone` / `kind=design`); a missing sample or empty
    description is refused locally with readable prose before any
    request, and a successful save refreshes the voice picker and the
    library card.
- **Voice input** — registers the `mimo-proxy-asr` recognizer into the
  Harness speech service (when the voice input bundle is mounted), switches
  and persists the default recognizer, and runs an end-to-end transcription
  smoke test.
- **Audio intake** — the voiceclone reference sample and the transcription
  test accept any common audio file. The browser decodes the pick (Web Audio),
  downmixes to mono, resamples to 16 kHz and uploads canonical 16-bit PCM
  WAV; when it cannot decode the file, the Host-side normalizer reads any WAV
  layout (PCM 8/16/24/32-bit, float 32/64, EXTENSIBLE, 1–32 channels,
  1–384 kHz) and converts it instead. Audio that already conforms is passed
  through untouched. Failure codes render as readable prose rather than raw
  `wave-*` identifiers.

## Limitations

- Settings live in `~/.dsh-mimo-proxy` (override with the `MIMO_PROXY_DIR`
  environment variable of the Harness host process; `MIMO_PROXY_PORT` still
  overrides the port above `.env`). On first run the plugin imports any
  legacy `mimo-openai-proxy` directory it finds, so a v1 key survives the
  upgrade.
- All traffic stays same-origin: the page calls `/mimo-proxy/*` routes on
  the Harness web server, which reach the built-in proxy from the host. The
  browser never connects to the proxy directly, though third-party OpenAI
  clients may use `http://127.0.0.1:8787` themselves.
- The API key is shown in clear text to whoever can open this Harness's
  Settings page; it never leaves the host.
- Dictation needs the voice input bundle mounted; the MiMo recognizer is
  registered automatically when it is.
