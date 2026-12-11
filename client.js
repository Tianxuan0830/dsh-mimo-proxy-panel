/**
 * MiMo proxy panel — Client half.
 *
 * One settings page that supervises the embedded OpenAI-compatible proxy
 * the Host half owns: live state plus an editable configuration card. Every
 * read and action goes to the same-origin `/mimo-proxy/*` routes, so the
 * browser never talks to the proxy cross-origin and no CORS or credential
 * handling exists here.
 *
 * The page renders its own theme-token styles as a React child, so unmounting
 * the section removes them with it; no stylesheet outlives the contribution.
 */

window.__ModuleLoader__.load({
  // The loader resolves the factory by package name (see the DSH UI plugin
  // docs): the id must equal package.json's name or the page refuses to load.
  id: '@tianxuan/dsh-mimo-proxy-panel',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useState } = React;

    /** Locale namespace owned by this plugin. */
    const NS = 'settings.mimoProxy';
    /** Same-origin route prefix the Host half claims. */
    const ROUTE = '/mimo-proxy';
    /** Section key: also the id its navigation icon is addressed by. */
    const SECTION_ID = 'mimo-proxy';

    /**
     * The preset voice table from the MiMo TTS manual (chapter 4.5), kept
     * locally so the voice picker stays useful while the proxy is offline;
     * a live `/v1/audio/voices` list is merged over it when reachable.
     * `lang` is a locale code, `gender` an `f`/`m`/'' marker.
     */
    const PRESET_VOICES = [
      { id: 'mimo_default', lang: 'cluster', gender: '' },
      { id: '冰糖', lang: 'zh', gender: 'f' },
      { id: '茉莉', lang: 'zh', gender: 'f' },
      { id: '苏打', lang: 'zh', gender: 'm' },
      { id: '白桦', lang: 'zh', gender: 'm' },
      { id: 'Mia', lang: 'en', gender: 'f' },
      { id: 'Chloe', lang: 'en', gender: 'f' },
      { id: 'Milo', lang: 'en', gender: 'm' },
      { id: 'Dean', lang: 'en', gender: 'm' },
    ];

    /** The three model ids the proxy accepts, in manual order. */
    const TTS_MODEL_IDS = ['mimo-v2.5-tts', 'mimo-v2.5-tts-voiceclone', 'mimo-v2.5-tts-voicedesign'];

    /** English copy for the page and for the Host's result codes. */
    const en = {
      nav: 'MiMo proxy',
      title: 'MiMo voice proxy',
      intro: 'Supervises the built-in OpenAI-compatible proxy that wraps the Xiaomi MiMo ASR and TTS models. It runs inside this plugin — installing the bundle is all it takes. The page reads it through this Harness, never across origins.',
      address: 'Address',
      state: 'State',
      running: 'Running',
      stopped: 'Not running',
      managed: 'Built-in',
      unmanaged: 'External process',
      health: 'Health',
      healthUnknown: 'No health response',
      healthUnreachable: 'Unreachable',
      apiKey: 'API key',
      keyConfigured: 'configured',
      keyMissing: 'missing',
      uptime: 'Uptime',
      models: 'Models',
      noModels: 'The proxy reported no models.',
      start: 'Start proxy',
      stop: 'Stop proxy',
      ttsTest: 'Test TTS',
      refresh: 'Refresh',
      busyStart: 'Starting…',
      busyStop: 'Stopping…',
      busyTts: 'Sending a test phrase…',
      busyRefresh: 'Refreshing…',
      ttsOk: 'TTS test passed: HTTP {status}, {ms} ms, {bytes} bytes.',
      ttsFailed: 'TTS test failed: HTTP {status}.',
      ttsError: 'TTS test failed: {error}',
      noticeStart: 'Proxy started.',
      noticeStop: 'Proxy stopped.',
      noticeFailed: 'The proxy refused this action: {code}',
      loadFailed: 'Could not read the proxy state: {error}',
      configTitle: 'Configuration',
      configIntro: 'Stored in the plugin data directory: the proxy settings edit .env, the TTS defaults edit panel.json.',
      groupProxy: 'Proxy settings',
      groupTts: 'TTS model input',
      labelBaseUrl: 'Upstream base URL',
      labelPort: 'Port',
      labelTimeout: 'Timeout (ms)',
      labelVerbose: 'Verbose logging',
      labelModel: 'Model',
      labelVoice: 'Voice',
      labelSpeed: 'Speed',
      labelFormat: 'Format',
      labelTestText: 'Text to synthesize',
      verboseOff: 'Off',
      verboseOn: 'On',
      showKey: 'Show',
      hideKey: 'Hide',
      save: 'Save',
      busySave: 'Saving…',
      savedNow: 'Configuration saved.',
      savedNeedsRestart: 'Configuration saved. Restart the proxy to apply it.',
      savedRestarted: 'Configuration saved; the proxy restarted and picked it up.',
      restartFailed: 'Configuration saved, but the restart failed: {code}',
      configRejected: 'The configuration was rejected: {code}',
      saveFailed: 'Saving failed: {error}',
      configLoadFailed: 'Could not read the configuration: {error}',
      voicesOffline: 'Start the proxy to load the live voice presets; the built-in table is used meanwhile.',
      restartHint: 'The key, upstream and timeout apply immediately; a port change rebinds the built-in proxy.',
      codeStarted: 'it started',
      codeStopped: 'it stopped',
      'codePort-in-use': 'the port already belongs to another process',
      'codeAlready-running': 'it is already running',
      'codeListen-failed': 'the built-in proxy could not open its port',
      'codeNot-managed': 'there is no built-in proxy to stop',
      'codeNot-running': 'the proxy is not running',
      'codeNot-stopped': 'the old listener did not stop',
      'codeBad-body': 'the request body was rejected',
      'codeBad-value': 'the {key} value was rejected',
      'codeBad-base64': 'the audio upload was not valid base64',
      'codeBad-size': 'the audio file is empty or larger than 10 MB',
      'codeWave-too-short': 'the file is shorter than a WAV header',
      'codeWave-not-riff': 'the Host could not read this as a WAV file',
      'codeWave-truncated': 'the audio file is cut short — re-export or pick another file',
      'codeWave-no-fmt': 'the WAV header is missing its format chunk',
      'codeWave-bad-fmt': 'the WAV sample format is not decodable',
      'codeWave-bad-rate': 'the WAV sample rate is outside 1–384 kHz',
      'codeWave-unsupported-codec': 'the WAV is compressed (not PCM or float) — export it as PCM WAV',
      'codeWave-empty': 'the audio file contains no samples',
      'codeSample-write-failed': 'the reference audio could not be written to disk',
      'codeSample-delete-failed': 'the reference audio could not be deleted',
      'codeInternal': 'the Host reported an internal error',
      'codeNot-found': 'the route was not found',
      codeUnknown: 'unexpected reply {code}',
      inputTitle: 'Voice input',
      inputIntro: 'Sets what the Harness dictate button uses: recognition engine, language hint and transcription style, persisted through the Harness speech service. The MiMo proxy engine calls the built-in proxy below.',
      labelLanguage: 'Language',
      labelAsrPrompt: 'Transcription hint',
      asrPromptPlaceholder: 'Optional style hint forwarded to MiMo, e.g. “Use technical terms.”',
      langAuto: 'Auto detect',
      langZh: 'Chinese',
      langEn: 'English',
      voiceDesignLabel: 'Voice design description',
      voiceDesignHint: 'Used by mimo-v2.5-tts-voicedesign as the voice description; 1–4 natural sentences.',
      voiceCloneTitle: 'Voice-cloning reference audio',
      uploadSample: 'Upload audio',
      deleteSample: 'Delete',
      sampleMissing: 'No reference audio stored yet.',
      sampleStored: 'Stored: {name} ({bytes} bytes)',
      sampleSaved: 'Reference audio saved ({seconds}s).',
      sampleConverted: 'Converted from {rate} Hz / {channels} ch to 16 kHz mono.',
      sampleDeleted: 'Reference audio deleted.',
      sampleTooLarge: 'The reference audio must be 10 MB or smaller.',
      sampleBadFile: 'That file could not be read: {error}',
      runTranscript: 'Transcribe a recording',
      chooseRecording: 'Choose audio',
      busyTranscript: 'Transcribing…',
      busySample: 'Saving reference audio…',
      transcriptOk: 'Transcribed in {ms} ms from {seconds}s of audio: {text}',
      transcriptEmpty: 'Transcribed in {ms} ms, but the model heard no speech.',
      transcriptFailed: 'Transcription failed: {error}',
      notRunning: 'Start the proxy to use voice input.',
      noFileChosen: 'Choose an audio file first.',
      audioTooLarge: 'That recording is too long: the normalized audio must stay under 10 MB.',
      inputSaved: 'Voice input settings saved.',
      inputSaveFailed: 'Saving voice input settings failed: {error}',
      inputProxyDown: 'The proxy is not running; dictation and tests will fail until it starts.',
      labelProvider: 'Recognition engine',
      noSpeechService: 'The speech service is not mounted; enable the voice input bundle to dictate.',
      providerMissing: 'The saved default engine is not registered right now — pick one and save to repair it.',
      speechSaved: 'Voice input defaults saved.',
      speechSaveFailed: 'Saving voice input defaults failed: {error}',
      labelInstructions: 'Style instructions (optional)',
      instructionsPlaceholder: 'Natural-language style, mood or pace hint carried to MiMo as the user message; never spoken aloud. e.g. “Calm and gentle, slightly slower.”',
      labelOptimize: 'Smart text preview',
      optimizeHint: 'Let voicedesign polish (or generate) the utterance text before speaking; the test phrase can stay a rough draft.',
      labelGuide: 'How this model is customized',
      guideTts: 'Preset-voice synthesis with real streaming and a singing mode.\n· Style instructions: natural language in the field above; they are never spoken aloud.\n· Inline tags inside the test phrase: (happy)Great!, (sing)lyrics, [speed up], (tense, deep breath).\n· Director mode: describe role / scene / guidance as three parts.\n· Speed 0.25–4 is translated into a natural-language hint.\nDoes not support voice design or voice cloning.',
      guideClone: '· Upload a few clear seconds of reference audio (WAV, MP3, M4A, OGG, FLAC, ≤10 MB); any sample rate and channel count is converted to 16 kHz mono.\n· Style instructions are optional.\n· Does not support singing, preset voices or voice design.\n· Streaming currently falls back to one-shot delivery.\n· Without a stored sample the test asks you to upload one first.',
      guideDesign: '· Describe the voice in 1–4 sentences: gender, age, timbre, mood, pace, persona, scene.\n· Keep it consistent — avoid contradictory traits and post-processing words like reverb or echo.\n· This model rejects the preset voice field; the description above decides the voice.\n· With smart text preview on, the utterance text is polished before synthesis.',
      guideCommon: '· Model, voice, style, speed and format are stored in panel.json; Save applies them to the test and to synthesis.\n· Formats: mp3 / wav.\n· Full parameter manual: README.md chapter 4 of this bundle.',
      genderFemale: 'Female',
      genderMale: 'Male',
      langCluster: 'Cluster-dependent',
      ttsNeedsSample: 'The TTS test needs a reference WAV — upload one in the fields above.',
      ttsNeedsDescription: 'The TTS test needs a voice description — write one above.',
      ttsDetail: 'Upstream reply: {detail}',
      ttsPlayHint: 'Synthesized audio is ready — play it below.',
      ttsAudioOmitted: 'The audio was too large to return for playback.',
      playSample: 'Play sample',
      busySamplePlay: 'Loading sample…',
      samplePlayFailed: 'Could not play the reference audio: {error}',
      'codeNo-sample': 'no reference audio is stored yet',
      libraryTitle: 'Custom voice library',
      libraryIntro: 'Bind any OpenAI-compatible TTS service: name the voice, point it at a model and endpoint, then call it by name from any client.',
      libraryEmpty: 'No custom voices yet — create the first one above.',
      libraryKind: 'Kind',
      kindClone: 'Clone',
      kindDesign: 'Design',
      kindMapped: 'Mapped',
      libraryName: 'Name',
      libraryNameHint: '1–40 characters, never a preset voice name',
      libraryModel: 'Model',
      libraryModelHint: 'Upstream TTS model id, e.g. gpt-4o-mini-tts',
      libraryBaseUrl: 'Endpoint',
      libraryBaseUrlHint: 'Base URL of an OpenAI-compatible service; empty = default MiMo upstream',
      libraryDefaultUpstream: 'default upstream',
      libraryApiKey: 'API key',
      libraryApiKeyHint: 'Key sent to that service; empty = the proxy default key',
      libraryVoiceParam: 'Upstream voice',
      libraryVoiceParamHint: 'voice value sent upstream; empty keeps the caller’s own',
      libraryExtraParams: 'Extra parameters',
      libraryExtraParamsHint: 'Optional JSON object merged into the upstream body, e.g. {"speed": 1.2}',
      libraryNote: 'Note',
      libraryNoteHint: 'Optional note shown in the list',
      libraryDescription: 'Voice description',
      libraryDescriptionHint: 'Describe the voice in 1–4 natural sentences',
      libraryCreate: 'Create voice',
      busyLibraryCreate: 'Creating…',
      libraryCreated: 'Voice created.',
      libraryCreateFailed: 'Creating the voice failed: {code}',
      libraryEdit: 'Edit',
      libraryEdited: 'Voice updated.',
      libraryEditFailed: 'Updating the voice failed: {code}',
      libraryCancel: 'Cancel',
      libraryRename: 'Rename',
      libraryRenamed: 'Voice renamed.',
      libraryRenameFailed: 'Renaming the voice failed: {code}',
      libraryDelete: 'Delete',
      libraryDeleted: 'Voice deleted.',
      libraryDeleteFailed: 'Deleting the voice failed: {code}',
      libraryPlay: 'Play',
      libraryPlayFailed: 'Could not play this voice: {error}',
      libraryCallTitle: 'Call example',
      libraryCallHint: 'Call POST /v1/audio/speech with this voice name:',
      libraryCopy: 'Copy',
      libraryCopied: 'Call example copied to the clipboard.',
      libraryCopyFailed: 'Copying failed: {error}',
      libraryCustomHint: 'Calling with this voice name makes the proxy switch to the matching MiMo model on its own ({kind} → voiceclone / voicedesign); the model selector is only a reference now.',
      libraryMappedHint: 'Calling with this voice name relays the request to the bound service with model {model}; the model selector is only a reference now.',
      librarySampleMeta: 'Sample: {bytes} bytes',
      libraryMissingFile: 'Choose a reference audio file first.',
      libraryInvalidName: 'The name must be 1–40 characters.',
      libraryInvalidModel: 'The model name is required.',
      libraryInvalidUrl: 'The endpoint must be an http(s) URL, or be left empty.',
      libraryInvalidJson: 'Extra parameters must be a JSON object.',
      libraryTooLarge: 'The audio must be 10 MB or smaller.',
      saveVoiceLabel: 'Save as named voice',
      saveVoiceSaved: 'Voice “{name}” saved to the library.',
      saveVoiceFailed: 'Saving the voice failed: {code}',
      saveVoiceNoSample: 'Upload a cloning reference sample first.',
      saveVoiceNoDescription: 'Write the voice description first.',
      'codeVoice-name-taken': 'that voice name is already taken',
      'codeVoice-name-reserved': 'that name belongs to a preset voice',
      'codeVoice-invalid-name': 'the voice name must be 1–40 characters',
      'codeVoice-sample-missing': 'the cloned voice has no sample audio',
      'codeVoice-not-found': 'no custom voice with that id',
      'codeVoice-not-clone': 'only cloned voices have sample audio',
      'codeVoice-description-missing': 'the design voice needs a description',
      'codeBad-kind': 'the voice kind must be clone, design or mapped',
      'codeBad-model': 'the model name is missing or too long',
      'codeBad-url': 'the endpoint must be an http(s) URL',
      'codeBad-extra-params': 'the extra parameters must be a JSON object',
    };

    /** Simplified Chinese copy, key-checked against English. */
    const zh = {
      nav: 'MiMo 代理',
      title: 'MiMo 语音代理',
      intro: '管理包裹小米 MiMo ASR/TTS 模型的内置 OpenAI 兼容代理。代理随插件内嵌运行，装好即用。本页经由 Harness 同源访问，不跨域直连。',
      address: '地址',
      state: '状态',
      running: '运行中',
      stopped: '未运行',
      managed: '内置代理',
      unmanaged: '外部进程',
      health: '健康检查',
      healthUnknown: '没有健康响应',
      healthUnreachable: '无法连通',
      apiKey: 'API Key',
      keyConfigured: '已配置',
      keyMissing: '缺失',
      uptime: '已运行',
      models: '模型',
      noModels: '代理没有上报任何模型。',
      start: '启动代理',
      stop: '停止代理',
      ttsTest: '测试 TTS',
      refresh: '刷新',
      busyStart: '启动中…',
      busyStop: '停止中…',
      busyTts: '正在发送测试语句…',
      busyRefresh: '刷新中…',
      ttsOk: 'TTS 测试通过：HTTP {status}，{ms} 毫秒，{bytes} 字节。',
      ttsFailed: 'TTS 测试失败：HTTP {status}。',
      ttsError: 'TTS 测试失败：{error}',
      noticeStart: '代理已启动。',
      noticeStop: '代理已停止。',
      noticeFailed: '代理拒绝了这次操作：{code}',
      loadFailed: '读取代理状态失败：{error}',
      configTitle: '配置',
      configIntro: '保存在插件数据目录：代理设置写入 .env，TTS 默认值写入 panel.json。',
      groupProxy: '代理设置',
      groupTts: 'TTS 模型输入',
      labelBaseUrl: '上游地址',
      labelPort: '端口',
      labelTimeout: '超时（毫秒）',
      labelVerbose: '详细日志',
      labelModel: '模型',
      labelVoice: '音色',
      labelSpeed: '语速',
      labelFormat: '音频格式',
      labelTestText: '合成文本',
      verboseOff: '关闭',
      verboseOn: '开启',
      showKey: '显示',
      hideKey: '隐藏',
      save: '保存',
      busySave: '保存中…',
      savedNow: '配置已保存。',
      savedNeedsRestart: '配置已保存，重启代理后生效。',
      savedRestarted: '配置已保存，代理已重启并生效。',
      restartFailed: '配置已保存，但重启失败：{code}',
      configRejected: '配置被拒绝：{code}',
      saveFailed: '保存失败：{error}',
      configLoadFailed: '读取配置失败：{error}',
      voicesOffline: '启动代理后加载在线音色预设；在此之前使用内置音色表。',
      restartHint: 'Key、上游、超时即时生效；端口改动会自动重启内置代理。',
      codeStarted: '已启动',
      codeStopped: '已停止',
      'codePort-in-use': '端口已被其他进程占用',
      'codeAlready-running': '代理已在运行',
      'codeListen-failed': '内置代理没能绑定端口',
      'codeNot-managed': '没有可停止的内置代理',
      'codeNot-running': '代理没有在运行',
      'codeNot-stopped': '旧监听没能停下',
      'codeBad-body': '请求体被拒绝',
      'codeBad-value': '{key} 的值不合法',
      'codeBad-base64': '音频上传的 base64 不合法',
      'codeBad-size': '音频为空或超过 10 MB',
      'codeWave-too-short': '文件比 WAV 头还短',
      'codeWave-not-riff': 'Host 无法把这个文件当作 WAV 读取',
      'codeWave-truncated': '音频文件被截断了，请重新导出或换一个文件',
      'codeWave-no-fmt': 'WAV 头里缺少格式信息',
      'codeWave-bad-fmt': 'WAV 的采样格式无法解码',
      'codeWave-bad-rate': 'WAV 采样率超出 1–384 kHz',
      'codeWave-unsupported-codec': '这个 WAV 是压缩编码（非 PCM/浮点），请导出为 PCM WAV',
      'codeWave-empty': '音频文件里没有采样数据',
      'codeSample-write-failed': '参考音频写入磁盘失败',
      'codeSample-delete-failed': '参考音频删除失败',
      'codeInternal': 'Host 报告内部错误',
      'codeNot-found': '路由不存在',
      codeUnknown: '意外的响应 {code}',
      inputTitle: '语音输入',
      inputIntro: '配置 Harness 听写按钮所用的识别引擎、语言提示与转写风格，经由 Harness 语音服务持久化。MiMo 代理引擎调用下方的内置代理。',
      labelLanguage: '识别语言',
      labelAsrPrompt: '转写提示',
      asrPromptPlaceholder: '可选的风格提示，会转发给 MiMo，例如「使用专业术语」',
      langAuto: '自动检测',
      langZh: '中文',
      langEn: '英文',
      voiceDesignLabel: '音色设计描述',
      voiceDesignHint: 'mimo-v2.5-tts-voicedesign 用它描述音色，写 1–4 句自然语言。',
      voiceCloneTitle: '克隆参考音频',
      uploadSample: '上传音频',
      deleteSample: '删除',
      sampleMissing: '尚未保存参考音频。',
      sampleStored: '已保存：{name}（{bytes} 字节）',
      sampleSaved: '参考音频已保存（{seconds} 秒）。',
      sampleConverted: '已从 {rate} Hz / {channels} 声道转换为 16 kHz 单声道。',
      sampleDeleted: '参考音频已删除。',
      sampleTooLarge: '参考音频不能超过 10 MB。',
      sampleBadFile: '读取该文件失败：{error}',
      runTranscript: '转写一段录音',
      chooseRecording: '选择录音',
      busyTranscript: '转写中…',
      busySample: '保存参考音频中…',
      transcriptOk: '转写成功：音频 {seconds} 秒，耗时 {ms} 毫秒 —— {text}',
      transcriptEmpty: '转写完成（{ms} 毫秒），但没有识别到语音。',
      transcriptFailed: '转写失败：{error}',
      notRunning: '请先启动代理，语音输入才能用。',
      noFileChosen: '请先选择一个音频文件。',
      audioTooLarge: '这段录音太长了：归一化后的音频必须小于 10 MB。',
      inputSaved: '语音输入设置已保存。',
      inputSaveFailed: '保存语音输入设置失败：{error}',
      inputProxyDown: '代理没有在运行；听写和测试在它启动前都会失败。',
      labelProvider: '识别引擎',
      noSpeechService: '语音服务未挂载；启用语音输入 bundle 后才能听写。',
      providerMissing: '保存的默认引擎当前未注册——选一个并保存即可修复。',
      speechSaved: '语音输入默认值已保存。',
      speechSaveFailed: '保存语音输入默认值失败：{error}',
      labelInstructions: '风格指令（可选）',
      instructionsPlaceholder: '自然语言的风格/情绪/语速指令，作为 user 消息发给 MiMo，不会被念出来。例如「温柔平静的语气，语速稍慢」。',
      labelOptimize: '智能润色文本',
      optimizeHint: '让 voicedesign 在合成前先润色（或生成）播报文本，下方测试文本只写个大意即可。',
      labelGuide: '该模型的自定义方式',
      guideTts: '预置音色合成，支持真流式与唱歌模式。\n· 风格指令：写在上方输入框，自然语言即可，不会被念出来。\n· 行内标签：直接写进测试文本，如 (开心)太好了！、(唱歌)歌词、[语速加快]、（紧张，深呼吸）。\n· 导演模式：按角色 / 场景 / 指导三段式描述。\n· 语速 0.25–4，代理会翻译成自然语言语速提示。\n不支持音色设计与音色复刻。',
      guideClone: '· 上传几秒清晰的参考音频（WAV/MP3/M4A/OGG/FLAC，≤10MB）；任意采样率与声道数都会自动转成 16 kHz 单声道。\n· 风格指令可选填。\n· 不支持唱歌、预置音色与音色设计。\n· 流式当前为兼容模式：推理完成后一次性返回。\n· 没有保存参考音频时，测试会提示先上传。',
      guideDesign: '· 音色描述写 1–4 句：性别/年龄/音质/情绪/语速/人设/场景。\n· 保持一致、避免互相矛盾的特征，别写混响、回声等后期处理词。\n· 该模型不接受预置音色字段，声音完全由上方描述决定。\n· 开启智能润色后，播报文本会先被改写再合成。',
      guideCommon: '· 模型、音色、风格、语速与格式保存在 panel.json，点「保存」后立即用于测试与合成。\n· 音频格式：mp3 / wav。\n· 完整参数手册：插件包 README.md 第 4 章。',
      genderFemale: '女',
      genderMale: '男',
      langCluster: '随集群',
      ttsNeedsSample: 'TTS 测试需要参考 WAV——请先在上方字段区上传。',
      ttsNeedsDescription: 'TTS 测试需要音色描述——请先在上方填写。',
      ttsDetail: '上游返回：{detail}',
      ttsPlayHint: '合成音频已就绪，可在下方播放器试听。',
      ttsAudioOmitted: '音频过大，未返回试听。',
      playSample: '试听',
      busySamplePlay: '取样中…',
      samplePlayFailed: '试听参考音频失败：{error}',
      'codeNo-sample': '尚未保存参考音频',
      libraryTitle: '自定义音色库',
      libraryIntro: '绑定任意 OpenAI 兼容 TTS 服务：起个名称、填模型与接口地址，即可在任何客户端按名称调用。',
      libraryEmpty: '还没有自定义音色——在上方创建第一个。',
      libraryKind: '类型',
      kindClone: '克隆',
      kindDesign: '设计',
      kindMapped: '映射',
      libraryName: '名称',
      libraryNameHint: '1–40 个字符，不能与预置音色重名',
      libraryModel: '模型',
      libraryModelHint: '上游 TTS 模型名，如 gpt-4o-mini-tts',
      libraryBaseUrl: '接口地址',
      libraryBaseUrlHint: 'OpenAI 兼容服务的 Base URL；留空 = 默认 MiMo 上游',
      libraryDefaultUpstream: '默认上游',
      libraryApiKey: 'API Key',
      libraryApiKeyHint: '发给该服务的密钥；留空 = 代理默认 Key',
      libraryVoiceParam: '上游 voice',
      libraryVoiceParamHint: '转发给上游的 voice 值；留空则沿用调用方的',
      libraryExtraParams: '额外参数',
      libraryExtraParamsHint: '可选的 JSON 对象，会合并进上游请求体，如 {"speed": 1.2}',
      libraryNote: '备注',
      libraryNoteHint: '可选，显示在列表里',
      libraryDescription: '音色描述',
      libraryDescriptionHint: '用 1–4 句自然语言描述这个音色',
      libraryCreate: '创建音色',
      busyLibraryCreate: '创建中…',
      libraryCreated: '音色已创建。',
      libraryCreateFailed: '创建音色失败：{code}',
      libraryEdit: '编辑',
      libraryEdited: '音色已更新。',
      libraryEditFailed: '更新音色失败：{code}',
      libraryCancel: '取消',
      libraryRename: '重命名',
      libraryRenamed: '音色已重命名。',
      libraryRenameFailed: '重命名失败：{code}',
      libraryDelete: '删除',
      libraryDeleted: '音色已删除。',
      libraryDeleteFailed: '删除失败：{code}',
      libraryPlay: '试听',
      libraryPlayFailed: '试听该音色失败：{error}',
      libraryCallTitle: '调用示例',
      libraryCallHint: '用该音色名称调用 POST /v1/audio/speech：',
      libraryCopy: '复制',
      libraryCopied: '调用示例已复制到剪贴板。',
      libraryCopyFailed: '复制失败：{error}',
      libraryCustomHint: '用该音色名称调用时，代理会自动切换到对应的 MiMo 模型（{kind} → voiceclone / voicedesign），此时模型选择器仅作参考。',
      libraryMappedHint: '用该音色名称调用时，请求会按绑定的模型 {model} 转发到对应服务，此时模型选择器仅作参考。',
      librarySampleMeta: '样本：{bytes} 字节',
      libraryMissingFile: '请先选择参考音频文件。',
      libraryInvalidName: '名称必须为 1–40 个字符。',
      libraryInvalidModel: '请填写模型名。',
      libraryInvalidUrl: '接口地址必须是 http(s) 地址，或留空。',
      libraryInvalidJson: '额外参数必须是 JSON 对象。',
      libraryTooLarge: '音频不能超过 10 MB。',
      saveVoiceLabel: '保存为命名音色',
      saveVoiceSaved: '音色「{name}」已保存到音色库。',
      saveVoiceFailed: '保存音色失败：{code}',
      saveVoiceNoSample: '请先上传克隆参考音频。',
      saveVoiceNoDescription: '请先填写音色描述。',
      'codeVoice-name-taken': '这个音色名称已被占用',
      'codeVoice-name-reserved': '这个名称属于预置音色',
      'codeVoice-invalid-name': '音色名称必须为 1–40 个字符',
      'codeVoice-sample-missing': '该克隆音色没有样本音频',
      'codeVoice-not-found': '没有这个 id 的自定义音色',
      'codeVoice-not-clone': '只有克隆音色才有样本音频',
      'codeVoice-description-missing': '设计音色需要填写描述',
      'codeBad-kind': '音色类型只能是克隆、设计或映射',
      'codeBad-model': '模型名缺失或过长',
      'codeBad-url': '接口地址必须是 http(s) 地址',
      'codeBad-extra-params': '额外参数必须是 JSON 对象',
    };

    /** Fill `{name}` placeholders without pulling in a template library. */
    const fill = (text, vars) => text.replace(/\{(\w+)\}/g, (all, key) => (key in vars ? String(vars[key]) : all));

    /**
     * Base64-encode bytes in chunks; a single `fromCharCode` call would blow
     * the call stack on a 10 MB reference sample.
     * @param bytes - raw file bytes.
     * @returns canonical base64 text.
     */
    const toBase64 = (bytes) => {
      let binary = '';
      const CHUNK = 0x8000;
      for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
      }
      return btoa(binary);
    };

    /**
     * Turn the Host's base64 audio into an object URL for the native player.
     * `atob` decodes in one call, so no chunking is needed on this path.
     * @param base64 - raw base64 text, no `data:` prefix.
     * @param type - MIME type the Host reported for the audio.
     * @returns an object URL the caller must revoke when it is done.
     */
    const makeAudioUrl = (base64, type) => {
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return URL.createObjectURL(new Blob([bytes], { type: type || 'audio/mpeg' }));
    };

    /** The one sample rate MiMo speech accepts; the browser resamples to it. */
    const TARGET_RATE = 16000;

    /**
     * Encode mono float samples as a canonical 16-bit PCM WAV.
     * @param samples - mono samples in [-1, 1].
     * @param sampleRate - rate in Hz.
     * @returns the WAV bytes.
     */
    const encodeWav16 = (samples, sampleRate) => {
      const dataBytes = samples.length * 2;
      const file = new ArrayBuffer(44 + dataBytes);
      const view = new DataView(file);
      const writeText = (offset, text) => {
        for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
      };
      writeText(0, 'RIFF');
      view.setUint32(4, 36 + dataBytes, true);
      writeText(8, 'WAVE');
      writeText(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeText(36, 'data');
      view.setUint32(40, dataBytes, true);
      for (let i = 0; i < samples.length; i += 1) {
        const value = Math.max(-1, Math.min(1, samples[i]));
        view.setInt16(44 + i * 2, Math.round(value * 32767), true);
      }
      return new Uint8Array(file);
    };

    /**
     * Decode whatever the browser can read (WAV, MP3, M4A, OGG, FLAC, WebM)
     * into the 16 kHz mono WAV every MiMo speech call needs. The browser's own
     * decoder does the format work and `OfflineAudioContext` does the
     * downmix/resample, so no server-side codec is required.
     * @param raw - the file's bytes.
     * @returns the normalized WAV, or null when decoding is unsupported.
     */
    const toMono16kWav = async (raw) => {
      const AudioCtx = window.AudioContext ?? window.webkitAudioContext;
      const OfflineCtx = window.OfflineAudioContext ?? window.webkitOfflineAudioContext;
      if (AudioCtx === undefined || OfflineCtx === undefined) return null;
      const decoder = new AudioCtx();
      try {
        // decodeAudioData detaches its input, so hand it a private copy.
        const decoded = await decoder.decodeAudioData(raw.slice(0));
        const frames = Math.max(1, Math.ceil(decoded.duration * TARGET_RATE));
        const offline = new OfflineCtx(1, frames, TARGET_RATE);
        const source = offline.createBufferSource();
        source.buffer = decoded;
        source.connect(offline.destination);
        source.start();
        const rendered = await offline.startRendering();
        return encodeWav16(rendered.getChannelData(0), TARGET_RATE);
      } finally {
        if (typeof decoder.close === 'function') void decoder.close();
      }
    };

    /**
     * Prepare one picked file for a MiMo speech call: normalize it in the
     * browser when possible, otherwise hand the Host the original bytes and
     * let it explain what is wrong.
     * @param file - the `File` from an upload input.
     * @returns `{ bytes, converted }`.
     */
    const prepareAudio = async (file) => {
      const raw = await file.arrayBuffer();
      let converted = null;
      try {
        converted = await toMono16kWav(raw);
      } catch {
        converted = null;
      }
      return { bytes: converted ?? new Uint8Array(raw), converted: converted !== null };
    };

    /** Read a Host result code as localized prose; unknown codes fall back to the page's own language. */
    const describeCode = (t, code, extra) => {
      const text = typeof code === 'string' && code !== '' ? code : null;
      if (text === null) return t('codeUnknown').replace('{code}', '—');
      const key = `code${text.charAt(0).toUpperCase()}${text.slice(1)}`;
      if (en[key] !== undefined) return fill(t(key), { code: text, ...extra });
      // Free-form upstream text (an HTTP error body, a decoder message) reads
      // better verbatim than as "unexpected reply".
      if (/\s/.test(text)) return text;
      return fill(t('codeUnknown'), { code: text, ...extra });
    };

    /** Uptime in the largest unit that stays readable. */
    const formatUptime = (seconds) => {
      if (!Number.isFinite(seconds) || seconds < 0) return null;
      const total = Math.floor(seconds);
      if (total < 60) return `${total}s`;
      const minutes = Math.floor(total / 60);
      if (minutes < 60) return `${minutes}m ${total % 60}s`;
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return `${hours}h ${minutes % 60}m`;
      return `${Math.floor(hours / 24)}d ${hours % 24}h`;
    };

    /**
     * Component-local styles: mounted and removed with the section itself.
     * Every color resolves through a `--dsw-alias-*` token so the page follows
     * the active theme instead of freezing one palette.
     * @returns the style element.
     */
    function PanelStyles() {
      const css = `
.mpp-section { display: flex; flex-direction: column; gap: 12px; max-width: 720px; color: var(--dsw-alias-label-primary); }
.mpp-title { margin: 0; font-size: 16px; line-height: 24px; font-weight: 500; color: var(--dsw-alias-label-primary); }
.mpp-intro { margin: 0; font-size: 14px; line-height: 22px; color: var(--dsw-alias-label-tertiary); }
.mpp-card { box-sizing: border-box; border: 0.5px solid var(--dsw-alias-settings-card-stroke); background: var(--dsw-alias-settings-card-fill); border-radius: var(--dsw-radius-xl); padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.mpp-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.mpp-dot { box-sizing: border-box; flex: none; width: 8px; height: 8px; border-radius: 50%; }
.mpp-dotOn { background: var(--dsw-alias-state-success-primary); }
.mpp-dotOff { background: var(--dsw-alias-state-error-primary); }
.mpp-name { font-size: 14px; line-height: 22px; font-weight: 500; color: var(--dsw-alias-label-primary); font-family: ui-monospace, Consolas, monospace; }
.mpp-badge { padding: 1px 6px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-xs); font-size: 11px; line-height: 16px; color: var(--dsw-alias-label-secondary); }
.mpp-facts { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); }
.mpp-factValue { color: var(--dsw-alias-label-primary); font-family: ui-monospace, Consolas, monospace; }
.mpp-block { display: flex; flex-direction: column; gap: 6px; }
.mpp-blockLabel { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.mpp-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.mpp-chip { padding: 2px 8px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-secondary); font-family: ui-monospace, Consolas, monospace; }
.mpp-empty { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.mpp-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.mpp-btn { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; height: 32px; padding: 0 14px; border-radius: var(--dsw-radius-md); font: inherit; font-size: 13px; line-height: 20px; cursor: pointer; }
.mpp-btn:disabled { opacity: 0.4; cursor: default; }
.mpp-btn:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); }
.mppPrimary { border: none; background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.mppSecondary { border: 0.5px solid var(--dsw-alias-border-l3); background: transparent; color: var(--dsw-alias-label-primary); }
.mpp-note { margin: 0; font-size: 12px; line-height: 18px; }
.mppOk { color: var(--dsw-alias-state-success-primary); }
.mppErr { color: var(--dsw-alias-state-error-primary); }
.mppWarn { color: var(--dsw-alias-state-warn-label); }
.mpp-groupTitle { margin: 2px 0 0; font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.mpp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 10px 12px; }
.mpp-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.mpp-wide { grid-column: 1 / -1; }
.mpp-input, .mpp-select { box-sizing: border-box; width: 100%; height: 30px; padding: 0 8px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-input-fill, var(--dsw-alias-settings-card-fill)); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 20px; }
.mpp-textarea { box-sizing: border-box; width: 100%; min-height: 54px; padding: 6px 8px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-input-fill, var(--dsw-alias-settings-card-fill)); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 20px; resize: vertical; }
.mpp-input:focus-visible, .mpp-select:focus-visible, .mpp-textarea:focus-visible { outline: none; border-color: var(--dsw-alias-state-business-primary); box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, transparent); }
.mpp-keyRow { display: flex; gap: 6px; align-items: stretch; }
.mpp-keyRow .mpp-input { flex: 1; min-width: 0; font-family: ui-monospace, Consolas, monospace; }
.mpp-reveal { flex: none; height: 30px; }
.mpp-voiceMeta { font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); }
.mpp-check { display: flex; gap: 6px; align-items: flex-start; font-size: 13px; line-height: 20px; color: var(--dsw-alias-label-primary); cursor: pointer; }
.mpp-check input { flex: none; margin: 3px 0 0; accent-color: var(--dsw-alias-state-business-primary); }
.mpp-guide { box-sizing: border-box; border: 0.5px dashed var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-md); padding: 6px 10px; background: transparent; }
.mpp-guideSummary { cursor: pointer; font-size: 12px; line-height: 18px; font-weight: 500; color: var(--dsw-alias-label-secondary); }
.mpp-guideSummary:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); border-radius: var(--dsw-radius-xs); }
.mpp-guideBody { display: flex; flex-direction: column; gap: 6px; padding-top: 6px; }
.mpp-guideBody .mpp-note { white-space: pre-line; color: var(--dsw-alias-label-secondary); }
.mpp-saveRow { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.mpp-audio { box-sizing: border-box; width: 100%; max-width: 100%; min-width: 0; height: 36px; color: var(--dsw-alias-label-primary); accent-color: var(--dsw-alias-state-business-primary); background: transparent; }
.mpp-detail { white-space: pre-wrap; word-break: break-all; }
.mpp-row { display: flex; flex-direction: column; gap: 6px; padding-top: 8px; border-top: 0.5px solid var(--dsw-alias-border-l3); }
.mpp-rowHead { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.mpp-rowMeta { flex: 1 1 160px; min-width: 0; font-size: 12px; line-height: 18px; color: var(--dsw-alias-label-tertiary); word-break: break-word; }
.mpp-code { box-sizing: border-box; width: 100%; margin: 0; padding: 6px 8px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-input-fill, var(--dsw-alias-settings-card-fill)); color: var(--dsw-alias-label-primary); font-family: ui-monospace, Consolas, monospace; font-size: 12px; line-height: 18px; white-space: pre-wrap; word-break: break-all; }
@media (hover: hover) {
  .mppPrimary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
  .mppSecondary:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-solid); }
}`;
      return h('style', { 'data-mimo-proxy-panel': '' }, css);
    }

    /** One label/value line in the facts row. */
    function Fact({ label, value }) {
      return h('span', null,
        h('span', { className: 'mpp-blockLabel' }, `${label} `),
        h('span', { className: 'mpp-factValue' }, value));
    }

    /** One form field: label above its control. */
    function Field({ label, wide, children }) {
      return h('label', { className: wide ? 'mpp-field mpp-wide' : 'mpp-field' },
        h('span', { className: 'mpp-blockLabel' }, label),
        children);
    }

    /** Language names the voice table uses, falling back to the raw code. */
    const langLabelOf = (t, code) => (code === 'auto' ? t('langAuto') : code === 'zh' ? t('langZh') : code === 'en' ? t('langEn') : code);

    /**
     * The preset voice picker's options: the live `/v1/audio/voices` list
     * merged over the manual's built-in table, so the picker works even
     * while the proxy is offline, then the custom voice library entries
     * addressed by their name — that name is the `voice` value every call
     * carries, and its `custom` marker drives the model-switch hint.
     * @param voices - live voice rows from the Host.
     * @param customVoices - `{ id, name, kind }` rows from the library.
     * @returns ordered `{ id, lang, gender, custom? }` options.
     */
    const mergeVoiceOptions = (voices, customVoices) => {
      const options = PRESET_VOICES.map((item) => ({ ...item }));
      const seen = new Set(options.map((item) => item.id));
      for (const voice of Array.isArray(voices) ? voices : []) {
        const id = typeof voice?.id === 'string' ? voice.id : '';
        if (id !== '' && !seen.has(id)) {
          seen.add(id);
          options.push({ id, lang: '', gender: '' });
        }
      }
      for (const custom of Array.isArray(customVoices) ? customVoices : []) {
        const name = typeof custom?.name === 'string' ? custom.name : '';
        if (name !== '' && !seen.has(name)) {
          seen.add(name);
          const kind = custom.kind === 'clone' || custom.kind === 'design' ? custom.kind : 'mapped';
          options.push({ id: name, lang: '', gender: '', custom: kind, model: typeof custom.model === 'string' ? custom.model : '' });
        }
      }
      return options;
    };

    /** One preset's human summary: language · gender, skipping empty parts. */
    const voiceMetaText = (t, option) => {
      const parts = [];
      if (option.lang === 'cluster') parts.push(t('langCluster'));
      else if (option.lang === 'zh' || option.lang === 'en') parts.push(langLabelOf(t, option.lang));
      if (option.gender === 'f') parts.push(t('genderFemale'));
      else if (option.gender === 'm') parts.push(t('genderMale'));
      return parts.join(' · ');
    };

    /**
     * The usage manual for the selected TTS model, collapsed by default:
     * one block per model following the proxy README's chapter 4, plus the
     * fields that apply to all three.
     * @param props - `t` and the current `model` id.
     * @returns the details element.
     */
    function ModelGuide({ t, model }) {
      const key = model === 'mimo-v2.5-tts-voiceclone'
        ? 'guideClone'
        : model === 'mimo-v2.5-tts-voicedesign' ? 'guideDesign' : 'guideTts';
      return h('details', { className: 'mpp-guide mpp-wide' },
        h('summary', { className: 'mpp-guideSummary' }, t('labelGuide')),
        h('div', { className: 'mpp-guideBody' },
          h('p', { className: 'mpp-note' }, t(key)),
          h('p', { className: 'mpp-note' }, t('guideCommon'))));
    }

    /**
     * The voiceclone reference sample: status, upload and delete. It owns
     * its own load and notice so the configuration card and the voice input
     * card can mount the same controls without sharing state.
     * @param props - `t` from the settings renderer.
     * @returns the block element.
     */
    function CloneSampleBlock({ t }) {
      const [sample, setSample] = useState(null);
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      // The playback source is fetched on demand: the stored WAV stays off
      // the page until the user actually asks to hear it.
      const [playBusy, setPlayBusy] = useState(false);
      const [playUrl, setPlayUrl] = useState(null);
      const fileInput = React.useRef(null);

      const load = useCallback(async () => {
        try {
          const response = await fetch(`${ROUTE}/voice-sample`, { cache: 'no-store' });
          if (response.ok) setSample(await response.json());
        } catch {
          // The block simply keeps its previous view; the upload buttons stay usable.
        }
      }, []);
      useEffect(() => { void load(); }, [load]);

      /** Store the reference WAV on the Host side. */
      const upload = useCallback(async (chosen) => {
        if (chosen === null || chosen === undefined) return;
        setBusy(true);
        setNotice(null);
        try {
          if (chosen.size > 10 * 1024 * 1024) {
            setNotice({ ok: false, text: t('sampleTooLarge') });
            return;
          }
          const { bytes, converted } = await prepareAudio(chosen);
          // An MP3 that fits the picker cap can still grow past it once it is
          // decoded to PCM, so the converted size is the one that matters.
          if (bytes.length > 10 * 1024 * 1024) {
            setNotice({ ok: false, text: t('sampleTooLarge') });
            return;
          }
          const response = await fetch(`${ROUTE}/voice-sample`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ audioBase64: toBase64(bytes), name: chosen.name }),
          });
          const body = await response.json().catch(() => null);
          if (body === null) throw new Error(`HTTP ${response.status}`);
          if (body.ok !== true) {
            setNotice({ ok: false, text: fill(t('sampleBadFile'), { error: typeof body.message === 'string' ? describeCode(t, body.message) : `HTTP ${response.status}` }) });
            return;
          }
          setSample({ present: true, bytes: body.bytes, name: body.name });
          // A fresh upload invalidates whatever the player still holds.
          setPlayUrl(null);
          const saved = fill(t('sampleSaved'), { seconds: Math.round((body.seconds ?? 0) * 10) / 10 });
          const didConvert = converted || body.converted === true;
          const source = body.source ?? null;
          const convertedText = didConvert && source !== null
            ? ` ${fill(t('sampleConverted'), { rate: source.sampleRate, channels: source.channels })}`
            : '';
          setNotice({ ok: true, text: `${saved}${convertedText}` });
        } catch (error) {
          setNotice({ ok: false, text: fill(t('sampleBadFile'), { error: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setBusy(false);
          if (fileInput.current !== null) fileInput.current.value = '';
        }
      }, [t]);

      /** Drop the stored reference sample. */
      const remove = useCallback(async () => {
        setBusy(true);
        setNotice(null);
        try {
          const response = await fetch(`${ROUTE}/voice-sample`, { method: 'DELETE' });
          const body = await response.json().catch(() => null);
          if (body === null || body.ok !== true) {
            setNotice({ ok: false, text: fill(t('sampleBadFile'), { error: typeof body?.message === 'string' ? describeCode(t, body.message) : `HTTP ${response.status}` }) });
            return;
          }
          setSample({ present: false, bytes: 0, name: '' });
          setPlayUrl(null);
          setNotice({ ok: true, text: t('sampleDeleted') });
        } catch (error) {
          setNotice({ ok: false, text: fill(t('sampleBadFile'), { error: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setBusy(false);
        }
      }, [t]);

      /** Fetch the stored WAV and keep it as the local player's source. */
      const play = useCallback(async () => {
        setPlayBusy(true);
        setNotice(null);
        try {
          const response = await fetch(`${ROUTE}/voice-sample-audio`, { cache: 'no-store' });
          const body = await response.json().catch(() => null);
          if (body === null || body.ok !== true || typeof body.dataUrl !== 'string') {
            const error = typeof body?.message === 'string' ? describeCode(t, body.message) : `HTTP ${response.status}`;
            setNotice({ ok: false, text: fill(t('samplePlayFailed'), { error }) });
            return;
          }
          setPlayUrl(body.dataUrl);
        } catch (error) {
          setNotice({ ok: false, text: fill(t('samplePlayFailed'), { error: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setPlayBusy(false);
        }
      }, [t]);

      return h('div', { className: 'mpp-field mpp-wide' },
        h('span', { className: 'mpp-blockLabel' }, t('voiceCloneTitle')),
        h('div', { className: 'mpp-facts' },
          h('span', { className: sample?.present === true ? 'mpp-empty' : 'mpp-note mppWarn' },
            sample?.present === true
              ? fill(t('sampleStored'), { name: sample.name || 'sample.wav', bytes: sample.bytes })
              : t('sampleMissing')),
          h('div', { className: 'mpp-actions' },
            h('input', {
              ref: fileInput,
              type: 'file',
              accept: '.wav,.mp3,.m4a,.mp4,.aac,.ogg,.oga,.flac,.webm,audio/*',
              style: { display: 'none' },
              onChange: (event) => { void upload(event.target.files?.[0] ?? null); },
            }),
            h('button', {
              type: 'button',
              className: 'mpp-btn mppSecondary',
              disabled: busy,
              onClick: () => fileInput.current?.click(),
            }, busy ? t('busySample') : t('uploadSample')),
            h('button', {
              type: 'button',
              className: 'mpp-btn mppSecondary',
              disabled: busy || sample?.present !== true,
              onClick: () => { void remove(); },
            }, t('deleteSample')),
            h('button', {
              type: 'button',
              className: 'mpp-btn mppSecondary',
              disabled: busy || playBusy || sample?.present !== true,
              onClick: () => { void play(); },
            }, playBusy ? t('busySamplePlay') : t('playSample')))),
        playUrl === null ? null : h('audio', {
          className: 'mpp-audio',
          controls: true,
          preload: 'auto',
          src: playUrl,
        }),
        notice === null ? null : h('p', {
          className: `mpp-note ${notice.ok ? 'mppOk' : 'mppErr'}`,
          role: notice.ok ? 'status' : 'alert',
        }, notice.text));
    }

    /**
     * The configuration card: the proxy's `.env` settings plus the TTS
     * inputs that follow the model manuals — preset voice, style
     * instructions, voice description, reference sample — each with its own
     * usage guide, loaded from and saved back to the Host.
     * @param props - `t` from the settings renderer and `onSaved` to refresh
     *   the state card after a save that may have restarted the proxy, plus
     *   `onDraftChange` which hands the visible TTS values to the page so the
     *   Test TTS button can test unsaved edits, and `refreshKey` which the
     *   voice library bumps to refresh its custom-voice list, plus
     *   `onChanged` which reports a voice saved from the TTS inputs.
     * @returns the card element, or null while the form has not loaded.
     */
    function ConfigCard({ t, onSaved, onDraftChange, refreshKey, onChanged }) {
      const [draft, setDraft] = useState(null);
      const [voices, setVoices] = useState([]);
      const [customVoices, setCustomVoices] = useState([]);
      const [loadError, setLoadError] = useState(null);
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      const [revealKey, setRevealKey] = useState(false);
      // "Save as named voice": an inline name row under the TTS inputs that
      // stores the current voiceclone sample or voicedesign description as
      // a library entry the proxy can then be called with by name.
      const [saveVoiceOpen, setSaveVoiceOpen] = useState(false);
      const [saveVoiceName, setSaveVoiceName] = useState('');
      const [saveVoiceBusy, setSaveVoiceBusy] = useState(false);
      const [saveVoiceNotice, setSaveVoiceNotice] = useState(null);

      const load = useCallback(async () => {
        try {
          const response = await fetch(`${ROUTE}/config`, { cache: 'no-store' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const body = await response.json();
          setDraft({ env: { ...body.env }, panel: { ...body.panel } });
          setVoices(Array.isArray(body.voices) ? body.voices : []);
          setCustomVoices(Array.isArray(body.customVoices) ? body.customVoices : []);
          setLoadError(null);
        } catch (error) {
          setLoadError(error instanceof Error ? error.message : String(error));
        }
      }, []);

      useEffect(() => { void load(); }, [load]);

      // A library change only needs the custom-voice list refreshed; a full
      // reload would wipe the user's unsaved TTS draft.
      useEffect(() => {
        if (refreshKey === undefined || refreshKey === 0) return;
        void (async () => {
          try {
            const response = await fetch(`${ROUTE}/config`, { cache: 'no-store' });
            if (!response.ok) return;
            const body = await response.json();
            setCustomVoices(Array.isArray(body.customVoices) ? body.customVoices : []);
          } catch {
            // Keep the previous copy; the next full load repairs it.
          }
        })();
      }, [refreshKey]);

      // Mirror the visible TTS fields upward: the page must test exactly what
      // is on screen, saved or not, and a re-load simply refreshes the copy.
      useEffect(() => {
        if (onDraftChange !== undefined) onDraftChange(draft === null ? null : draft.panel);
      }, [draft, onDraftChange]);

      const setEnv = useCallback((key, value) => {
        setDraft((current) => (current === null ? current : { ...current, env: { ...current.env, [key]: value } }));
      }, []);
      const setPanel = useCallback((key, value) => {
        setDraft((current) => (current === null ? current : { ...current, panel: { ...current.panel, [key]: value } }));
      }, []);

      /** POST the whole draft; the Host whitelists and validates every key. */
      const save = useCallback(async () => {
        if (draft === null) return;
        setBusy(true);
        setNotice(null);
        try {
          const response = await fetch(`${ROUTE}/config`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(draft),
          });
          const body = await response.json().catch(() => null);
          if (body === null) throw new Error(`HTTP ${response.status}`);
          if (body.ok !== true) {
            setNotice({ ok: false, text: fill(t('configRejected'), { code: describeCode(t, body.message, body) }) });
            return;
          }
          const restart = body.restart ?? null;
          let text;
          let ok = true;
          if (body.needsRestart !== true) {
            text = t('savedNow');
          } else if (restart !== null && restart.attempted === true) {
            if (restart.started === true) {
              text = t('savedRestarted');
            } else {
              ok = false;
              text = fill(t('restartFailed'), { code: describeCode(t, restart.message) });
            }
          } else {
            text = t('savedNeedsRestart');
          }
          setNotice({ ok, text });
          void load();
          if (onSaved !== undefined) onSaved();
        } catch (error) {
          setNotice({ ok: false, text: fill(t('saveFailed'), { error: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setBusy(false);
        }
      }, [draft, t, load, onSaved]);

      /**
       * Store the current model-specific setup as a named library voice: the
       * stored cloning sample (plus the optional style instructions) for
       * `-voiceclone`, or the description text for `-voicedesign`. The name
       * rules match every other voice name, and a missing sample or
       * description is refused locally before any request is sent.
       */
      const saveAsVoice = useCallback(async () => {
        const trimmed = saveVoiceName.trim();
        if (trimmed.length < 1 || trimmed.length > 40) {
          setSaveVoiceNotice({ ok: false, text: t('libraryInvalidName') });
          return;
        }
        if (PRESET_VOICES.some((item) => item.id.toLowerCase() === trimmed.toLowerCase())) {
          setSaveVoiceNotice({ ok: false, text: t('codeVoice-name-reserved') });
          return;
        }
        setSaveVoiceBusy(true);
        setSaveVoiceNotice(null);
        try {
          const model = TTS_MODEL_IDS.includes(draft?.panel?.ttsModel) ? draft.panel.ttsModel : 'mimo-v2.5-tts';
          let payload;
          if (model === 'mimo-v2.5-tts-voiceclone') {
            const sample = await fetch(`${ROUTE}/voice-sample-audio`, { cache: 'no-store' });
            const sampleBody = await sample.json().catch(() => null);
            if (sampleBody === null || sampleBody.ok !== true || typeof sampleBody.dataUrl !== 'string') {
              setSaveVoiceNotice({ ok: false, text: t('saveVoiceNoSample') });
              return;
            }
            const comma = sampleBody.dataUrl.indexOf(',');
            payload = {
              kind: 'clone',
              name: trimmed,
              audioBase64: comma === -1 ? '' : sampleBody.dataUrl.slice(comma + 1),
              description: String(draft?.panel?.instructions ?? '').trim(),
            };
          } else if (model === 'mimo-v2.5-tts-voicedesign') {
            const description = String(draft?.panel?.voiceDesignPrompt ?? '').trim();
            if (description === '') {
              setSaveVoiceNotice({ ok: false, text: t('saveVoiceNoDescription') });
              return;
            }
            payload = { kind: 'design', name: trimmed, description };
          } else {
            // Preset-voice synthesis has nothing model-specific to store.
            return;
          }
          const response = await fetch(`${ROUTE}/voices`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const body = await response.json().catch(() => null);
          if (body === null) throw new Error(`HTTP ${response.status}`);
          if (body.ok !== true) {
            setSaveVoiceNotice({ ok: false, text: fill(t('saveVoiceFailed'), { code: describeCode(t, body.message) }) });
            return;
          }
          setSaveVoiceNotice({ ok: true, text: fill(t('saveVoiceSaved'), { name: trimmed }) });
          setSaveVoiceName('');
          setSaveVoiceOpen(false);
          // The picker and the library card both need the new entry.
          if (onChanged !== undefined) onChanged();
        } catch (error) {
          setSaveVoiceNotice({ ok: false, text: fill(t('saveVoiceFailed'), { code: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setSaveVoiceBusy(false);
        }
      }, [saveVoiceName, draft, t, onChanged]);

      if (draft === null && loadError === null) return null;

      const env = draft?.env ?? {};
      const panel = draft?.panel ?? {};
      const isClone = panel.ttsModel === 'mimo-v2.5-tts-voiceclone';
      const isDesign = panel.ttsModel === 'mimo-v2.5-tts-voicedesign';
      const voiceOptions = mergeVoiceOptions(voices, customVoices);
      const currentVoice = typeof panel.voice === 'string' && panel.voice !== '' ? panel.voice : 'mimo_default';
      const currentMeta = voiceMetaText(t, voiceOptions.find((item) => item.id === currentVoice) ?? { lang: '', gender: '' });
      const customSelected = customVoices.find((item) => item.name === currentVoice) ?? null;

      return h('div', { className: 'mpp-card' },
        h('div', { className: 'mpp-head' },
          h('span', { className: 'mpp-name' }, t('configTitle'))),
        h('p', { className: 'mpp-note mppWarn' }, t('configIntro')),
        loadError === null ? null : h('p', { className: 'mpp-note mppErr', role: 'alert' }, fill(t('configLoadFailed'), { error: loadError })),
        draft === null ? null : h('div', { className: 'mpp-grid' },
          h(Field, { label: t('apiKey'), wide: true },
            h('div', { className: 'mpp-keyRow' },
              h('input', {
                className: 'mpp-input',
                type: revealKey ? 'text' : 'password',
                value: env.MIMO_API_KEY ?? '',
                spellCheck: false,
                autoComplete: 'off',
                placeholder: t('keyMissing'),
                onChange: (event) => setEnv('MIMO_API_KEY', event.target.value),
              }),
              h('button', {
                type: 'button',
                className: 'mpp-btn mppSecondary mpp-reveal',
                'aria-pressed': revealKey,
                onClick: () => setRevealKey((shown) => !shown),
              }, revealKey ? t('hideKey') : t('showKey')))),
          h(Field, { label: t('labelBaseUrl') },
            h('input', {
              className: 'mpp-input',
              type: 'url',
              value: env.MIMO_BASE_URL ?? '',
              spellCheck: false,
              onChange: (event) => setEnv('MIMO_BASE_URL', event.target.value),
            })),
          h(Field, { label: t('labelPort') },
            h('input', {
              className: 'mpp-input',
              type: 'number',
              min: 1,
              max: 65535,
              value: env.PORT ?? '',
              onChange: (event) => setEnv('PORT', event.target.value),
            })),
          h(Field, { label: t('labelTimeout') },
            h('input', {
              className: 'mpp-input',
              type: 'number',
              min: 1,
              max: 86400000,
              value: env.MIMO_TIMEOUT_MS ?? '',
              onChange: (event) => setEnv('MIMO_TIMEOUT_MS', event.target.value),
            })),
          h(Field, { label: t('labelVerbose') },
            h('select', {
              className: 'mpp-select',
              value: env.LOG_VERBOSE ?? '0',
              onChange: (event) => setEnv('LOG_VERBOSE', event.target.value),
            },
            h('option', { value: '0' }, t('verboseOff')),
            h('option', { value: '1' }, t('verboseOn')))),
        ),
        h('p', { className: 'mpp-groupTitle' }, t('groupTts')),
        draft === null ? null : h('div', { className: 'mpp-grid' },
          h(Field, { label: t('labelModel') },
            h('select', {
              className: 'mpp-select',
              value: TTS_MODEL_IDS.includes(panel.ttsModel) ? panel.ttsModel : TTS_MODEL_IDS[0],
              onChange: (event) => setPanel('ttsModel', event.target.value),
            },
            TTS_MODEL_IDS.map((id) => h('option', { key: id, value: id }, id)))),
          h(Field, { label: t('labelFormat') },
            h('select', {
              className: 'mpp-select',
              value: panel.format ?? 'mp3',
              onChange: (event) => setPanel('format', event.target.value),
            },
            h('option', { value: 'mp3' }, 'mp3'),
            h('option', { value: 'wav' }, 'wav'))),
          isDesign
            ? h('div', { className: 'mpp-field mpp-wide' },
                h('span', { className: 'mpp-blockLabel' }, t('voiceDesignLabel')),
                h('textarea', {
                  className: 'mpp-textarea',
                  rows: 3,
                  value: panel.voiceDesignPrompt ?? '',
                  placeholder: t('voiceDesignHint'),
                  onChange: (event) => setPanel('voiceDesignPrompt', event.target.value),
                }))
            : isClone
              ? h(CloneSampleBlock, { t })
              : h(Field, { label: t('labelVoice') },
                  h('select', {
                    className: 'mpp-select',
                    value: voiceOptions.some((item) => item.id === currentVoice) ? currentVoice : '',
                    onChange: (event) => setPanel('voice', event.target.value),
                  },
                  voiceOptions.some((item) => item.id === currentVoice) ? null : h('option', { value: '' }, currentVoice),
                  voiceOptions.map((item) => h('option', { key: item.id, value: item.id },
                    item.custom !== undefined
                      ? `${item.id} · ${item.custom === 'mapped' ? t('kindMapped') : item.custom === 'design' ? t('kindDesign') : t('kindClone')}`
                      : item.lang === '' && item.gender === '' ? item.id : `${item.id} · ${voiceMetaText(t, item)}`))),
                  currentMeta === '' ? null : h('span', { className: 'mpp-voiceMeta' }, currentMeta),
                  customSelected === null
                    ? null
                    : h('span', { className: 'mpp-voiceMeta mppWarn' },
                        customSelected.kind === 'mapped'
                          ? fill(t('libraryMappedHint'), { model: customSelected.model || '—' })
                          : fill(t('libraryCustomHint'), { kind: customSelected.kind === 'design' ? t('kindDesign') : t('kindClone') }))),
          isDesign ? h('div', { className: 'mpp-field mpp-wide' },
            h('span', { className: 'mpp-blockLabel' }, t('labelOptimize')),
            h('label', { className: 'mpp-check' },
              h('input', {
                type: 'checkbox',
                checked: panel.optimizeTextPreview === true,
                onChange: (event) => setPanel('optimizeTextPreview', event.target.checked),
              }),
              h('span', null, t('optimizeHint')))) : null,
          h(Field, { label: t('labelInstructions'), wide: true },
            h('textarea', {
              className: 'mpp-textarea',
              rows: 2,
              value: panel.instructions ?? '',
              placeholder: t('instructionsPlaceholder'),
              onChange: (event) => setPanel('instructions', event.target.value),
            })),
          h(Field, { label: t('labelTestText'), wide: true },
            h('textarea', {
              className: 'mpp-textarea',
              rows: 2,
              value: panel.testText ?? '',
              onChange: (event) => setPanel('testText', event.target.value),
            })),
          h(Field, { label: t('labelSpeed') },
            h('input', {
              className: 'mpp-input',
              type: 'number',
              min: 0.25,
              max: 4,
              step: 0.05,
              value: panel.speed ?? 1,
              onChange: (event) => setPanel('speed', event.target.value),
            })),
          h(ModelGuide, { t, model: TTS_MODEL_IDS.includes(panel.ttsModel) ? panel.ttsModel : TTS_MODEL_IDS[0] }),
          // Store the model-specific setup (sample or description) as a
          // named voice without leaving this card — the user's request that
          // started the whole voice library.
          isClone || isDesign
            ? h('div', { className: 'mpp-field mpp-wide' },
                h('span', { className: 'mpp-blockLabel' }, t('saveVoiceLabel')),
                saveVoiceOpen
                  ? h('div', { className: 'mpp-keyRow' },
                      h('input', {
                        className: 'mpp-input',
                        type: 'text',
                        value: saveVoiceName,
                        maxLength: 40,
                        spellCheck: false,
                        placeholder: t('libraryNameHint'),
                        disabled: saveVoiceBusy,
                        onChange: (event) => setSaveVoiceName(event.target.value),
                      }),
                      h('button', {
                        type: 'button',
                        className: 'mpp-btn mppPrimary',
                        disabled: saveVoiceBusy,
                        onClick: () => { void saveAsVoice(); },
                      }, saveVoiceBusy ? t('busySave') : t('save')),
                      h('button', {
                        type: 'button',
                        className: 'mpp-btn mppSecondary',
                        disabled: saveVoiceBusy,
                        onClick: () => { setSaveVoiceOpen(false); setSaveVoiceName(''); setSaveVoiceNotice(null); },
                      }, t('libraryCancel')))
                  : h('div', { className: 'mpp-actions' },
                      h('button', {
                        type: 'button',
                        className: 'mpp-btn mppSecondary',
                        onClick: () => { setSaveVoiceOpen(true); setSaveVoiceNotice(null); },
                      }, t('saveVoiceLabel'))),
                saveVoiceNotice === null
                  ? null
                  : h('p', {
                      className: `mpp-note ${saveVoiceNotice.ok ? 'mppOk' : 'mppErr'}`,
                      role: saveVoiceNotice.ok ? 'status' : 'alert',
                    }, saveVoiceNotice.text))
            : null,
          !isClone && !isDesign && voices.length === 0 ? h('p', { className: 'mpp-note mppWarn mpp-wide' }, t('voicesOffline')) : null,
        ),
        h('div', { className: 'mpp-saveRow' },
          h('button', {
            type: 'button',
            className: 'mpp-btn mppPrimary',
            disabled: busy || draft === null,
            onClick: () => { void save(); },
          }, busy ? t('busySave') : t('save')),
          h('span', { className: 'mpp-note mppWarn' }, t('restartHint'))),
        notice === null ? null : h('p', {
          className: `mpp-note ${notice.ok ? 'mppOk' : 'mppErr'}`,
          role: notice.ok ? 'status' : 'alert',
        }, notice.text));
    }

    /**
     * The custom voice library card: bind an arbitrary OpenAI-compatible
     * TTS service to a call name — model, endpoint, key, upstream voice,
     * extra parameters and a note — then rename, edit, audition, delete
     * and copy the ready-made call example. Every mutation reports through
     * the shared notice pattern and refreshes both the list and the page's
     * config card so the voice picker picks new entries up immediately.
     * @param props - `t` from the settings renderer, plus `onChanged` which
     *   tells the page the library changed.
     * @returns the card element.
     */
    function VoiceLibraryCard({ t, onChanged, refreshKey }) {
      const [voices, setVoices] = useState([]);
      const [loadError, setLoadError] = useState(null);
      const [busy, setBusy] = useState(null);
      const [notice, setNotice] = useState(null);
      // The shared create/edit form: the call name plus the mapping fields,
      // with a kind switch that also covers the clone/design create paths.
      const [createKind, setCreateKind] = useState('mapped');
      const [name, setName] = useState('');
      const [model, setModel] = useState('');
      const [baseUrl, setBaseUrl] = useState('');
      const [apiKey, setApiKey] = useState('');
      const [upstreamVoice, setUpstreamVoice] = useState('');
      const [extraParams, setExtraParams] = useState('');
      const [note, setNote] = useState('');
      const [file, setFile] = useState(null);
      const [description, setDescription] = useState('');
      // Non-null while the form edits that row instead of creating a new one.
      const [formEditId, setFormEditId] = useState(null);
      // Per-row state: inline rename, the held audition source.
      const [editId, setEditId] = useState(null);
      const [editName, setEditName] = useState('');
      const [playId, setPlayId] = useState(null);
      const [playUrl, setPlayUrl] = useState(null);
      const fileInput = React.useRef(null);

      const load = useCallback(async () => {
        try {
          const response = await fetch(`${ROUTE}/voices`, { cache: 'no-store' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const body = await response.json();
          setVoices(Array.isArray(body.voices) ? body.voices : []);
          setLoadError(null);
        } catch (error) {
          setLoadError(error instanceof Error ? error.message : String(error));
        }
      }, []);
      useEffect(() => { void load(); }, [load]);

      // A change reported from elsewhere (the TTS card's save-as entry)
      // bumps the page epoch; follow it so this list stays current.
      useEffect(() => {
        if (refreshKey === undefined || refreshKey === 0) return;
        void load();
      }, [refreshKey, load]);

      /** Clear every form field and leave edit mode. */
      const resetForm = useCallback(() => {
        setName('');
        setModel('');
        setBaseUrl('');
        setApiKey('');
        setUpstreamVoice('');
        setExtraParams('');
        setNote('');
        setFile(null);
        setDescription('');
        setFormEditId(null);
      }, []);

      /**
       * Local guards shared by create and edit: the name rules first, then
       * the mapping checks (required model, http(s)-only endpoint,
       * JSON-object extra parameters) for mapping rows and edits, or the
       * v1.4.0 requirements of the clone/design create paths.
       * @param editing - the row being edited, or null while creating.
       * @param creatingKind - the kind selector while creating.
       * @returns the error text, or null when the form may be sent.
       */
      const validateForm = useCallback((editing, creatingKind) => {
        const trimmed = name.trim();
        if (trimmed.length < 1 || trimmed.length > 40) return t('libraryInvalidName');
        if (PRESET_VOICES.some((item) => item.id.toLowerCase() === trimmed.toLowerCase())) return t('codeVoice-name-reserved');
        const mapping = editing !== null || creatingKind === 'mapped';
        if (mapping) {
          if (model.trim() === '') return t('libraryInvalidModel');
          const url = baseUrl.trim();
          if (url !== '' && !/^https?:\/\/\S+$/i.test(url)) return t('libraryInvalidUrl');
          const raw = extraParams.trim();
          if (raw !== '') {
            let parsed;
            try {
              parsed = JSON.parse(raw);
            } catch {
              return t('libraryInvalidJson');
            }
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return t('libraryInvalidJson');
          }
          return null;
        }
        if (creatingKind === 'clone') {
          if (file === null) return t('libraryMissingFile');
          return null;
        }
        if (description.trim() === '') return t('codeVoice-description-missing');
        return null;
      }, [name, model, baseUrl, extraParams, file, description, t]);

      /** The mapping fields as one POST/PUT body. */
      const mappingPayload = useCallback(() => {
        const raw = extraParams.trim();
        return {
          name: name.trim(),
          model: model.trim(),
          baseUrl: baseUrl.trim(),
          apiKey,
          voice: upstreamVoice.trim(),
          extraParams: raw === '' ? null : JSON.parse(raw),
          note: note.trim(),
        };
      }, [name, model, baseUrl, apiKey, upstreamVoice, extraParams, note]);

      /**
       * Local guards first, then POST the new voice: the clone and design
       * paths keep their v1.4.0 payloads, the mapping path sends the
       * binding fields.
       */
      const create = useCallback(async () => {
        const invalid = validateForm(null, createKind);
        if (invalid !== null) {
          setNotice({ ok: false, text: invalid });
          return;
        }
        setBusy('create');
        setNotice(null);
        try {
          let payload;
          if (createKind === 'clone') {
            if (file.size > 10 * 1024 * 1024) {
              setNotice({ ok: false, text: t('libraryTooLarge') });
              return;
            }
            const { bytes } = await prepareAudio(file);
            // A compressed pick can grow past the cap once decoded to PCM.
            if (bytes.length > 10 * 1024 * 1024) {
              setNotice({ ok: false, text: t('libraryTooLarge') });
              return;
            }
            payload = {
              kind: 'clone',
              name: name.trim(),
              audioBase64: toBase64(bytes),
              sampleName: file.name,
              description: description.trim(),
            };
          } else if (createKind === 'design') {
            payload = { kind: 'design', name: name.trim(), description: description.trim() };
          } else {
            payload = { kind: 'mapped', ...mappingPayload() };
          }
          const response = await fetch(`${ROUTE}/voices`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const body = await response.json().catch(() => null);
          if (body === null) throw new Error(`HTTP ${response.status}`);
          if (body.ok !== true) {
            setNotice({ ok: false, text: fill(t('libraryCreateFailed'), { code: describeCode(t, body.message) }) });
            return;
          }
          setNotice({ ok: true, text: t('libraryCreated') });
          resetForm();
          await load();
          if (onChanged !== undefined) onChanged();
        } catch (error) {
          setNotice({ ok: false, text: fill(t('libraryCreateFailed'), { code: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setBusy(null);
          if (fileInput.current !== null) fileInput.current.value = '';
        }
      }, [createKind, validateForm, name, file, description, mappingPayload, resetForm, t, load, onChanged]);

      /** PUT the edited mapping back; a name-only legacy row keeps its kind. */
      const update = useCallback(async (voice) => {
        const invalid = validateForm(voice);
        if (invalid !== null) {
          setNotice({ ok: false, text: invalid });
          return;
        }
        setBusy('update');
        setNotice(null);
        try {
          const response = await fetch(`${ROUTE}/voices`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: voice.id, ...mappingPayload() }),
          });
          const body = await response.json().catch(() => null);
          if (body === null) throw new Error(`HTTP ${response.status}`);
          if (body.ok !== true) {
            setNotice({ ok: false, text: fill(t('libraryEditFailed'), { code: describeCode(t, body.message) }) });
            return;
          }
          setNotice({ ok: true, text: t('libraryEdited') });
          resetForm();
          await load();
          if (onChanged !== undefined) onChanged();
        } catch (error) {
          setNotice({ ok: false, text: fill(t('libraryEditFailed'), { code: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setBusy(null);
        }
      }, [validateForm, mappingPayload, resetForm, t, load, onChanged]);

      /** Load one row's binding into the form for editing. */
      const startEdit = useCallback((voice) => {
        setName(voice.name);
        setModel(String(voice.model ?? ''));
        setBaseUrl(String(voice.baseUrl ?? ''));
        setApiKey(String(voice.apiKey ?? ''));
        setUpstreamVoice(String(voice.voice ?? ''));
        setExtraParams(voice.extraParams === null || voice.extraParams === undefined
          ? ''
          : JSON.stringify(voice.extraParams, null, 2));
        setNote(String(voice.note ?? ''));
        setFormEditId(voice.id);
        setEditId(null);
        setEditName('');
        setNotice(null);
      }, []);

      /** PUT the inline-renamed row, then refresh everything. */
      const rename = useCallback(async (voice) => {
        const trimmed = editName.trim();
        if (trimmed.length < 1 || trimmed.length > 40) {
          setNotice({ ok: false, text: t('libraryInvalidName') });
          return;
        }
        setBusy(`rename:${voice.id}`);
        setNotice(null);
        try {
          const response = await fetch(`${ROUTE}/voices`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: voice.id, name: trimmed }),
          });
          const body = await response.json().catch(() => null);
          if (body === null) throw new Error(`HTTP ${response.status}`);
          if (body.ok !== true) {
            setNotice({ ok: false, text: fill(t('libraryRenameFailed'), { code: describeCode(t, body.message) }) });
            return;
          }
          setNotice({ ok: true, text: t('libraryRenamed') });
          setEditId(null);
          setEditName('');
          await load();
          if (onChanged !== undefined) onChanged();
        } catch (error) {
          setNotice({ ok: false, text: fill(t('libraryRenameFailed'), { code: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setBusy(null);
        }
      }, [editName, t, load, onChanged]);

      /** DELETE one row; a held audition of that voice goes away with it. */
      const remove = useCallback(async (voice) => {
        setBusy(`delete:${voice.id}`);
        setNotice(null);
        try {
          const response = await fetch(`${ROUTE}/voices`, {
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: voice.id }),
          });
          const body = await response.json().catch(() => null);
          if (body === null) throw new Error(`HTTP ${response.status}`);
          if (body.ok !== true) {
            setNotice({ ok: false, text: fill(t('libraryDeleteFailed'), { code: describeCode(t, body.message) }) });
            return;
          }
          if (playId === voice.id) {
            setPlayId(null);
            setPlayUrl(null);
          }
          if (editId === voice.id) {
            setEditId(null);
            setEditName('');
          }
          if (formEditId === voice.id) resetForm();
          setNotice({ ok: true, text: t('libraryDeleted') });
          await load();
          if (onChanged !== undefined) onChanged();
        } catch (error) {
          setNotice({ ok: false, text: fill(t('libraryDeleteFailed'), { code: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setBusy(null);
        }
      }, [playId, editId, formEditId, resetForm, t, load, onChanged]);

      /** Fetch the clone's stored WAV as a data URL for the row's player. */
      const play = useCallback(async (voice) => {
        setBusy(`play:${voice.id}`);
        setNotice(null);
        try {
          const response = await fetch(`${ROUTE}/voices/audio?id=${encodeURIComponent(voice.id)}`, { cache: 'no-store' });
          const body = await response.json().catch(() => null);
          if (body === null || body.ok !== true || typeof body.dataUrl !== 'string') {
            const error = typeof body?.message === 'string' ? describeCode(t, body.message) : `HTTP ${response.status}`;
            setNotice({ ok: false, text: fill(t('libraryPlayFailed'), { error }) });
            return;
          }
          setPlayId(voice.id);
          setPlayUrl(body.dataUrl);
        } catch (error) {
          setNotice({ ok: false, text: fill(t('libraryPlayFailed'), { error: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setBusy(null);
        }
      }, [t]);

      /** Copy the row's URL plus its JSON body as one paste-ready snippet. */
      const copy = useCallback(async (voice) => {
        const text = `${voice.call?.url ?? ''}\n${JSON.stringify(voice.call?.body ?? {}, null, 2)}`;
        try {
          await navigator.clipboard.writeText(text);
          setNotice({ ok: true, text: t('libraryCopied') });
        } catch (error) {
          setNotice({ ok: false, text: fill(t('libraryCopyFailed'), { error: error instanceof Error ? error.message : String(error) }) });
        }
      }, [t]);

      const kindLabel = (value) => (value === 'design' ? t('kindDesign') : value === 'mapped' ? t('kindMapped') : t('kindClone'));

      // Which create-path fields the form shows: mapping rows carry the
      // binding, clone adds the sample pick, design the description;
      // edits are always mapping rows (clone/design rows rename inline).
      const showMapping = formEditId !== null || createKind === 'mapped';
      const showFile = formEditId === null && createKind === 'clone';
      const showDesc = formEditId === null && createKind !== 'mapped';

      /** One row's summary: mapping fields first, legacy sample/description after. */
      const metaText = (voice) => {
        if (voice.kind === 'mapped' || String(voice.model ?? '') !== '') {
          const parts = [String(voice.model ?? '') || '—', String(voice.baseUrl ?? '') || t('libraryDefaultUpstream')];
          if (String(voice.voice ?? '') !== '') parts.push(String(voice.voice));
          if (String(voice.note ?? '') !== '') parts.push(String(voice.note));
          return parts.join(' · ');
        }
        if (voice.kind === 'clone') return fill(t('librarySampleMeta'), { bytes: voice.sampleBytes ?? 0 });
        return String(voice.description ?? '');
      };

      const formBusy = busy === 'create' || busy === 'update';

      return h('div', { className: 'mpp-card' },
        h('div', { className: 'mpp-head' },
          h('span', { className: 'mpp-name' }, t('libraryTitle'))),
        h('p', { className: 'mpp-note' }, t('libraryIntro')),
        loadError === null ? null : h('p', { className: 'mpp-note mppErr', role: 'alert' }, fill(t('configLoadFailed'), { error: loadError })),
        formEditId === null
          ? null
          : h('p', { className: 'mpp-note mppWarn' }, `${t('libraryEdit')} — ${name}`),
        h('div', { className: 'mpp-grid' },
          // The kind switch only exists while creating: edits are always
          // mapping rows, and clone/design rows are renamed inline.
          formEditId === null
            ? h(Field, { label: t('libraryKind') },
                h('select', {
                  className: 'mpp-select',
                  value: createKind,
                  disabled: formBusy,
                  onChange: (event) => setCreateKind(event.target.value),
                },
                h('option', { value: 'mapped' }, t('kindMapped')),
                h('option', { value: 'clone' }, t('kindClone')),
                h('option', { value: 'design' }, t('kindDesign'))))
            : null,
          h(Field, { label: t('libraryName') },
            h('input', {
              className: 'mpp-input',
              type: 'text',
              value: name,
              maxLength: 40,
              spellCheck: false,
              placeholder: t('libraryNameHint'),
              disabled: formBusy,
              onChange: (event) => setName(event.target.value),
            })),
          showMapping ? h(Field, { label: `${t('libraryModel')} *` },
            h('input', {
              className: 'mpp-input',
              type: 'text',
              value: model,
              spellCheck: false,
              placeholder: t('libraryModelHint'),
              disabled: formBusy,
              onChange: (event) => setModel(event.target.value),
            })) : null,
          showMapping ? h(Field, { label: t('libraryBaseUrl') },
            h('input', {
              className: 'mpp-input',
              type: 'url',
              value: baseUrl,
              spellCheck: false,
              placeholder: t('libraryBaseUrlHint'),
              disabled: formBusy,
              onChange: (event) => setBaseUrl(event.target.value),
            })) : null,
          showMapping ? h(Field, { label: t('libraryApiKey') },
            h('input', {
              className: 'mpp-input',
              type: 'password',
              value: apiKey,
              spellCheck: false,
              autoComplete: 'off',
              placeholder: t('libraryApiKeyHint'),
              disabled: formBusy,
              onChange: (event) => setApiKey(event.target.value),
            })) : null,
          showMapping ? h(Field, { label: t('libraryVoiceParam') },
            h('input', {
              className: 'mpp-input',
              type: 'text',
              value: upstreamVoice,
              spellCheck: false,
              placeholder: t('libraryVoiceParamHint'),
              disabled: formBusy,
              onChange: (event) => setUpstreamVoice(event.target.value),
            })) : null,
          showMapping ? h(Field, { label: t('libraryNote') },
            h('input', {
              className: 'mpp-input',
              type: 'text',
              value: note,
              placeholder: t('libraryNoteHint'),
              disabled: formBusy,
              onChange: (event) => setNote(event.target.value),
            })) : null,
          showMapping ? h(Field, { label: t('libraryExtraParams'), wide: true },
            h('textarea', {
              className: 'mpp-textarea',
              rows: 2,
              value: extraParams,
              spellCheck: false,
              placeholder: t('libraryExtraParamsHint'),
              disabled: formBusy,
              onChange: (event) => setExtraParams(event.target.value),
            })) : null,
          // The clone create path keeps the v1.4.0 sample pick (outside a
          // <label>: a button inside would trigger the hidden input twice).
          showFile
            ? h('div', { className: 'mpp-field mpp-wide' },
                h('span', { className: 'mpp-blockLabel' }, t('voiceCloneTitle')),
                h('div', { className: 'mpp-actions' },
                  h('input', {
                    ref: fileInput,
                    type: 'file',
                    accept: '.wav,.mp3,.m4a,.mp4,.aac,.ogg,.oga,.flac,.webm,audio/*',
                    style: { display: 'none' },
                    disabled: formBusy,
                    onChange: (event) => setFile(event.target.files?.[0] ?? null),
                  }),
                  h('button', {
                    type: 'button',
                    className: 'mpp-btn mppSecondary',
                    disabled: formBusy,
                    onClick: () => fileInput.current?.click(),
                  }, t('chooseRecording')),
                  file === null ? null : h('span', { className: 'mpp-note' }, file.name)))
            : null,
          showDesc
            ? h(Field, { label: t('libraryDescription'), wide: true },
                h('textarea', {
                  className: 'mpp-textarea',
                  rows: 2,
                  value: description,
                  placeholder: t('libraryDescriptionHint'),
                  disabled: formBusy,
                  onChange: (event) => setDescription(event.target.value),
                }))
            : null,
          h('div', { className: 'mpp-actions mpp-wide' },
            h('button', {
              type: 'button',
              className: 'mpp-btn mppPrimary',
              disabled: formBusy,
              onClick: () => {
                if (formEditId === null) {
                  void create();
                  return;
                }
                const target = voices.find((item) => item.id === formEditId);
                if (target !== undefined) void update(target);
              },
            }, busy === 'create'
              ? t('busyLibraryCreate')
              : busy === 'update'
                ? t('busySave')
                : formEditId === null ? t('libraryCreate') : t('save')),
            formEditId === null
              ? null
              : h('button', {
                  type: 'button',
                  className: 'mpp-btn mppSecondary',
                  disabled: formBusy,
                  onClick: () => { resetForm(); setNotice(null); },
                }, t('libraryCancel')))),
        loadError === null && voices.length === 0 ? h('p', { className: 'mpp-empty' }, t('libraryEmpty')) : null,
        voices.map((voice) => h('div', { key: voice.id, className: 'mpp-row' },
          h('div', { className: 'mpp-rowHead' },
            editId === voice.id
              ? h('input', {
                  className: 'mpp-input',
                  style: { flex: '1 1 160px', minWidth: 0 },
                  value: editName,
                  maxLength: 40,
                  spellCheck: false,
                  disabled: busy !== null,
                  onChange: (event) => setEditName(event.target.value),
                })
              : h('span', { className: 'mpp-name' }, voice.name),
            h('span', { className: 'mpp-badge' }, kindLabel(voice.kind)),
            h('span', { className: 'mpp-rowMeta' }, metaText(voice)),
            h('div', { className: 'mpp-actions' },
              editId === voice.id
                ? h('button', {
                    type: 'button',
                    className: 'mpp-btn mppPrimary',
                    disabled: busy !== null,
                    onClick: () => { void rename(voice); },
                  }, t('save'))
                : h('button', {
                    type: 'button',
                    className: 'mpp-btn mppSecondary',
                    disabled: busy !== null,
                    onClick: () => { setEditId(voice.id); setEditName(voice.name); setNotice(null); },
                  }, t('libraryRename')),
              // Binding edits apply to mapping rows; clone/design rows
              // keep the v1.4.0 inline rename, delete and audition only.
              voice.kind === 'mapped' || String(voice.model ?? '') !== ''
                ? h('button', {
                    type: 'button',
                    className: 'mpp-btn mppSecondary',
                    disabled: busy !== null,
                    onClick: () => startEdit(voice),
                  }, t('libraryEdit'))
                : null,
              voice.kind === 'clone'
                ? h('button', {
                    type: 'button',
                    className: 'mpp-btn mppSecondary',
                    disabled: busy !== null,
                    onClick: () => { void play(voice); },
                  }, busy === `play:${voice.id}` ? t('busySamplePlay') : t('libraryPlay'))
                : null,
              h('button', {
                type: 'button',
                className: 'mpp-btn mppSecondary',
                disabled: busy !== null,
                onClick: () => { void remove(voice); },
              }, t('libraryDelete')))),
          playId === voice.id && playUrl !== null
            ? h('audio', { className: 'mpp-audio', controls: true, preload: 'auto', src: playUrl })
            : null,
          h('details', { className: 'mpp-guide' },
            h('summary', { className: 'mpp-guideSummary' }, t('libraryCallTitle')),
            h('div', { className: 'mpp-guideBody' },
              h('p', { className: 'mpp-note' }, t('libraryCallHint')),
              h('pre', { className: 'mpp-code' },
                `${voice.call?.url ?? ''}\n${JSON.stringify(voice.call?.body ?? {}, null, 2)}`),
              h('div', { className: 'mpp-actions' },
                h('button', {
                  type: 'button',
                  className: 'mpp-btn mppSecondary',
                  onClick: () => { void copy(voice); },
                }, t('libraryCopy'))))))),
        notice === null ? null : h('p', {
          className: `mpp-note ${notice.ok ? 'mppOk' : 'mppErr'}`,
          role: notice.ok ? 'status' : 'alert',
        }, notice.text));
    }

    /**
     * The voice input card: the recognition side of dictation — engine,
     * language hint, transcription style, and one end-to-end ASR test
     * against the running proxy.
     * @param props - `t` from the settings renderer.
     * @returns the card element, or null while the view has not loaded.
     */
    function VoiceInputCard({ t }) {
      const [view, setView] = useState(null);
      const [loadError, setLoadError] = useState(null);
      const [providerId, setProviderId] = useState('');
      const [language, setLanguage] = useState('auto');
      const [asrPrompt, setAsrPrompt] = useState('');
      const [busy, setBusy] = useState(null);
      const [notice, setNotice] = useState(null);
      const [transcript, setTranscript] = useState(null);
      const [file, setFile] = useState(null);
      const transcriptInput = React.useRef(null);

      const load = useCallback(async () => {
        try {
          const inputResponse = await fetch(`${ROUTE}/speech-input`, { cache: 'no-store' });
          if (!inputResponse.ok) throw new Error(`HTTP ${inputResponse.status}`);
          const body = await inputResponse.json();
          setView(body);
          const selection = body.roster?.selection;
          setProviderId(typeof selection?.providerId === 'string' ? selection.providerId : '');
          setLanguage(typeof selection?.language === 'string' ? selection.language : 'auto');
          setAsrPrompt(typeof body.asrPrompt === 'string' ? body.asrPrompt : '');
          setLoadError(null);
        } catch (error) {
          setLoadError(error instanceof Error ? error.message : String(error));
        }
      }, []);

      useEffect(() => { void load(); }, [load]);

      /**
       * Persist the voice input defaults: the DSH recognition engine and
       * language through the speech service, then the panel's own hint.
       */
      const save = useCallback(async () => {
        setBusy('save');
        setNotice(null);
        try {
          if (view?.roster != null && providerId !== '') {
            const speechResponse = await fetch(`${ROUTE}/speech-default`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ providerId, language }),
            });
            const speechBody = await speechResponse.json().catch(() => null);
            if (speechBody === null) throw new Error(`HTTP ${speechResponse.status}`);
            if (speechBody.ok !== true) {
              setNotice({ ok: false, text: fill(t('speechSaveFailed'), { error: typeof speechBody.message === 'string' ? speechBody.message : `HTTP ${speechResponse.status}` }) });
              return;
            }
          }
          const response = await fetch(`${ROUTE}/config`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ env: {}, panel: { asrPrompt } }),
          });
          const body = await response.json().catch(() => null);
          if (body === null) throw new Error(`HTTP ${response.status}`);
          if (body.ok !== true) {
            setNotice({ ok: false, text: fill(t('configRejected'), { code: describeCode(t, body.message, body) }) });
            return;
          }
          setNotice({ ok: true, text: t('speechSaved') });
          void load();
        } catch (error) {
          setNotice({ ok: false, text: fill(t('speechSaveFailed'), { error: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setBusy(null);
        }
      }, [providerId, language, asrPrompt, view, t, load]);

      /** Send the chosen recording through the proxy and show the result. */
      const runTranscript = useCallback(async () => {
        if (file === null) {
          setNotice({ ok: false, text: t('noFileChosen') });
          return;
        }
        setBusy('asr');
        setNotice(null);
        setTranscript(null);
        try {
          const { bytes } = await prepareAudio(file);
          if (bytes.length > 10 * 1024 * 1024) {
            setNotice({ ok: false, text: t('audioTooLarge') });
            return;
          }
          const response = await fetch(`${ROUTE}/asr-test`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ audioBase64: toBase64(bytes), language, prompt: asrPrompt }),
          });
          const body = await response.json().catch(() => null);
          if (body === null) throw new Error(`HTTP ${response.status}`);
          if (body.ok !== true) {
            setNotice({ ok: false, text: fill(t('transcriptFailed'), { error: typeof body.message === 'string' ? describeCode(t, body.message) : `HTTP ${response.status}` }) });
            return;
          }
          setTranscript(body);
        } catch (error) {
          setNotice({ ok: false, text: fill(t('transcriptFailed'), { error: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setBusy(null);
        }
      }, [file, language, asrPrompt, t]);

      if (view === null && loadError === null) return null;

      const proxyUp = view?.proxyUp === true;
      const providers = view?.roster?.providers ?? [];
      const selectedProvider = providers.find((item) => item.id === providerId);
      const langOptions = selectedProvider?.languages ?? ['auto', 'zh', 'en'];
      const rosterMissing = view !== null && view.roster == null;
      const providerUnregistered = providerId !== '' && providers.length > 0 && !providers.some((item) => item.id === providerId);

      /** One language hint label, falling back to the raw code. */
      const langLabel = (code) => (code === 'auto' ? t('langAuto') : code === 'zh' ? t('langZh') : code === 'en' ? t('langEn') : code);

      return h('div', { className: 'mpp-card' },
        h('div', { className: 'mpp-head' },
          h('span', { className: 'mpp-name' }, t('inputTitle'))),
        h('p', { className: 'mpp-note' }, t('inputIntro')),
        proxyUp ? null : h('p', { className: 'mpp-note mppWarn' }, t('inputProxyDown')),
        rosterMissing ? h('p', { className: 'mpp-note mppWarn' }, t('noSpeechService')) : null,
        providerUnregistered ? h('p', { className: 'mpp-note mppWarn' }, t('providerMissing')) : null,
        loadError === null ? null : h('p', { className: 'mpp-note mppErr', role: 'alert' }, fill(t('configLoadFailed'), { error: loadError })),
        view === null ? null : h('div', { className: 'mpp-grid' },
          h(Field, { label: t('labelProvider') },
            h('select', {
              className: 'mpp-select',
              value: providerId,
              disabled: providers.length === 0,
              onChange: (event) => {
                const next = event.target.value;
                setProviderId(next);
                const picked = providers.find((item) => item.id === next);
                if (picked !== undefined && !picked.languages.includes(language)) setLanguage(picked.languages[0] ?? 'auto');
              },
            },
            providers.length === 0 ? h('option', { value: '' }, '—') : null,
            providers.map((item) => h('option', { key: item.id, value: item.id }, item.name || item.id)),
            providerUnregistered ? h('option', { key: providerId, value: providerId }, providerId) : null)),
          h(Field, { label: t('labelLanguage') },
            h('select', {
              className: 'mpp-select',
              value: langOptions.includes(language) ? language : '',
              onChange: (event) => setLanguage(event.target.value),
            },
            langOptions.includes(language) ? null : h('option', { value: '' }, '—'),
            langOptions.map((code) => h('option', { key: code, value: code }, langLabel(code))))),
          h(Field, { label: t('labelAsrPrompt'), wide: true },
            h('input', {
              className: 'mpp-input',
              type: 'text',
              value: asrPrompt,
              spellCheck: false,
              placeholder: t('asrPromptPlaceholder'),
              onChange: (event) => setAsrPrompt(event.target.value),
            })),
        ),
        h('div', { className: 'mpp-saveRow' },
          h('button', {
            type: 'button',
            className: 'mpp-btn mppPrimary',
            disabled: busy !== null || view === null,
            onClick: () => { void save(); },
          }, busy === 'save' ? t('busySave') : t('save')),
          h('input', {
            ref: transcriptInput,
            type: 'file',
            accept: '.wav,.mp3,.m4a,.mp4,.aac,.ogg,.oga,.flac,.webm,audio/*',
            style: { display: 'none' },
            onChange: (event) => { setFile(event.target.files?.[0] ?? null); },
          }),
          h('button', {
            type: 'button',
            className: 'mpp-btn mppSecondary',
            disabled: busy !== null,
            onClick: () => transcriptInput.current?.click(),
          }, t('chooseRecording')),
          h('button', {
            type: 'button',
            className: 'mpp-btn mppSecondary',
            disabled: busy !== null || !proxyUp,
            onClick: () => { void runTranscript(); },
          }, busy === 'asr' ? t('busyTranscript') : t('runTranscript')),
          file === null ? null : h('span', { className: 'mpp-note' }, file.name)),
        notice === null ? null : h('p', {
          className: `mpp-note ${notice.ok ? 'mppOk' : 'mppErr'}`,
          role: notice.ok ? 'status' : 'alert',
        }, notice.text),
        transcript === null ? null : h('p', {
          className: 'mpp-note mppOk',
          role: 'status',
        }, transcript.text !== ''
          ? fill(t('transcriptOk'), { ms: transcript.inferenceMs ?? 0, seconds: Math.round((transcript.seconds ?? 0) * 10) / 10, text: transcript.text })
          : fill(t('transcriptEmpty'), { ms: transcript.inferenceMs ?? 0 })));
    }

    /**
     * The settings page: live proxy state plus its three actions, and the
     * configuration card underneath.
     * @param props - `t` from the settings renderer.
     * @returns the section element.
     */
    function ProxyPanel({ t }) {
      const [state, setState] = useState(null);
      const [loadError, setLoadError] = useState(null);
      const [busy, setBusy] = useState(null);
      const [notice, setNotice] = useState(null);
      const [tts, setTts] = useState(null);
      // The config card's unsaved TTS fields, mirrored here so a test run
      // reflects the form even before Save.
      const [panelDraft, setPanelDraft] = useState(null);
      const [ttsUrl, setTtsUrl] = useState(null);
      // Bumped by the voice library after every mutation so the config
      // card refreshes its custom-voice list without losing the draft.
      const [libraryEpoch, setLibraryEpoch] = useState(0);
      const handleLibraryChanged = useCallback(() => setLibraryEpoch((value) => value + 1), []);

      const load = useCallback(async () => {
        try {
          const response = await fetch(`${ROUTE}/state`, { cache: 'no-store' });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const body = await response.json();
          setState(body);
          setLoadError(null);
        } catch (error) {
          setLoadError(error instanceof Error ? error.message : String(error));
        }
      }, []);

      useEffect(() => { void load(); }, [load]);

      /** POST one Host action, then fold its reply into the page state. */
      const act = useCallback(async (action) => {
        setBusy(action);
        setNotice(null);
        setTts(null);
        try {
          const response = await fetch(`${ROUTE}/${action}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            // The TTS test carries the visible draft so unsaved edits are
            // what actually gets synthesized; other actions send nothing.
            body: JSON.stringify(action === 'tts-test' && panelDraft !== null ? { panel: panelDraft } : {}),
          });
          const body = await response.json().catch(() => null);
          if (body === null) throw new Error(`HTTP ${response.status}`);
          if (action === 'tts-test') {
            setTts(body);
          } else if (body.ok) {
            setNotice({ ok: true, text: action === 'start' ? t('noticeStart') : t('noticeStop') });
          } else {
            setNotice({ ok: false, text: fill(t('noticeFailed'), { code: describeCode(t, body.message, body) }) });
          }
          if (body.state !== undefined) setState(body.state);
        } catch (error) {
          setNotice({ ok: false, text: fill(t('loadFailed'), { error: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setBusy(null);
        }
      }, [t, panelDraft]);

      // Every fresh result needs its own object URL; the previous one is
      // revoked when the next test starts or the section unmounts, so no
      // synthesized audio ever leaks.
      useEffect(() => {
        if (typeof tts?.audioBase64 !== 'string') {
          setTtsUrl(null);
          return undefined;
        }
        const url = makeAudioUrl(tts.audioBase64, tts.contentType);
        setTtsUrl(url);
        return () => URL.revokeObjectURL(url);
      }, [tts]);

      const runRefresh = useCallback(async () => {
        setBusy('refresh');
        try {
          await load();
        } finally {
          setBusy(null);
        }
      }, [load]);

      const proxy = state?.proxy;
      const open = state?.port?.open === true;
      const health = state?.health ?? null;
      const models = Array.isArray(state?.models) ? state.models : [];
      const uptime = formatUptime(typeof health?.uptime === 'number' ? health.uptime : Number.NaN);

      const statusLine = open
        ? health === null
          ? t('healthUnknown')
          : String(health.status ?? t('healthUnknown'))
        : t('healthUnreachable');

      return h('section', { className: 'mpp-section' },
        h(PanelStyles),
        h('h2', { className: 'mpp-title' }, t('title')),
        h('p', { className: 'mpp-intro' }, t('intro')),
        loadError === null ? null : h('p', { className: 'mpp-note mppErr', role: 'alert' }, fill(t('loadFailed'), { error: loadError })),
        h('div', { className: 'mpp-card' },
          h('div', { className: 'mpp-head' },
            h('span', { className: `mpp-dot ${open ? 'mpp-dotOn' : 'mpp-dotOff'}`, 'aria-hidden': 'true' }),
            h('span', { className: 'mpp-name' }, proxy?.baseUrl ?? ROUTE),
            h('span', { className: 'mpp-badge' }, open ? t('running') : t('stopped')),
            h('span', { className: 'mpp-badge' }, proxy?.managed === true ? t('managed') : t('unmanaged'))),
          h('div', { className: 'mpp-facts' },
            h(Fact, { label: t('health'), value: statusLine }),
            h(Fact, { label: t('uptime'), value: uptime ?? '—' }),
            h(Fact, {
              label: t('apiKey'),
              value: health === null ? '—' : (health.key_configured === true ? t('keyConfigured') : t('keyMissing')),
            })),
          h('div', { className: 'mpp-block' },
            h('span', { className: 'mpp-blockLabel' }, t('models')),
            models.length === 0
              ? h('span', { className: 'mpp-empty' }, t('noModels'))
              : h('div', { className: 'mpp-chips' }, models.map((id) => h('span', { key: id, className: 'mpp-chip' }, id))))),
        h('div', { className: 'mpp-actions' },
          h('button', {
            type: 'button',
            className: 'mpp-btn mppPrimary',
            disabled: busy !== null || open,
            onClick: () => { void act('start'); },
          }, busy === 'start' ? t('busyStart') : t('start')),
          h('button', {
            type: 'button',
            className: 'mpp-btn mppSecondary',
            disabled: busy !== null || proxy?.managed !== true,
            onClick: () => { void act('stop'); },
          }, busy === 'stop' ? t('busyStop') : t('stop')),
          h('button', {
            type: 'button',
            className: 'mpp-btn mppSecondary',
            disabled: busy !== null || !open,
            onClick: () => { void act('tts-test'); },
          }, busy === 'tts-test' ? t('busyTts') : t('ttsTest')),
          h('button', {
            type: 'button',
            className: 'mpp-btn mppSecondary',
            disabled: busy !== null,
            onClick: () => { void runRefresh(); },
          }, busy === 'refresh' ? t('busyRefresh') : t('refresh'))),
        notice === null ? null : h('p', { className: `mpp-note ${notice.ok ? 'mppOk' : 'mppErr'}`, role: notice.ok ? 'status' : 'alert' }, notice.text),
        tts === null ? null : h('p', {
          className: `mpp-note ${tts.ok ? 'mppOk' : 'mppErr'}`,
          role: tts.ok ? 'status' : 'alert',
        }, tts.error === 'reference-sample-missing'
          ? t('ttsNeedsSample')
          : tts.error === 'voice-design-description-missing'
            ? t('ttsNeedsDescription')
            : tts.error !== undefined && tts.error !== null
              ? fill(t('ttsError'), { error: String(tts.error) })
              : typeof tts.status !== 'number'
                ? fill(t('noticeFailed'), { code: describeCode(t, tts.message, tts) })
                : tts.ok
                  ? fill(t('ttsOk'), { status: tts.status, ms: tts.elapsedMs, bytes: tts.bytes })
                  : fill(t('ttsFailed'), { status: tts.status })),
        // The upstream's own error body, when it sent one: a bare HTTP code
        // rarely says which field or credential was wrong.
        typeof tts?.detail === 'string' && tts.detail !== ''
          ? h('p', { className: 'mpp-note mppErr mpp-detail', role: 'alert' }, fill(t('ttsDetail'), { detail: tts.detail }))
          : null,
        ttsUrl === null ? null : h('audio', {
          className: 'mpp-audio',
          controls: true,
          preload: 'auto',
          src: ttsUrl,
        }),
        tts?.ok === true && ttsUrl !== null ? h('p', { className: 'mpp-empty' }, t('ttsPlayHint')) : null,
        tts?.audioOmitted === true ? h('p', { className: 'mpp-note mppWarn' }, t('ttsAudioOmitted')) : null,
        h(ConfigCard, { t, onSaved: load, onDraftChange: setPanelDraft, refreshKey: libraryEpoch, onChanged: handleLibraryChanged }),
        h(VoiceLibraryCard, { t, onChanged: handleLibraryChanged, refreshKey: libraryEpoch }),
        h(VoiceInputCard, { t }));
    }

    /**
     * The navigation glyph for this section; `currentColor` follows the row's
     * own text colour, so the selected state needs no extra styling here.
     * @param props - `size` in pixels and the row's `active` flag.
     * @returns the waveform icon.
     */
    function PanelIcon({ size }) {
      const edge = Number.isFinite(size) && size > 0 ? size : 16;
      return h('svg', {
        width: edge,
        height: edge,
        viewBox: '0 0 16 16',
        fill: 'none',
        'aria-hidden': 'true',
        style: { display: 'block', flex: 'none' },
      },
      h('path', {
        d: 'M2.5 6.5v3M5.25 4.25v7.5M8 2.5v11M10.75 5v6M13.5 6.75v2.5',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
      }));
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'mimo-proxy-panel: dictionaries');
        const translate = ctx.locale.bind(NS);

        ctx.effect(() => ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: SECTION_ID,
          order: 30,
          label: () => translate('nav'),
          locale: NS,
        }, ProxyPanel)), 'mimo-proxy-panel: settings section');

        ctx.effect(() => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: SECTION_ID,
          order: 30,
          label: () => translate('nav'),
        }, PanelIcon)), 'mimo-proxy-panel: settings section icon');
      },
    };
  },
});
