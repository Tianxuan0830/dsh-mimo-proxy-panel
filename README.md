# dsh-mimo-proxy-panel

> DeepSeek Harness 设置页插件：监督并配置本地 MiMo OpenAI 兼容语音代理，把语音识别（ASR）与语音合成（TTS）完整接入 DSH。
>
> A DeepSeek Harness settings-page plugin that supervises the local MiMo OpenAI-compatible voice proxy and wires its speech recognition into DSH.

**中文为主 · English below** — 每个章节的中文为完整说明，英文为对应摘要。

---

## 简介

`dsh-mimo-proxy-panel` 是一个 DSH bundle 插件（`@tianxuan/dsh-mimo-proxy-panel`），在 Harness 的**设置页**新增一个专属面板，管理**内嵌在插件里**的 MiMo OpenAI 兼容语音代理——装好插件即用，无需另行部署 [`mimo-openai-proxy`](../mimo-openai-proxy)、Node 或任何其他程序：

- **监督**：代理地址、端口连通性、`/health` 健康状态、`/v1/models` 模型列表；
- **启停**：一键启动/停止内置代理（你自己启动的外部进程永远不会被误停）；
- **配置**：在线编辑代理设置（API Key、上游地址、端口、超时、日志）与 `panel.json`（TTS 测试默认值），Key/上游/超时保存即生效；
- **接入语音输入**：向 DSH 的 `ctx.speechToText` 注册 `mimo-proxy-asr` 识别器，可一键设为默认识别器；
- **TTS 冒烟测试**：按所选模型的规范组装请求，用配置卡当前可见值（无需先保存）发起测试，显示耗时与字节数，并在结果下方**直接播放合成语音试听**；失败时附带上游返回的错误详情。
- **自定义音色库**：把任意 OpenAI 兼容 TTS 服务绑定成**命名音色**（模型 + 接口地址 + 密钥 + 上游 voice + 额外参数 + 备注），`POST /v1/audio/speech`（`voice` = 名称）即可按条目路由转发，v1.4.0 的克隆/设计音色继续可用。

**English:** A self-contained DSH settings-page bundle: the OpenAI-compatible MiMo voice proxy runs inside the plugin (health, models, start/stop), its settings and per-model TTS inputs are edited online, an `mimo-proxy-asr` provider is registered into DSH voice input, per-model TTS smoke tests run against the built-in proxy and play their synthesized audio back in the page, and the custom voice library binds any OpenAI-compatible TTS service to a name you call by voice=name.

---

## 功能特性

### 1. 状态与监督卡片

| 项目 | 说明 |
|---|---|
| 地址与状态 | 从代理 `.env` 解析 base URL，检测端口是否监听，标明进程是否由本面板启动 |
| 健康检查 | `/health` 状态行、运行时长、API Key 是否已配置 |
| 模型列表 | 代理 `/v1/models` 返回的模型 id |

### 2. 代理启停

- **启动**：启动插件内置的代理服务并绑定端口；端口已被占用时拒绝启动，避免双重监听；
- **停止**：只停止内置代理，外部进程不受影响；
- **端口变更**：保存新端口时自动解绑旧端口、按新配置重新监听。

### 3. 配置编辑（在线保存，即时生效）

- **代理设置 → `.env`**：`MIMO_API_KEY`、上游 `MIMO_BASE_URL`、`HOST`、`PORT`、`MIMO_TIMEOUT_MS`、`LOG_VERBOSE`。保留注释、未知键与键序；白名单校验，拒绝换行注入与非法端口/数值。Key、上游、超时保存后立即生效，端口/监听地址改动自动重新绑定。
- **TTS 模型输入 → `panel.json`**：模型选择、按模型切换的输入区（见下节）、风格指令、合成文本、语速、音频格式。

**English:** The form edits `.env` (key, upstream, host, port, timeout, logging) and `panel.json` (per-model TTS inputs), validated against a whitelist and persisted with comments/order preserved; key/upstream/timeout apply instantly, a port change rebinds the built-in proxy.

### 4. 按模型切换的 TTS 输入界面（依 MiMo TTS 模型讲解手册）

选择不同模型，输入区与使用说明自动切换：

