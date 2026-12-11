# 更新日志 / Changelog

本文件记录 `dsh-mimo-proxy-panel` 的重要变更。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/)，版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。
中文为主，英文为辅（每条目下方附英文摘要）。

All notable changes are documented here. Chinese is the primary language; each entry carries an English summary.

## [1.5.0] - 2026-12-11

自定义音色改为绑定任意 OpenAI 兼容 TTS 服务的模型映射：名称 + 模型 + 接口地址 + 密钥 + 上游 voice + 额外参数 + 备注，voice=名称 调用时按条目路由转发。
Custom voices now bind any OpenAI-compatible TTS service: name + model + endpoint + key + upstream voice + extra params + note, relayed per entry when called with voice=name.

### 新增 / Added

- **模型映射绑定**：音色库条目新增 `model`（必填）、`baseUrl`（留空回退默认 MiMo 上游）、`apiKey`（留空回退代理默认 Key）、`voice`（上游 voice 参数，留空调用方的原值保留）、`extraParams`（合法 JSON 对象，合并进上游请求体）、`note`（备注）六个字段；`POST /mimo-proxy/voices` 接受 `kind: 'mapped'`（或省略 kind 但带 model），`PUT` 支持整套映射字段更新——仅回写请求里出现的键，纯改名不会清空绑定，映射条目不能清空 model（`bad-model`），地址必须是 http(s)（`bad-url`），额外参数必须是 JSON 对象（`bad-extra-params`）。
  - *Entries gained `model` (required), `baseUrl`, `apiKey`, `voice`, `extraParams` and `note`; POST accepts `kind: 'mapped'` (or an omitted kind with a model) and PUT rewrites only the keys sent, refuses a dropped model, a non-http(s) endpoint and a non-object extraParams.*
- **按条目转发**：`POST /v1/audio/speech` 的 `voice` 命中映射条目时，代理把请求体原样转发到 `entry.baseUrl || 默认上游` 的 `/v1/audio/speech`——`model` 以条目为准、`voice` 条目非空时覆盖、`extraParams` 合并其下，`Authorization: Bearer (entry.apiKey || 默认 Key)`；音频响应连同 content-type 原样返回，上游错误状态与正文透传。
  - *A matching entry relays the body to `entry.baseUrl || default upstream` with the entry's model, its voice when set, extraParams merged underneath and `Bearer (entry.apiKey || default key)`; audio and content-type pass through unchanged, and upstream errors are relayed with their status and body.*
- **面板音色库卡片改造**：创建/编辑表单改为调用名称、模型名（必填）、接口地址（留空 = 默认 MiMo 上游）、密钥（密码型，留空 = 代理默认 Key）、上游 voice 参数、额外参数 JSON、备注；列表每行显示名称、类型标记（克隆/设计/映射）、模型、接口地址、上游 voice 与备注，保留内联重命名、删除、克隆音色试听与「调用示例」一键复制；校验在本地先行（名称 1–40 字符、不与预置重名、模型必填、http(s) 地址、JSON 对象）。
  - *The library card's create/edit form now covers name, model (required), endpoint (empty = default MiMo upstream), key (password, empty = proxy default), upstream voice, extra-parameter JSON and a note; rows show the binding summary with rename/edit/delete/audition and the copyable call example, validated locally first.*
- **TTS 测试与音色下拉**：音色选择器合并映射条目并显示「名称 · 映射」，选中时提示请求会按绑定模型转发、模型选择器仅作参考；测试仍发送面板当前 `voice` 值，Host 组装请求并由代理按条目转发。`GET /mimo-proxy/config` 的 `customVoices` 增加 `model` 与 `note`，`GET /v1/audio/voices` 的 `custom` 条目带上 `model` 与 `note`。
  - *The voice picker merges mapping entries as "name · Mapping" with a per-entry forwarding hint; `customVoices` gained `model`/`note`, and `/v1/audio/voices` tags custom entries with them too.*
- **TTS 测试区一键存为命名音色**：「TTS 模型输入」区新增「保存为命名音色」入口——voiceclone 模型把当前已存的克隆参考音频（连同可选的风格指令）存为 `kind=clone` 条目，voicedesign 模型把音色描述存为 `kind=design` 条目；内联名称输入 + 确认/取消，名称复用既有规则（1–40 字符、不与预置重名），没有样本或描述为空时本地给出可读提示、不发请求，成功后音色库列表与 TTS 音色下拉同步刷新。音色库卡片同时恢复克隆/设计创建入口（类型选择切换表单），clone/design 条目的改名、删除、试听与调用示例保持完整。
  - *The TTS inputs gained a **Save as named voice** entry: voiceclone stores the current sample (plus optional style instructions) as a `kind=clone` row, voicedesign stores the description as `kind=design`, with an inline name, local refusal when the sample or description is missing, and an immediate library/picker refresh; the library card restores its clone/design create paths while keeping rename/delete/audition/call example for those rows.*

