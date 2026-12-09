# 更新日志 / Changelog

本文件记录 `dsh-mimo-proxy-panel` 的重要变更。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/)，版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。
中文为主，英文为辅（每条目下方附英文摘要）。

All notable changes are documented here. Chinese is the primary language; each entry carries an English summary.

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
- **npm 发布**：包名 `@tianxuan0830/dsh-mimo-proxy-panel`（MIT 许可，`publishConfig.access=public`），支持经插件管理器或 `npm install` 一键安装；包名由 `@local/mimo-proxy-panel` 统一改名，本地 profile 依赖与 bundle 声明同步迁移。
  - *Published to npm as `@tianxuan0830/dsh-mimo-proxy-panel` (MIT, public access) for one-line installs; renamed from `@local/mimo-proxy-panel` with the local profile dependency migrated in lockstep.*

### 修复 / Fixed

- **Cordis Service 访问被拒**：`ctx.inject(['speechToText'], cb)` 回调拿到的 `ctx` 上 Service 方法（`register`/`snapshot`/`configure`）不平铺，直接访问触发 reflect trap（`cannot get property without inject`）且被 try/catch 吞掉，导致 provider 从未注册、面板接口 500；改为在回调内解析 `speech.speechToText` 服务实例并把方法包成普通闭包。
  - *Service methods are not flattened onto the inject callback's ctx; resolving the service instance and wrapping methods as closures fixed provider registration and 500s.*

### 变更 / Changed

- 默认语音识别器由 `xiaomi-mimo-tts-asr` 切换为 `mimo-proxy-asr`（language=auto），持久化于 profile 的 `cordis.patch.yml`。
  - *Default speech provider switched from `xiaomi-mimo-tts-asr` to `mimo-proxy-asr` (language=auto), persisted in the profile patch.*

[1.0.0]: https://github.com/Tianxuan0830/dsh-mimo-proxy-panel/releases/tag/v1.0.0
