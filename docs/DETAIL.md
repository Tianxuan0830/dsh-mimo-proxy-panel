# MiMo voice proxy

A Settings page that supervises the local OpenAI-compatible proxy
(`mimo-openai-proxy`) wrapping the Xiaomi MiMo ASR and TTS models.

## What it shows

- **Address and state** — the proxy base URL (resolved from the proxy's own
  `.env`), whether its port accepts connections, and whether this Harness
  started the process or it was already running elsewhere.
- **Health** — the `/health` status line, uptime, and whether the API key
  is configured.
- **Models** — the model ids the proxy reports through `/v1/models`.

## What it does

- **Start proxy** — spawns `server.mjs` from the proxy directory and waits
  for the port. Refuses when the port already belongs to another process.
  Starting against a changed port first retires the process this page still
  owns, so a port edit never leaks an orphan.
- **Stop proxy** — stops only a process this page started; a proxy you ran
  yourself is never touched.
- **Test TTS** — sends the saved synthesis text through `/v1/audio/speech`
  assembled the way the selected model's manual prescribes (preset voice for
  `mimo-v2.5-tts`, the stored reference sample for `-voiceclone`, the voice
  description plus the optional text-polish flag for `-voicedesign`) and
  reports the HTTP status, elapsed time, and byte count. A missing
  model-specific input is refused before any request is sent, with a hint
  pointing at the field that needs it.
- **Refresh** — re-reads the live state.
- **Configuration** — an editable form backed by two files in the proxy
  directory:
  - *Proxy settings* write the proxy's `.env`: API key, upstream base URL,
    host, port, request timeout and verbose logging. Comments, unknown keys
    and key order are preserved. Saving while this page owns a running proxy
    restarts it so the new values take effect; anything else is reported as
    "restart the proxy to apply".
  - *TTS model input* writes `panel.json`: model (`mimo-v2.5-tts`,
    `-voiceclone`, `-voicedesign`), and then a per-model input block —
    the preset voice picker (built-in manual table merged with the live
    `/v1/audio/voices` list, language and gender shown per voice), the
    voiceclone reference-sample uploader, or the voicedesign description
    with its smart text-preview toggle — followed by shared style
    instructions, synthesis text, speed and audio format. Each model
    carries a collapsed **How this model is customized** guide transcribed
    from the proxy README's chapter 4.

## Limitations

- The proxy checkout path defaults to `D:\接受\Deepseek Work\mimo-openai-proxy`
  and can be overridden with the `MIMO_PROXY_DIR` environment variable of the
  Harness host process; `MIMO_PROXY_PORT` still overrides the port above
  `.env`. Every other setting lives in `.env` / `panel.json` and is edited
  on the page.
- All traffic stays same-origin: the page calls `/mimo-proxy/*` routes on
  the Harness web server, which reach the proxy from the host. The browser
  never connects to the proxy directly.
- The API key is shown in clear text to whoever can open this Harness's
  Settings page; it never leaves the host.
- Starting requires the proxy directory to contain `server.mjs` and the
  host process to be able to spawn a Node child process.