### 变更 / Changed

- **音色库简介与文案**：卡片简介改为「绑定任意 OpenAI 兼容 TTS 服务」，错误码新增 `bad-model` / `bad-url` / `bad-extra-params` 的中英文可读说明；v1.4.0 的克隆/设计条目与全部旧接口行为保持不变。
  - *The card intro now describes service binding, the new failure codes render as readable prose, and every v1.4.0 clone/design entry keeps its exact behaviour.*

### 新增测试 / Tests

- `test/voices.test.mjs`：映射条目转发到绑定服务（model/voice 被条目覆盖、extraParams 合并、Authorization 为条目 Key、客户端字段保留、不触达 MiMo chat 端点）、留空 baseUrl/key 回退默认上游与默认 Key、无映射字段的旧条目仍走 MiMo 路径（共 9 项）。
- `test/host.test.mjs`：映射条目 CRUD、`bad-model`/`bad-url`/`bad-extra-params` 校验、省略 kind 的隐式映射、PUT 部分更新与 model 不可清空、`/voices/audio` 拒绝映射条目、tts-test 不本地拒绝映射音色、v1.4.0 旧格式 `voices.json` 兼容读写（共 11 项）。
  - *voices.test.mjs covers the relay (entry model/voice overriding, extraParams merge, entry key, fallbacks, legacy rows); host.test.mjs covers CRUD, validation, partial PUTs, the sample-route refusal, tts-test and legacy-file compatibility (9 + 11 tests).*

## [1.4.0] - 2026-12-11

自定义音色库：克隆或文字设计创建命名音色，复制调用链接即可在任何客户端按名称调用。
A custom voice library: create named voices by cloning or describing them, copy the call example, and call them by name anywhere.

### 新增 / Added

- **音色库 API**：新增 `GET / POST / PUT / DELETE /mimo-proxy/voices` 与 `GET /mimo-proxy/voices/audio?id=`——创建（克隆上传归一化后的样本 / 设计提交文字描述）、内联重命名、删除、按需取回克隆样本试听；名称 1–40 字符且不得与预置音色重名，错误码（`voice-name-taken`、`voice-name-reserved`、`voice-invalid-name`、`voice-description-missing`、`bad-kind`、`bad-base64`、`bad-size`、`wave-*`）在面板上显示为可读中英文说明。
  - *New voices CRUD plus a sample-audio route: create (cloned upload or designed description), rename, delete and audition; names are 1–40 characters and may not clash with presets, and every failure code renders as readable prose.*
- **设置页「自定义音色库」卡片**：配置卡之后新增卡片——类型（克隆/设计）、名称、样本文件或描述的创建区；列表每行显示类型标记与样本大小（克隆）或描述摘要（设计），支持内联重命名、删除、克隆一键试听；每行可展开「调用示例」查看 `call.url` 与请求体 JSON 并一键复制。
  - *A Custom voice library card after the configuration card: a create form, per-row kind badge with sample size or description, inline rename/delete/audition, and an expandable call example with copy.*
- **调用链接与模型自动切换**：用 `POST /v1/audio/speech`（`voice` = 音色名称）即可调用自定义音色；代理识别到该名称时自动切换到 `mimo-v2.5-tts-voiceclone`（克隆）或 `mimo-v2.5-tts-voicedesign`（设计），对客户端透明；`GET /v1/audio/voices` 返回的音色带 `custom` 字段标记。
  - *Call `POST /v1/audio/speech` with `voice` = the name; the proxy switches to `-voiceclone` / `-voicedesign` on its own, and `/v1/audio/voices` tags entries with `custom`.*
- **TTS 测试支持自定义音色**：配置卡的音色下拉合并音色库条目（显示「名称 · 克隆/设计」），选中自定义音色时提示代理会自动切换模型、模型选择器仅作参考；测试仍发送面板当前 `voice` 值，无需改测试逻辑。
  - *The voice picker merges library entries as "name · Clone/Design"; selecting one shows the auto-switch hint, and the test still sends the panel's `voice` value.*
