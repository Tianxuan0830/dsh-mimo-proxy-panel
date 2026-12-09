# dsh-mimo-proxy-panel

> DeepSeek Harness 设置页插件：监督并配置本地 MiMo OpenAI 兼容语音代理，把语音识别（ASR）与语音合成（TTS）完整接入 DSH。
>
> A DeepSeek Harness settings-page plugin that supervises the local MiMo OpenAI-compatible voice proxy and wires its speech recognition into DSH.

**中文为主 · English below** — 每个章节的中文为完整说明，英文为对应摘要。

---

## 简介

`dsh-mimo-proxy-panel` 是一个 DSH bundle 插件（`@local/mimo-proxy-panel`），在 Harness 的**设置页**新增一个专属面板，用来管理包裹小米 MiMo 语音模型的本地代理 [`mimo-openai-proxy`](../mimo-openai-proxy)（独立项目，零依赖 Node 单文件）：

- **监督**：代理地址、端口连通性、`/health` 健康状态、`/v1/models` 模型列表；
- **启停**：一键启动/停止由本面板托管的代理进程（你自己启动的进程永远不会被误停）；
- **配置**：在线编辑代理的 `.env`（API Key、上游地址、端口、超时、日志）与 `panel.json`（TTS 测试默认值），保存后自动重启生效；
- **接入语音输入**：向 DSH 的 `ctx.speechToText` 注册 `mimo-proxy-asr` 识别器，可一键设为默认识别器；
- **TTS 冒烟测试**：按所选模型的规范组装请求，在线试听并显示耗时与字节数。

**English:** A DSH settings-page bundle that supervises the local `mimo-openai-proxy` process (health, models, start/stop), edits its `.env` / `panel.json` online, registers an `mimo-proxy-asr` speech-recognition provider into DSH, and runs per-model TTS smoke tests.

---

## 功能特性

### 1. 状态与监督卡片

| 项目 | 说明 |
|---|---|
| 地址与状态 | 从代理 `.env` 解析 base URL，检测端口是否监听，标明进程是否由本面板启动 |
| 健康检查 | `/health` 状态行、运行时长、API Key 是否已配置 |
| 模型列表 | 代理 `/v1/models` 返回的模型 id |

### 2. 代理启停

- **启动**：从代理目录拉起 `server.mjs` 并等待端口就绪；端口已被占用时拒绝启动，避免双重监听；
- **停止**：只停止本面板启动的进程；
- **端口变更**：保存新端口时先回收本面板持有的旧进程，绝不留下孤儿进程。

### 3. 配置编辑（在线保存，自动重启）

- **代理设置 → `.env`**：`MIMO_API_KEY`、上游 `MIMO_BASE_URL`、`HOST`、`PORT`、`MIMO_TIMEOUT_MS`、`LOG_VERBOSE`。保留注释、未知键与键序；白名单校验，拒绝换行注入与非法端口/数值。
- **TTS 模型输入 → `panel.json`**：模型选择、按模型切换的输入区（见下节）、风格指令、合成文本、语速、音频格式。

**English:** The form edits the proxy's `.env` (key, upstream, host, port, timeout, logging) and `panel.json` (per-model TTS inputs), validated against a whitelist and persisted with comments/order preserved; saving restarts a proxy this page owns.

### 4. 按模型切换的 TTS 输入界面（依 MiMo TTS 模型讲解手册）

选择不同模型，输入区与使用说明自动切换：

| 模型 | 输入界面 | 说明 |
|---|---|---|
| `mimo-v2.5-tts` | **预置音色选择器** | 内置手册 9 项音色表，并与在线 `/v1/audio/voices` 合并，选项标注语言·性别 |
| `mimo-v2.5-tts-voiceclone` | **参考音频上传区** | 上传/删除克隆参考 WAV（≤10 MB），试听测试会自动改用所存样本 |
| `mimo-v2.5-tts-voicedesign` | **音色描述文本域** | 填写自然语言音色描述，附「智能润色文本预览」开关 |

三个模型共用：风格指令（`instructions`）、合成文本、语速（`speed`）、音频格式；每个模型配折叠的**「该模型的自定义方式」**使用说明（转录自 `mimo-openai-proxy` README 第 4 章）。

**English:** The TTS card switches its inputs with the selected model — preset voice picker / voiceclone reference-sample uploader / voicedesign description with a polish toggle — sharing instructions, text, speed and format, each with a collapsed usage guide.

### 5. 语音输入（ASR）接入 DSH

- 面板把本地代理注册为 DSH 语音识别 provider：**`mimo-proxy-asr`**（云端、language=auto）；
- 语音输入卡片展示当前识别器名册（含 `sensevoice-local` 本地识别器等），一键切换默认识别器并持久化到 profile；
- 支持 ASR 测试提示词（prompt），并可对运行中的代理做端到端转写冒烟测试。

**English:** The Host half registers `mimo-proxy-asr` into `ctx.speechToText`; the Voice input card lists the live provider roster, switches the persisted default provider, and runs an end-to-end transcription smoke test.

---

## 架构

```
浏览器（DSH 设置页）
   │  同源 fetch /mimo-proxy/*（无 CORS）
   ▼
DSH Web 服务器 ──► 本插件 Host 半（index.js）
   │                    ├─ 读写 .env / panel.json
   │                    ├─ 托管 server.mjs 子进程
   │                    └─ ctx.speechToText.register('mimo-proxy-asr')
   ▼
mimo-openai-proxy（127.0.0.1:8787）
   ▼
小米 MiMo Token Plan 上游（ASR / TTS）
```