| 模型 | 输入界面 | 说明 |
|---|---|---|
| `mimo-v2.5-tts` | **预置音色选择器** | 内置手册 9 项音色表，并与在线 `/v1/audio/voices` 合并，选项标注语言·性别 |
| `mimo-v2.5-tts-voiceclone` | **参考音频上传区** | 上传/删除/试听克隆参考音频（WAV/MP3/M4A/OGG/FLAC，≤10 MB）；任意采样率与声道数都会自动转成 16 kHz 单声道，点「试听」即可播放已存样本，TTS 测试会自动改用所存样本 |
| `mimo-v2.5-tts-voicedesign` | **音色描述文本域** | 填写自然语言音色描述，附「智能润色文本预览」开关 |

三个模型共用：风格指令（`instructions`）、合成文本、语速（`speed`）、音频格式；每个模型配折叠的**「该模型的自定义方式」**使用说明（转录自 `mimo-openai-proxy` README 第 4 章）。

**保存为命名音色**：voiceclone / voicedesign 模式下，输入区下方提供「保存为命名音色」入口——把当前已存的克隆参考音频（连同可选的风格指令）或音色描述，连同一个名称（1–40 字符、不与预置重名）存进音色库；之后任何客户端都能用 `voice=名称` 调用。没有参考音频或描述为空时会给出可读提示且不发请求，保存成功后音色库列表与 TTS 音色下拉同步刷新。

**TTS 测试与试听**：状态卡的「测试 TTS」直接使用配置卡里当前可见的值（**无需先保存**），Host 保留合成出的音频（≤8 MiB）并在结果下方渲染播放器，可直接试听、反复播放；超过上限时提示「音频过大，未返回试听」，失败时显示上游返回的错误详情。参考音频区的「试听」按钮则按需取回已存 WAV 播放，上传或删除后自动失效。

**English:** The TTS test uses the config card's visible values (no Save needed), keeps the synthesized audio and renders a native player under the result for instant playback; oversized audio is reported instead, and failures carry the upstream's error detail. The reference-sample block's Play button fetches the stored WAV on demand.

**English:** The TTS card switches its inputs with the selected model — preset voice picker / voiceclone reference-sample uploader / voicedesign description with a polish toggle — sharing instructions, text, speed and format, each with a collapsed usage guide.

### 5. 自定义音色库（v1.5.0）

把**任意 OpenAI 兼容 TTS 服务**绑定成一个可直呼的音色名——每个条目记录【模型名 + 接口地址 + 密钥 + 上游 voice 参数 + 额外参数 + 备注】，用 `voice=名称` 调用时代理按条目路由转发：

- **绑定字段**：调用名称（1–40 字符，不与预置音色重名）、模型名（必填，任意上游模型 id）、接口地址（留空 = 默认 MiMo 上游，必须是 http/https）、密钥（留空 = 代理默认 Key，密码型输入）、上游 voice 参数（留空调用方的原值保留）、额外参数（合法 JSON 对象，合并进上游请求体）、备注；
- **管理**：创建区的类型选择可在**映射/克隆/设计**之间切换——映射填绑定字段，克隆上传样本、设计填写描述（沿用 v1.4.0 表单）；列表每行显示名称、类型标记（克隆/设计/映射）、模型、接口地址、上游 voice 与备注，支持内联重命名、表单编辑（映射）、删除，克隆音色仍可一键试听；
- **调用示例**：每行展开显示 `call.url` 与请求体 JSON，点「复制」即得可直接粘贴的调用样例；用 `POST /v1/audio/speech`（`voice` = 音色名称）调用；
- **按条目转发**：命中映射条目时，代理把请求体转发到 `条目 baseUrl || 默认上游` 的 `/v1/audio/speech`（地址填 `https://host` 或 `https://host/v1` 均可，自动补齐 `/v1`）——`model` 以条目为准、`voice` 条目非空时覆盖、`extraParams` 合并其下，`Authorization` 用 `Bearer (条目 Key || 默认 Key)`；音频响应连同 content-type 原样返回；
- **兼容旧条目**：v1.4.0 的克隆/设计音色与 `voices/<id>.wav` 样本原样保留，按名称调用仍自动切换 MiMo voiceclone/voicedesign；
- **数据位置**：元数据存 `~/.dsh-mimo-proxy/voices.json`，样本存 `~/.dsh-mimo-proxy/voices/<id>.wav`（均不在 npm 包内）；
- **`GET /v1/audio/voices`**：返回的音色带 `custom` 字段，并附 `model` 与 `note` 便于前端展示。