- **数据存储**：音色元数据存 `~/.dsh-mimo-proxy/voices.json`，样本存 `~/.dsh-mimo-proxy/voices/<id>.wav`，均不随 npm 包分发。
  - *Metadata lives in `voices.json`, samples in `voices/<id>.wav`, neither shipped inside the npm package.*

### 新增测试 / Tests

- `test/voices.test.mjs`：覆盖克隆音色自动切到 voiceclone、名称带空白仍可匹配、设计音色切到 voicedesign 并携带描述、预置音色保持原模型、`/v1/audio/voices` 标记 `custom`、克隆音色缺样本时返回 `voice-sample-missing`（6 项全通过）。
  - *voices.test.mjs covers model switching for cloned and designed voices, whitespace-tolerant matching, preset voices staying put, the `custom` tag, and the missing-sample refusal (6 tests, all green).*

## [1.3.0] - 2026-12-11

自定义音色之后直接试听：TTS 测试保留合成语音，参考音频也能一键播放。
After customizing a voice, hear it right away: the TTS test keeps the synthesized audio and the reference sample plays back on demand.

### 新增 / Added

- **TTS 测试可试听**：`/v1/audio/speech` 的合成结果不再用完即弃——Host 把音频（≤8 MiB）以 base64 随测试结果返回，面板在结果下方渲染原生播放器，可直接试听并反复播放；超过上限时提示「音频过大，未返回试听」，失败时附上上游返回正文的前 2000 字符，真实错误不再只有一行 HTTP 状态码。
  - *The TTS test now returns the synthesized audio (≤8 MiB, base64) and the panel renders a native player under the result, with an "audio too large" notice above the cap and the upstream's first 2000 error-body characters on failure.*
- **参考音频试听**：新增 `GET /mimo-proxy/voice-sample-audio`，克隆参考音频区新增「试听」按钮，按需取回已存 WAV 播放（上传/删除后自动失效），没有样本时返回 404 `no-sample` 并给出可读文案。
  - *New `GET /mimo-proxy/voice-sample-audio` plus a Play button on the reference-sample block: the stored WAV is fetched on demand, invalidated by upload/delete, and a missing sample answers 404 `no-sample` in readable prose.*
- **改了就能测**：`tts-test` 接受配置卡的未保存草稿，只在白名单键（模型/格式/音色/风格指令/音色描述/智能润色/合成文本/语速）上覆盖已保存值，非法值逐键忽略，合并且只在内存中进行——绝不写盘、不影响 `panel.json`；参考音频仍只从磁盘读取。
  - *The `tts-test` route accepts the config card's unsaved draft: whitelist-only keys overlay the saved values, invalid values are dropped per key, and the merge never touches disk — the reference sample still comes from `panel.json`'s directory file.*

### 变更 / Changed

- **测试按钮语义**：状态卡的「测试 TTS」改为携带配置卡当前可见值，刚改的模型/文本无需先保存即可测试；结果区在成功时显示播放器与试听提示，失败时显示上游错误详情。
  - *Test TTS now sends the config card's visible values, so edits can be tested before Save; the result area shows the player with a playback hint on success and the upstream error detail on failure.*

### 新增测试 / Tests

- `test/host.test.mjs`：`tts-test` 草稿覆盖（voiceclone 无样本时本地拒绝，证明草稿生效）、非法草稿值被忽略且 `panel.json` 字节不变、`voice-sample-audio` 有样本返回 data URL / 无样本 404（共 9 项全通过）。
  - *host.test.mjs covers the draft overlay, invalid-value dropping with an untouched `panel.json`, and `voice-sample-audio` with and without a stored sample (9 tests, all green).*

## [1.2.0] - 2026-12-11

任意音频都能直接用作克隆参考音频与转写样本，不再因采样率/声道被拒。
Any audio now works as a cloning reference and a transcription sample — sample rate and channel count no longer matter.

### 新增 / Added

- **音频自动归一化（浏览器侧）**：面板选中的文件先用 Web Audio `decodeAudioData` 解码、再由 `OfflineAudioContext` 降混为单声道并重采样到 16 kHz、编码成标准 16-bit PCM WAV 后才上传。因此 WAV / MP3 / M4A / AAC / OGG / FLAC / WebM 均可直接选用，参考音频与 ASR 冒烟测试两条链路共用同一套预处理；浏览器不支持解码时回退原始字节，交由 Host 给出可读原因。
  - *Picked files are decoded by Web Audio, downmixed to mono, resampled to 16 kHz and encoded as canonical 16-bit PCM WAV in the browser before upload; WAV/MP3/M4A/AAC/OGG/FLAC/WebM all work, with a raw-byte fallback when decoding is unsupported.*