所有流量保持同源：浏览器只访问 Harness Web 服务器上的 `/mimo-proxy/*` 路由，由 Host 半在本机访问代理，**从不直连 `127.0.0.1:8787`**。

---

## 安装

前提：已部署 [`mimo-openai-proxy`](../mimo-openai-proxy)（含 `.env` 与 `server.mjs`）。

### 方式一：插件管理器安装（推荐）

```powershell
# DSH 设置 → 插件 → 安装 Bundle，填入包名：
@tianxuan0830/dsh-mimo-proxy-panel
# 等价于在 profile 中执行（desktop 为例）：
#   plugin_manager install_bundle "@tianxuan0830/dsh-mimo-proxy-panel"
```

安装器会自动完成依赖落盘、bundle 注册与启用，重载后即可在设置页看到分区。

### 方式二：npm 手动安装

```powershell
# 1. 安装到 DSH profile（desktop 为例）
$profile = "$env:USERPROFILE\.dsh\profiles\desktop"
Set-Location $profile
npm install @tianxuan0830/dsh-mimo-proxy-panel   # 或 pnpm add

# 2. 在 profile 的 package.json 中加入 bundles 声明（dsh.profile.bundles 数组）：
#      "@tianxuan0830/dsh-mimo-proxy-panel"

# 3. 重载插件（设置 → 插件 → 重载）或重启 DeepSeek Harness
```

### 方式三：克隆源码链接（开发者）

```powershell
git clone https://github.com/Tianxuan0830/dsh-mimo-proxy-panel.git
cd dsh-mimo-proxy-panel

# 在 profile 的 package.json dependencies 加入：
#   "@tianxuan0830/dsh-mimo-proxy-panel": "link:D:/你的路径/dsh-mimo-proxy-panel"
# 或直接创建符号链接：
$profile = "$env:USERPROFILE\.dsh\profiles\desktop"
New-Item -ItemType SymbolicLink `
  -Path "$profile\node_modules\@tianxuan0830\dsh-mimo-proxy-panel" `
  -Target (Get-Location)
```

代理目录默认取 `D:\接受\Deepseek Work\mimo-openai-proxy`，可用环境变量 `MIMO_PROXY_DIR` 覆盖；`MIMO_PROXY_PORT` 可覆盖 `.env` 中的端口。

**English:** Prerequisite: a running [`mimo-openai-proxy`](../mimo-openai-proxy). Recommended: install the bundle `@tianxuan0830/dsh-mimo-proxy-panel` from npm through DSH's plugin manager (or `npm install` it into your profile and list it in `dsh.profile.bundles`); clone-and-link works for development. `MIMO_PROXY_DIR` / `MIMO_PROXY_PORT` override the proxy location and port.

---

## 使用说明

1. 打开 **设置 → MiMo 语音代理**（设置页新增的分区，带专属图标）；
2. **状态卡**：确认代理 `在线`，否则点「启动代理」；
3. **配置卡**：
   - *代理设置*：填入 MiMo API Key 与上游地址 → 保存（托管代理自动重启）；
   - *TTS 模型输入*：选模型 → 按界面提示填该项输入 → 设测试文本/语速/格式 → 保存；
4. **语音输入卡**：把默认识别器切到 `mimo-proxy-asr`，点「ASR 测试」验证转写链路；
5. 回到对话页，使用 DSH 的语音输入按钮开始说话。

**English:** Open Settings → MiMo voice proxy, start the proxy, save your API key, pick a TTS model and fill its inputs, switch the default ASR provider to `mimo-proxy-asr`, then use DSH's voice input.

---

## 更新历程 / Update history

| 日期 | 里程碑 | Milestone |
|---|---|---|
| 2026-12-09 | **初版**：设置页监督面板（状态/健康/模型/启停/TTS 测试） | Initial settings-page panel: state, health, models, start/stop, TTS test |
| 2026-12-09 | **配置编辑**：`.env` + `panel.json` 在线读写，白名单校验，保存自动重启 | Online `.env` / `panel.json` editing with whitelist validation and auto-restart |
| 2026-12-09 | **ASR 接入**：注册 `mimo-proxy-asr` 到 DSH 语音输入并设为默认识别器 | Registered `mimo-proxy-asr` into DSH voice input as the default provider |
| 2026-12-09 | **TTS 界面重做**：按三模型动态切换输入界面 + 每模型使用说明 | Per-model dynamic TTS inputs with usage guides |
| 2026-12-09 | **发布 v1.0.0**：建立 GitHub 仓库，补齐 README / CHANGELOG / Release | Published v1.0.0 with README, CHANGELOG and GitHub Release |
| 2026-12-09 | **发布 npm**：`@tianxuan0830/dsh-mimo-proxy-panel`（MIT），改名同步本地 profile | Published `@tianxuan0830/dsh-mimo-proxy-panel` to npm (MIT), renamed local profile link |

> 完整变更记录见 [CHANGELOG.md](CHANGELOG.md)。Complete changes: see [CHANGELOG.md](CHANGELOG.md).

---

## 相关项目

- [`mimo-openai-proxy`](../mimo-openai-proxy) — 零依赖 Node 单文件代理，把小米 MiMo Token Plan 的 ASR/TTS 包装成 OpenAI 兼容接口（本插件的管理对象）。

## 许可

[MIT](LICENSE) © Tianxuan0830。欢迎二次分发与修改，保留版权声明即可。

**English:** [MIT](LICENSE) © Tianxuan0830. Free to reuse and modify with attribution.