**English:** Bind any OpenAI-compatible TTS service to a call name — model, endpoint, key, upstream voice, extra parameters and a note — then call `POST /v1/audio/speech` with `voice` = the name and the proxy relays the request per entry (`model` dictated by the entry, its `voice` when set, `extraParams` merged underneath, `Bearer` key falling back to the proxy default); audio and content-type pass through unchanged. v1.4.0 clone/design entries keep their MiMo behaviour, metadata lives in `voices.json`, samples in `voices/<id>.wav`, and `/v1/audio/voices` tags entries with `custom`, `model` and `note`.

### 6. 语音输入（ASR）接入 DSH

- 面板把本地代理注册为 DSH 语音识别 provider：**`mimo-proxy-asr`**（云端、language=auto）；
- 语音输入卡片展示当前识别器名册（含 `sensevoice-local` 本地识别器等），一键切换默认识别器并持久化到 profile；
- 支持 ASR 测试提示词（prompt），并可对运行中的代理做端到端转写冒烟测试。

**English:** The Host half registers `mimo-proxy-asr` into `ctx.speechToText`; the Voice input card lists the live provider roster, switches the persisted default provider, and runs an end-to-end transcription smoke test.

### 7. 音频格式自动转换

克隆参考音频与转写冒烟测试都不再要求特定的 WAV 规格：

- **浏览器侧**：选中的文件先由 Web Audio `decodeAudioData` 解码，再经 `OfflineAudioContext` 降混为单声道、重采样到 16 kHz，编码成标准 16-bit PCM WAV 后上传。WAV / MP3 / M4A / AAC / OGG / FLAC / WebM 都能直接选用。
- **Host 侧兜底**（`audio.mjs`）：浏览器无法解码时上传原始字节，Host 会解析任意 WAV（PCM 8/16/24/32 位、float 32/64 位、`WAVE_FORMAT_EXTENSIBLE`、1–32 声道、1–384 kHz），降混 + 面积滤波重采样到 16 kHz 单声道再用；已经合规的录音原样透传，不做二次编码。
- **失败时**：错误码（`wave-*`）在面板上显示为可读的中英文说明，例如「WAV 采样率超出 1–384 kHz」，不再是裸码。

**English:** Reference audio and the transcription sample accept any common audio file. The browser decodes it (Web Audio), downmixes to mono, resamples to 16 kHz and uploads canonical PCM WAV; when the browser cannot decode it, the Host-side `audio.mjs` parses any WAV layout and normalizes it instead. Already-conforming recordings pass through untouched, and failure codes render as readable prose.

---

## 架构

```
浏览器（DSH 设置页）
   │  同源 fetch /mimo-proxy/*（无 CORS）
   ▼
DSH Web 服务器 ──► 本插件 Host 半（index.js）
   │                    ├─ 读写数据目录 ~/.dsh-mimo-proxy（.env / panel.json）
   │                    ├─ 自定义音色库（voices.json 元数据 + voices/<id>.wav 样本）
   │                    ├─ 音频归一化（audio.mjs → 16 kHz 单声道 PCM）
   │                    ├─ 内嵌代理核心（proxy.mjs → 127.0.0.1:8787）
   │                    └─ ctx.speechToText.register('mimo-proxy-asr')
   ▼
内嵌 OpenAI 兼容代理（/v1/models、/v1/audio/speech、/v1/audio/transcriptions）
   ▼
小米 MiMo Token Plan 上游（chat/completions）
```