- **Host 侧 WAV 兜底归一化（`audio.mjs`）**：新增纯函数模块，解析任意 WAV（PCM 8/16/24/32 位、IEEE float 32/64 位、`WAVE_FORMAT_EXTENSIBLE`、任意声道数 1–32、1–384 kHz），降混 + 面积滤波重采样到 16 kHz 单声道后转发；已经合规的录音原样透传，不做二次编码。`voice-sample`、`asr-test` 与 DSH 语音输入 provider 三条链路统一走它。
  - *New pure-function `audio.mjs` decodes any WAV (PCM 8/16/24/32-bit, float 32/64, EXTENSIBLE, 1–32 channels, 1–384 kHz), downmixes and resamples to 16 kHz mono; already-conforming audio passes through untouched. Used by `voice-sample`, `asr-test` and the speech provider.*

### 变更 / Changed

- **错误码中文化**：`wave-bad-rate`、`wave-not-riff` 之类的内部码在面板上显示为可读的中英文说明（「WAV 采样率超出 1–384 kHz」「Host 无法把这个文件当作 WAV 读取」等）；上游返回的自由文本错误原样显示，不再统一折叠成「意外的响应」。
  - *Internal codes such as `wave-bad-rate` now render as readable prose; free-form upstream errors are shown verbatim.*
- **上传提示与文案**：按钮改为「上传音频 / 选择录音」，参考音频上限提示统一为 10 MB，保存成功后显示「已从 44100 Hz / 2 声道转换为 16 kHz 单声道」这类转换说明；克隆参考音频的使用说明同步更新为支持的格式列表。
  - *Upload buttons, the 10 MB hint, a post-save conversion note, and the cloning guide now reflect the wider format support.*

### 新增测试 / Tests

- `test/audio.test.mjs`：覆盖 44.1/48 kHz、8 kHz 上采样、24-bit、float32、EXTENSIBLE、多声道、已合规透传、损坏文件错误码与幂等性（9 项）。
- `test/e2e-ffmpeg.mjs`：用 ffmpeg 生成真实编码文件、ffprobe 复核归一化结果（`npm run test:e2e`）。

## [1.1.0] - 2026-12-10

一键安装即用：代理内嵌进插件，彻底摆脱外部部署。
One-click install: the proxy is now embedded in the bundle, with no external deployment.

### 变更 / Changed

- **代理内嵌**：`server.mjs` 的 OpenAI 兼容代理核心移植为插件内的 `proxy.mjs`，由 Host 半在进程内托管并随插件自动启停；不再 spawn 子进程、不再需要 `mimo-openai-proxy` 目录、Node 运行时或任何其他程序。接口协议与独立版完全一致（`/health`、`/v1/models`、`/v1/audio/voices`、`/v1/audio/speech`、`/v1/audio/transcriptions`），第三方 OpenAI 客户端可照常直连 `127.0.0.1:8787`。
  - *The proxy core is embedded as `proxy.mjs`, owned in-process by the Host half and started with the plugin — no spawned child, no `mimo-openai-proxy` checkout, no extra runtime. The wire protocol is identical to the standalone server.*
- **配置跨平台化**：配置与参考音频移入 `~/.dsh-mimo-proxy` 数据目录（`MIMO_PROXY_DIR` 可覆盖），删除写死的 `D:\...` 路径；首次运行自动迁移 v1 代理目录里的 `.env` / `panel.json` / 参考音频（含已填的 API Key）。Key、上游、超时保存即生效，仅端口/监听地址变更需重新绑定。
  - *Settings and the reference sample moved to a portable data directory with one-time migration from a v1 checkout; key/upstream/timeout apply instantly, only host/port rebinds the listener.*

### 修复 / Fixed

- **修复 client 模块注册名**：`client.js` 的 ModuleLoader id 从 `@local/mimo-proxy-panel` 改为包名 `@tianxuan/dsh-mimo-proxy-panel`——DSH 按包名解析 client 模块，id 不符会拒绝加载并让整页显示 "Failed to load plugins"（v1.0.0 的致命缺陷）。
  - *The client module id now equals the package name, fixing the "Failed to load plugins" page crash of v1.0.0.*

## [1.0.0] - 2026-12-09

首个公开版本，完整接入 DSH 语音链路。
First public release with the full DSH voice pipeline.

### 新增 / Added

- **设置页监督面板**：展示代理地址与端口状态、`/health` 健康信息（运行时长、Key 是否配置）、`/v1/models` 模型列表；一键启动/停止由面板托管的 `server.mjs` 进程，端口被占用时拒绝启动，端口变更自动回收旧进程。
  - *Settings-page panel: proxy address/port state, `/health` info, `/v1/models` list; start/stop the panel-owned `server.mjs` with port-conflict refusal and orphan-free port changes.*
- **在线配置编辑**：`.env`（API Key、上游地址、HOST/PORT、超时、日志开关）与 `panel.json`（TTS 默认值）的读写表单；白名单校验、拒绝换行注入与非法数值，保留注释/未知键/键序，保存托管代理后自动重启生效。
  - *Online editing of `.env` and `panel.json` with whitelist validation, injection rejection, comment/order preservation and auto-restart.*
- **ASR 接入 DSH 语音输入**：Host 半向 `ctx.speechToText` 注册 `mimo-proxy-asr` 识别器（经本地代理转发 MiMo ASR），修复 Cordis `inject` 回调中 Service 方法不可直取的问题；语音输入卡片展示识别器名册、一键切换并持久化默认识别器，支持 ASR prompt 与端到端转写冒烟测试。
  - *Registers `mimo-proxy-asr` into `ctx.speechToText` (fixing the Cordis inject/Service-method access issue), with a provider roster card, persisted default switching, ASR prompt and an end-to-end transcription smoke test.*
- **按模型切换的 TTS 输入界面**（依 `mimo-openai-proxy` README 第 4 章模型讲解手册）：
  - `mimo-v2.5-tts`：预置音色选择器（内置手册音色表 + 在线 `/v1/audio/voices` 合并，标注语言·性别）；
  - `mimo-v2.5-tts-voiceclone`：参考音频上传/删除区（≤10 MB），试听自动改用所存样本；
  - `mimo-v2.5-tts-voicedesign`：音色描述文本域 + 智能润色开关；
  - 三模型共用风格指令、合成文本、语速、格式，每个模型附折叠的「该模型的自定义方式」双语使用说明。
  - *Per-model TTS inputs (preset voice picker / voiceclone sample uploader / voicedesign description with polish toggle), shared instructions-text-speed-format, and a collapsed bilingual usage guide per model.*
- **TTS 冒烟测试**：按所选模型规范组装 `/v1/audio/speech` 请求，返回 HTTP 状态、耗时、字节数；缺失的模型专属输入在本地先拒绝并提示对应字段。
  - *Per-model `/v1/audio/speech` smoke test reporting status, elapsed time and bytes, with local refusal hints for missing model-specific inputs.*
- **发布文档**：中文为主、英文为辅的 README（简介/功能/架构/安装/使用/更新历程）、本更新日志、Release 与分阶段提交历史。
  - *README (Chinese-primary with English summaries), this changelog, a GitHub Release and staged commit history.*
- **npm 发布**：包名 `@tianxuan/dsh-mimo-proxy-panel`（MIT 许可，`publishConfig.access=public`），支持经插件管理器或 `npm install` 一键安装；包名由 `@local/mimo-proxy-panel` 统一改名，本地 profile 依赖与 bundle 声明同步迁移。
  - *Published to npm as `@tianxuan/dsh-mimo-proxy-panel` (MIT, public access) for one-line installs; renamed from `@local/mimo-proxy-panel` with the local profile dependency migrated in lockstep.*

### 修复 / Fixed

- **Cordis Service 访问被拒**：`ctx.inject(['speechToText'], cb)` 回调拿到的 `ctx` 上 Service 方法（`register`/`snapshot`/`configure`）不平铺，直接访问触发 reflect trap（`cannot get property without inject`）且被 try/catch 吞掉，导致 provider 从未注册、面板接口 500；改为在回调内解析 `speech.speechToText` 服务实例并把方法包成普通闭包。
  - *Service methods are not flattened onto the inject callback's ctx; resolving the service instance and wrapping methods as closures fixed provider registration and 500s.*

### 变更 / Changed

- 默认语音识别器由 `xiaomi-mimo-tts-asr` 切换为 `mimo-proxy-asr`（language=auto），持久化于 profile 的 `cordis.patch.yml`。
  - *Default speech provider switched from `xiaomi-mimo-tts-asr` to `mimo-proxy-asr` (language=auto), persisted in the profile patch.*

[1.0.0]: https://github.com/Tianxuan0830/dsh-mimo-proxy-panel/releases/tag/v1.0.0