所有流量保持同源：浏览器只访问 Harness Web 服务器上的 `/mimo-proxy/*` 路由，由 Host 半在本机访问内置代理，**从不直连 `127.0.0.1:8787`**。代理核心 `proxy.mjs` 与独立项目 [`mimo-openai-proxy`](../mimo-openai-proxy) 的 `server.mjs` 协议完全一致，第三方 OpenAI 客户端也可直接连 `127.0.0.1:8787`。自定义音色按名称调用时，代理按条目把请求转发到其绑定的 OpenAI 兼容服务（`model`/`voice` 以条目为准），条目未填地址或密钥则回退默认上游与默认 Key；v1.4.0 的克隆/设计音色仍自动切换 MiMo voiceclone/voicedesign。

---

## 安装

**无需任何前提**：代理内嵌在插件里，不用部署 `mimo-openai-proxy`、不用安装 Node 或其他任何程序，装好即自动运行。

### 方式一：插件管理器安装（推荐）

```powershell
# DSH 设置 → 插件 → 安装 Bundle，填入包名：
@tianxuan/dsh-mimo-proxy-panel
# 等价于在 profile 中执行（desktop 为例）：
#   plugin_manager install_bundle "@tianxuan/dsh-mimo-proxy-panel"
```

安装器会自动完成依赖落盘、bundle 注册与启用，重载后即可在设置页看到分区。

### 方式二：npm 手动安装

```powershell
# 1. 安装到 DSH profile（desktop 为例）
$profile = "$env:USERPROFILE\.dsh\profiles\desktop"
Set-Location $profile
npm install @tianxuan/dsh-mimo-proxy-panel   # 或 pnpm add

# 2. 在 profile 的 package.json 中加入 bundles 声明（dsh.profile.bundles 数组）：
#      "@tianxuan/dsh-mimo-proxy-panel"

# 3. 重载插件（设置 → 插件 → 重载）或重启 DeepSeek Harness
```

### 方式三：克隆源码链接（开发者）

```powershell
git clone https://github.com/Tianxuan0830/dsh-mimo-proxy-panel.git
cd dsh-mimo-proxy-panel

# 在 profile 的 package.json dependencies 加入：
#   "@tianxuan/dsh-mimo-proxy-panel": "link:D:/你的路径/dsh-mimo-proxy-panel"
# 或直接创建符号链接：
$profile = "$env:USERPROFILE\.dsh\profiles\desktop"
New-Item -ItemType SymbolicLink `
  -Path "$profile\node_modules\@tianxuan0830\dsh-mimo-proxy-panel" `
  -Target (Get-Location)
```

配置数据存放在 `~/.dsh-mimo-proxy`（Windows 即 `%USERPROFILE%\.dsh-mimo-proxy`）：`.env` 存代理设置、`panel.json` 存 TTS 默认值、`voice-sample.wav` 存克隆参考音频、`voices.json` 与 `voices/<id>.wav` 存自定义音色库（均不随 npm 包分发）。从 v1 升级时会**自动迁移**旧代理目录里的配置（含已填的 API Key），无需手动操作。环境变量 `MIMO_PROXY_DIR` 可改数据目录，`MIMO_PROXY_PORT` 可覆盖 `.env` 中的端口。

**English:** No prerequisites — the proxy is embedded in the bundle. Install `@tianxuan/dsh-mimo-proxy-panel` through DSH's plugin manager (or `npm install` it into your profile); clone-and-link works for development. Settings live in `~/.dsh-mimo-proxy` and are migrated automatically from a legacy v1 proxy directory on first run. `MIMO_PROXY_DIR` / `MIMO_PROXY_PORT` override the data directory and the port.

---

## 使用说明

1. 打开 **设置 → MiMo 语音代理**（设置页新增的分区，带专属图标）；
2. **状态卡**：确认代理 `在线`，否则点「启动代理」；
3. **配置卡**：
   - *代理设置*：填入 MiMo API Key 与上游地址 → 保存（托管代理自动重启）；
   - *TTS 模型输入*：选模型 → 按界面提示填该项输入 → 设测试文本/语速/格式 → 保存；
4. **自定义音色库**：在配置卡下方把外部 TTS 服务绑定成命名音色——填调用名称、模型名、接口地址、密钥、上游 voice、额外参数与备注（地址/密钥留空则回退默认上游与默认 Key），列表里可重命名、编辑、删除；展开「调用示例」点「复制」，在任何 OpenAI 客户端用 `POST /v1/audio/speech`（`voice` = 音色名称）调用，代理按条目路由转发；
5. **试听**：改完直接点状态卡的「测试 TTS」（无需先保存），合成语音会在结果下方的播放器里直接播出；音色复刻模式下还可点参考音频区的「试听」检查样本本身；
6. **语音输入卡**：把默认识别器切到 `mimo-proxy-asr`，点「ASR 测试」验证转写链路；
7. 回到对话页，使用 DSH 的语音输入按钮开始说话。

**English:** Open Settings → MiMo voice proxy, start the proxy, save your API key, pick a TTS model and fill its inputs, press Test TTS to hear the synthesized audio without saving first (and Play to audition the reference sample), create named voices in the custom voice library and call them by name, switch the default ASR provider to `mimo-proxy-asr`, then use DSH's voice input.

---

## 更新历程 / Update history

| 日期 | 里程碑 | Milestone |
|---|---|---|
| 2026-12-09 | **初版**：设置页监督面板（状态/健康/模型/启停/TTS 测试） | Initial settings-page panel: state, health, models, start/stop, TTS test |
| 2026-12-09 | **配置编辑**：`.env` + `panel.json` 在线读写，白名单校验，保存自动重启 | Online `.env` / `panel.json` editing with whitelist validation and auto-restart |
| 2026-12-09 | **ASR 接入**：注册 `mimo-proxy-asr` 到 DSH 语音输入并设为默认识别器 | Registered `mimo-proxy-asr` into DSH voice input as the default provider |
| 2026-12-09 | **TTS 界面重做**：按三模型动态切换输入界面 + 每模型使用说明 | Per-model dynamic TTS inputs with usage guides |
| 2026-12-09 | **发布 v1.0.0**：建立 GitHub 仓库，补齐 README / CHANGELOG / Release | Published v1.0.0 with README, CHANGELOG and GitHub Release |
| 2026-12-09 | **发布 npm**：`@tianxuan/dsh-mimo-proxy-panel`（MIT），改名同步本地 profile | Published `@tianxuan/dsh-mimo-proxy-panel` to npm (MIT), renamed local profile link |
| 2026-12-10 | **发布 v1.1.0**：代理内嵌进插件、一键安装即用；修复 client 模块注册名（Failed to load plugins 根因）、去除写死路径、配置跨平台化并自动迁移 | v1.1.0: self-contained embedded proxy — one-click install, fixed the client module id, portable data dir with automatic migration |
| 2026-12-11 | **发布 v1.3.0**：TTS 测试可试听合成语音（携带未保存草稿）、参考音频一键试听、失败显示上游错误详情 | v1.3.0: playable TTS tests with unsaved-draft support, reference-sample playback, upstream error detail |
| 2026-12-11 | **发布 v1.4.0**：自定义音色库——克隆/设计创建命名音色、内联重命名与试听、调用示例一键复制，TTS 测试音色下拉支持自定义音色 | v1.4.0: custom voice library — clone/design named voices, rename, audition, copy the call example, custom voices in the TTS test |
| 2026-12-11 | **发布 v1.5.0**：自定义音色改为绑定任意 OpenAI 兼容 TTS 服务的模型映射（名称+模型+接口+密钥+上游voice+额外参数+备注），voice=名称 按条目路由转发 | v1.5.0: custom voices bind arbitrary OpenAI-compatible TTS services — name+model+endpoint+key+voice+extra params+note, relayed per entry |

> 完整变更记录见 [CHANGELOG.md](CHANGELOG.md)。Complete changes: see [CHANGELOG.md](CHANGELOG.md).

---

## 相关项目

- [`mimo-openai-proxy`](../mimo-openai-proxy) — 同一代理核心的独立命令行版（**可选**）：只在需要于插件之外单独跑一个 OpenAI 兼容服务时使用。本插件已内嵌该代理，正常安装不需要它。

## 许可

[MIT](LICENSE) © Tianxuan0830。欢迎二次分发与修改，保留版权声明即可。

**English:** [MIT](LICENSE) © Tianxuan0830. Free to reuse and modify with attribution.
