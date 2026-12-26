// client.js — dsh-session-sync 的浏览器设置页（Plugins → Session Sync）。
//
// 只使用宿主模块表里的 React 与已声明的 Client 服务（slots / configForms /
// locale），不 import 任何 Harness Client 包。设置值通过 dsh-settings 的
// volatile form 读写：Host 侧把 `Config` 的 live 字段标成 `.volatile()`，这里
// 只是它们的呈现层；路径/后端等改动会在下一次同步操作时由 Host 惰性重建引擎。
window.__ModuleLoader__.load({
  id: '@zenux/dsh-session-sync',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'dsh-session-sync'

    const FIELDS = {
      backend: { type: 'select', default: 'git', options: ['git', 'encrypted'] },
      remote: { type: 'text', default: '' },
      branch: { type: 'text', default: 'main', required: true },
      sessionRoot: { type: 'text', default: '' },
      repoDir: { type: 'text', default: '' },
      gitBin: { type: 'text', default: 'git', required: true },
      ageBin: { type: 'text', default: 'age', required: true },
      ageRecipient: { type: 'text', default: '' },
      ageIdentity: { type: 'text', default: '' },
      ignoreArchived: { type: 'switch', default: false },
      conflictStrategy: { type: 'select', default: 'union', options: ['union', 'remote', 'local'] },
      autoPullOnStart: { type: 'switch', default: false },
      autoPushOnTurnEnd: { type: 'switch', default: false },
      pullIntervalMinutes: { type: 'number', default: 0, min: 0, max: 10080 },
      durabilityTimeoutMs: { type: 'number', default: 2000, min: 0, max: 60000 },
      confirmVia: { type: 'select', default: 'auto', options: ['auto', 'userQuestions', 'approval'] },
      cwdMap: { type: 'map', default: [] },
      followSessionSymlinks: { type: 'switch', default: false },
      graceMs: { type: 'number', default: 10000, min: 1000, max: 2147483647 },
      commandTimeoutMs: { type: 'number', default: 120000, min: 1000, max: 3600000 },
      maxOutputBytes: { type: 'number', default: 262144, min: 4096, max: 16777216 },
      commitName: { type: 'text', default: 'dsh-session-sync', required: true },
      commitEmail: { type: 'text', default: 'dsh-session-sync@localhost', required: true },
    }

    const REQUIRED_FIELDS = new Set(['branch', 'gitBin', 'ageBin', 'commitName', 'commitEmail'])

    const GROUPS = [
      { id: 'connection', fields: ['backend', 'remote', 'branch', 'sessionRoot', 'repoDir', 'gitBin'] },
      { id: 'encryption', fields: ['ageBin', 'ageRecipient', 'ageIdentity'], advanced: true },
      { id: 'automation', fields: ['ignoreArchived', 'autoPullOnStart', 'autoPushOnTurnEnd', 'pullIntervalMinutes', 'durabilityTimeoutMs'] },
      { id: 'conflict', fields: ['conflictStrategy'] },
      { id: 'projection', fields: ['confirmVia', 'cwdMap', 'followSessionSymlinks'] },
      { id: 'runtime', fields: ['graceMs', 'commandTimeoutMs', 'maxOutputBytes', 'commitName', 'commitEmail'], advanced: true },
    ]

    const ZH = {
      title: '同步设置',
      navLabel: '会话同步',
      subtitle: '把会话存储镜像到你自己控制的 Git 远端；冲突两边都留，绝不静默覆盖。',
      loading: '正在读取当前配置…',
      unavailable: '设置服务不可用：请确认当前 profile 已启用 dsh-settings，并重新加载页面。',
      readonly: '当前配置由更高层覆盖，设置页只能查看，不能写入。',
      note: '这里的修改写入当前 profile 的 session-sync 配置。路径、后端、远端等改动会在下一次同步操作时重建引擎；自动推送、周期拉取与确认通道立即生效，启动时拉取在下次启动生效。',
      fixedNote: 'enabled、registerCommand、registerTools 是安装期开关，仍由 profile patch 控制，不在本页修改。',
      manualTitle: '手动同步',
      manualShort: '立即比较本地与远端，拉取、处理冲突并推送。',
      manualButton: '手动同步',
      manualView: '查看进度',
      manualRunningHint: '手动同步进行中…',
      manualDiff: '差异比对',
      manualAhead: '领先',
      manualBehind: '落后',
      manualDirty: '未提交文件',
      manualClean: '无本地差异',
      manualPulling: '拉取中…',
      manualPushing: '推送中…',
      manualDone: '手动同步完成。',
      manualFailed: '手动同步失败。',
      manualConflictTitle: '发现冲突',
      manualConflictHint: '为每个文件选择保留哪一侧，然后继续同步。',
      manualDefaultScheme: '当前默认方案',
      manualDefaultSchemeHint: '取消勾选/修改逐文件仍只影响本次同步；默认方案在设置页修改。',
      manualDefaultSchemeUnknown: '未设置',
      manualConflictCount: '个冲突',
      manualLocal: '只保留本地',
      manualRemote: '采用远端',
      manualBoth: '两边都留',
      manualContinue: '继续同步',
      manualCancel: '取消同步',
      manualHide: '隐藏',
      manualClose: '关闭',
      manualLocalSide: '本地版本',
      manualRemoteSide: '远端版本',
      manualBinary: '（二进制内容，无法预览）',
      manualEmpty: '（空文件）',
      manualWaiting: '等待 Host 状态…',
      manualResolving: '应用选择并推送…',
      manualStartFailed: '无法启动手动同步；请先保存当前配置。',
      manualRequestFailed: '手动同步请求失败。',
      manualConfirmCancel: '取消会停止后续推送，但已拉取的本地文件保留。',
      manualPhase: {
        diffing: '差异比对',
        pulling: '拉取',
        conflicts: '等待冲突选择',
        resolving: '应用选择',
        pushing: '推送',
        done: '完成',
        error: '失败',
      },
      conflict: 'Host 配置已变化，你的草稿仍保留。重新加载后才能保存。',
      reload: '重新加载 Host 值',
      reset: '恢复默认',
      warnEncryption: 'backend=encrypted，但 age 收件人或身份文件为空；保存后会在运行期显式降级为明文。',
      warnRemoteAuto: 'remote 为空，但自动推送/周期拉取已开启；这些自动运行会失败。',
      save: '保存更改',
      footerHint: '保存后写入当前 profile；自动推送与周期拉取立即生效。',
      saving: '保存中…',
      discard: '放弃更改',
      saved: '已保存',
      refused: '保存被拒绝：请检查字段值，或确认没有更高层配置覆盖。',
      failed: '保存失败：',
      clean: '没有未保存的更改',
      dirty: '项未保存',
      addMapping: '添加映射',
      advanced: '高级',
      required: '必填',
      optional: '可选',
      badgeNote: '必填项留空会阻止保存；可选项留空使用默认值。',
      autoTitle: '一键自动配置',
      autoShort: '检查/安装 gh，连接 GitHub，创建私有仓库并推送当前会话镜像。',
      autoButton: '一键自动配置',
      autoView: '查看进度',
      autoConfirmIntro: '确认后会依次执行以下动作。第一次使用会在浏览器完成 GitHub 授权。',
      autoStepGh: '检查本机 gh；缺失时在 macOS 通过 Homebrew 安装（可能需要几分钟）。',
      autoStepAuth: '如果尚未登录 GitHub，运行 gh auth login --web 并打开 GitHub 授权页。',
      autoStepRepo: '登录后规划私有仓库 <GitHub 登录名>/dsh-chathistory；已有 remote 时保留现有 remote，不覆盖。',
      autoStepPush: '登录后选择立即同步（云端覆盖本地 / 本地覆盖云端 / 自动取并集）或稍后手动同步；稍后只完成仓库与 remote 配置。',
      autoRisk: '会修改 profile 的 remote 配置（仅当 remote 为空）；会在 GitHub 创建私有仓库。立即同步时，冲突策略会影响冲突文件：云端优先会用云端版本覆盖冲突的本地文件，本地优先会丢弃远端冲突副本，自动取并集两边保留。稍后手动同步只完成仓库/remote 配置。授权过程需要在浏览器输入一次性代码。',
      autoStart: '确认并开始',
      autoCancel: '取消',
      autoDone: '自动配置完成',
      autoFailed: '自动配置失败',
      autoClose: '关闭',
      autoHide: '隐藏',
      autoCode: '一次性代码',
      autoCodeHint: '在 GitHub 授权页输入此代码；完成后回到这里。',
      autoLog: '查看日志',
      autoRequestFailed: '无法提交自动配置请求；请先保存当前更改或刷新配置。',
      autoDirty: '请先保存当前修改，再运行一键自动配置。',
      autoOpen: '打开授权页',
      autoCopy: '复制代码',
      autoCopied: '已复制',
      autoPhase: {
        checking: '检查环境',
        installing: '安装 gh',
        authenticating: 'GitHub 授权',
        'choosing-sync': '等待同步选择',
        'creating-repo': '规划仓库',
        'configuring-remote': '配置 remote',
        syncing: '执行首次同步',
        pushing: '提交并推送',
        done: '完成',
        error: '失败',
      },
      autoChoiceTitle: '登录成功，选择同步方式',
      autoChoiceDesc: '仓库与 remote 都会完成配置。立即同步会执行一次拉取和推送；稍后手动同步只跳过这次拉取/推送。',
      autoChoiceNow: '立即同步',
      autoChoiceLater: '稍后手动同步',
      autoChoiceLaterHint: '完成仓库与 remote 配置后跳过同步，稍后可用「手动同步」。',
      autoChoiceNowHint: '完成仓库与 remote 配置后，按冲突策略拉取并推送一次。',
      autoStrategyTitle: '冲突时如何处理？',
      autoStrategyRemote: '云端覆盖本地',
      autoStrategyRemoteHint: '冲突文件采用云端版本；本地独有的会话保留。',
      autoStrategyLocal: '本地覆盖云端',
      autoStrategyLocalHint: '冲突文件采用本地版本；云端独有的会话保留并合并。',
      autoStrategyUnion: '自动取并集',
      autoStrategyUnionHint: '冲突两边都保留为 fork 文件，不丢字节。',
      autoStrategyBack: '返回',
      autoChoiceError: '提交同步选择失败：',
      autoChoiceSubmitting: '正在提交…',
      removeMapping: '删除这条映射',
      emptyMapping: '还没有 cwd 映射；跨平台会话会被放进 --unmapped-- 只读视图。',
      mapFrom: '源设备路径',
      mapTo: '本机路径',
      mapArrow: '→',
      group: {
        connection: { title: '连接与仓库', hint: '同步的传输目标。remote 在 pull/push 前必须配置；status/diff 不需要。' },
        encryption: { title: '加密传输', hint: '仅 backend=encrypted 时生效；age 缺失或收件人/身份为空会显式降级为明文并告警。' },
        automation: { title: '自动同步', hint: '配置即授权，自动运行不再逐次确认。' },
        conflict: { title: '冲突处理', hint: '手动同步发现冲突时使用的默认方案；修改后立即保存并持久生效，直到下次调整。' },
        projection: { title: '确认与投影', hint: '写操作的确认通道、跨平台 cwd 投影和符号链接边界。' },
        runtime: { title: '子进程与提交身份', hint: 'git 子进程的时限/输出边界，以及插件提交使用的身份。' },
      },
      fields: {
        backend: { label: '同步后端', hint: 'git = 明文镜像；encrypted = age 加密镜像内容。同一 repoDir 不建议混用两种后端。' },
        remote: { label: 'Git 远端', hint: '你的私有仓库；支持 HTTPS / SSH / scp 语法。留空时只能使用 status/diff/log。凭据建议用 SSH agent，不要把 token 写进 URL。' },
        branch: { label: '分支', hint: '远端分支名；默认 main。' },
        sessionRoot: { label: '会话存储根', hint: '留空 = $DSH_HOME/sessions。不能与 repoDir 互相包含。' },
        repoDir: { label: '同步工作树', hint: '留空 = $DSH_HOME/dsh-session-sync/repo。这是插件自己的 git 工作树。' },
        gitBin: { label: 'git 可执行文件', hint: '默认 git；可填绝对路径。' },
        ageBin: { label: 'age 可执行文件', hint: '默认 age；缺失时 encrypted 后端降级为明文。' },
        ageRecipient: { label: 'age 收件人', hint: '公钥或收件人串；留空无法加密。' },
        ageIdentity: { label: 'age 身份文件', hint: '无口令私钥文件路径；留空无法解密。插件从不保存或分发密钥。' },
        ignoreArchived: { label: '忽略已归档会话', hint: '开启后归档会话不参与镜像、恢复与推送；旧镜像与远端副本保留。切换后立即触发一次镜像刷新与同步。' },
        conflictStrategy: { label: '冲突默认方案', hint: '云端覆盖本地：冲突取云端；本地覆盖云端：冲突取本地；自动取并集：两边都保留。手动同步冲突对话框会按此预选，仍可逐文件调整。' },
        autoPullOnStart: { label: '启动时拉取', hint: '仅在插件挂载时触发一次；中途开启会在下次启动生效。' },
        autoPushOnTurnEnd: { label: '每轮结束后推送', hint: 'turn/end 后先等宿主落盘（durabilityTimeoutMs），再镜像并推送。' },
        pullIntervalMinutes: { label: '周期拉取（分钟）', hint: '0 = 关闭；范围 0–10080。' },
        durabilityTimeoutMs: { label: '落盘等待上限（ms）', hint: '宿主 JSONL 有约 200ms 批量写窗；0 = 不等待，超时只记录并继续。' },
        confirmVia: { label: '确认通道', hint: 'auto 优先 userQuestions，其次 approval；approval 只能在开放轮次内使用。' },
        cwdMap: { label: '跨平台 cwd 映射', hint: '最长前缀优先，按路径段边界匹配；未命中的跨平台会话进入 --unmapped-- 只读视图。' },
        followSessionSymlinks: { label: '跟随根内符号链接', hint: '默认关闭。仅跟随 realpath 仍在 sessionRoot 内的链接（Android/proot 场景）。' },
        graceMs: { label: 'git 终止宽限（ms）', hint: '子进程收到终止信号后的宽限时间。' },
        commandTimeoutMs: { label: '单条 git 命令超时（ms）', hint: '超时后取消本次同步操作。' },
        maxOutputBytes: { label: '单流输出上限（字节）', hint: 'git stdout/stderr 的收集上限，防止异常输出撑爆内存。' },
        commitName: { label: '提交者名', hint: '插件提交使用的身份，不影响你的全局 git 配置。' },
        commitEmail: { label: '提交者邮箱', hint: '插件提交使用的邮箱。' },
      },
      options: {
        backend: { git: 'git（明文镜像）', encrypted: 'encrypted（age 加密）' },
        conflictStrategy: { union: '自动取并集（默认）', remote: '云端覆盖本地', local: '本地覆盖云端' },
        confirmVia: { auto: 'auto（自动选择）', userQuestions: 'userQuestions（提问）', approval: 'approval（审批，需开放轮次）' },
      },
      errors: {
        required: '必填',
        number: '请输入范围内的整数',
        map: '每条映射的源路径和目标路径都必须填写',
        mapAbsolute: '源路径和目标路径都必须是绝对路径（如 C:\\Users\\me 或 /home/me）',
        branch: '分支名只能包含字母、数字、. _ - /',
        nesting: 'sessionRoot 与 repoDir 不能互相包含',
        invalid: '值不合法',
      },
    }

    const EN = {
      title: 'Sync settings',
      navLabel: 'Session sync',
      subtitle: 'Mirror your session store into a Git remote you control. Both sides survive a conflict; nothing is silently overwritten.',
      loading: 'Reading the current configuration…',
      unavailable: 'Settings are unavailable. Make sure this profile enables dsh-settings, then reload the page.',
      readonly: 'A higher configuration layer overrides this page; values are read-only here.',
      note: 'Changes are written to this profile’s session-sync configuration. Path, backend, and remote changes rebuild the engine on the next sync operation; auto-push, periodic pull, and the confirmation channel apply immediately, while pull-on-start takes effect on the next start.',
      fixedNote: 'enabled, registerCommand, and registerTools are installation-time switches controlled by the profile patch; they are not edited here.',
      manualTitle: 'Manual sync',
      manualShort: 'Compare local and remote now, pull, resolve conflicts, then push.',
      manualButton: 'Manual sync',
      manualView: 'View progress',
      manualRunningHint: 'Manual sync is running…',
      manualDiff: 'Diff',
      manualAhead: 'ahead',
      manualBehind: 'behind',
      manualDirty: 'dirty files',
      manualClean: 'No local changes',
      manualPulling: 'Pulling…',
      manualPushing: 'Pushing…',
      manualDone: 'Manual sync complete.',
      manualFailed: 'Manual sync failed.',
      manualConflictTitle: 'Conflicts found',
      manualConflictHint: 'Choose which side to keep for each file, then continue.',
      manualDefaultScheme: 'Current default scheme',
      manualDefaultSchemeHint: 'Per-file changes affect only this sync; change the default in Settings.',
      manualDefaultSchemeUnknown: 'Not set',
      manualConflictCount: 'conflict(s)',
      manualLocal: 'Keep local only',
      manualRemote: 'Use remote',
      manualBoth: 'Keep both',
      manualContinue: 'Continue sync',
      manualCancel: 'Cancel sync',
      manualHide: 'Hide',
      manualClose: 'Close',
      manualLocalSide: 'Local version',
      manualRemoteSide: 'Remote version',
      manualBinary: '(binary content; no preview)',
      manualEmpty: '(empty file)',
      manualWaiting: 'Waiting for Host status…',
      manualResolving: 'Applying choices and pushing…',
      manualStartFailed: 'Could not start manual sync; save the current settings first.',
      manualRequestFailed: 'Manual sync request failed.',
      manualConfirmCancel: 'Cancelling stops the subsequent push; files already pulled stay local.',
      manualPhase: {
        diffing: 'Diffing',
        pulling: 'Pulling',
        conflicts: 'Waiting for choices',
        resolving: 'Applying choices',
        pushing: 'Pushing',
        done: 'Done',
        error: 'Failed',
      },
      conflict: 'The Host configuration changed. Your draft is still here; reload Host values before saving.',
      reload: 'Reload Host values',
      reset: 'Reset to default',
      warnEncryption: 'backend=encrypted but the age recipient or identity file is empty; at runtime the plugin will degrade to plaintext with a warning.',
      warnRemoteAuto: 'remote is empty while automatic push/periodic pull is enabled; those runs will fail.',
      save: 'Save changes',
      footerHint: 'Saves into this profile; auto-push and periodic pull apply immediately.',
      saving: 'Saving…',
      discard: 'Discard',
      saved: 'Saved',
      refused: 'Save refused. Check the values or whether a higher configuration layer overrides them.',
      failed: 'Save failed: ',
      clean: 'No unsaved changes',
      dirty: 'unsaved',
      addMapping: 'Add mapping',
      advanced: 'Advanced',
      required: 'Required',
      optional: 'Optional',
      badgeNote: 'Required fields must not be empty; optional fields fall back to their defaults.',
      autoTitle: 'One-click setup',
      autoShort: 'Check/install gh, connect GitHub, create a private repository, and push the current mirror.',
      autoButton: 'One-click setup',
      autoView: 'View progress',
      autoConfirmIntro: 'After you confirm, these actions run in order. The first run completes GitHub authorization in your browser.',
      autoStepGh: 'Check for gh; if missing, install it through Homebrew on macOS (may take a few minutes).',
      autoStepAuth: 'If GitHub is not authenticated, run gh auth login --web and open the GitHub authorization page.',
      autoStepRepo: 'Plan a private repository <your-login>/dsh-chathistory; an existing remote is kept, not overwritten.',
      autoStepPush: 'After login, choose Sync now (cloud/local/union conflict policy) or Sync later; later only configures the repository and remote.',
      autoRisk: 'This may change the profile remote (only when remote is empty) and creates a private GitHub repository. Syncing now applies a conflict policy: cloud-first replaces conflicting local files, local-first drops remote conflict copies, and union keeps both. Syncing later only configures the repository/remote. Authorization requires entering a one-time code in the browser.',
      autoStart: 'Confirm and start',
      autoCancel: 'Cancel',
      autoDone: 'Setup complete',
      autoFailed: 'Setup failed',
      autoClose: 'Close',
      autoHide: 'Hide',
      autoCode: 'One-time code',
      autoCodeHint: 'Enter this code on the GitHub authorization page, then return here.',
      autoLog: 'Show log',
      autoRequestFailed: 'Could not submit the setup request; save or refresh the settings and try again.',
      autoDirty: 'Save your pending changes before running one-click setup.',
      autoOpen: 'Open authorization page',
      autoCopy: 'Copy code',
      autoCopied: 'Copied',
      autoPhase: {
        checking: 'Checking environment',
        installing: 'Installing gh',
        authenticating: 'GitHub authorization',
        'choosing-sync': 'Waiting for sync choice',
        'creating-repo': 'Planning repository',
        'configuring-remote': 'Configuring remote',
        syncing: 'Running first sync',
        pushing: 'Committing and pushing',
        done: 'Done',
        error: 'Failed',
      },
      autoChoiceTitle: 'Signed in — choose how to sync',
      autoChoiceDesc: 'The repository and remote are configured either way. Sync now pulls and pushes once; sync later skips this pull/push.',
      autoChoiceNow: 'Sync now',
      autoChoiceLater: 'Sync later manually',
      autoChoiceLaterHint: 'Configure the repository and remote, then skip syncing; use Manual sync later.',
      autoChoiceNowHint: 'Configure the repository and remote, then pull and push once using the chosen conflict policy.',
      autoStrategyTitle: 'How should conflicts be handled?',
      autoStrategyRemote: 'Cloud overwrites local',
      autoStrategyRemoteHint: 'Conflicting files take the cloud version; local-only sessions stay.',
      autoStrategyLocal: 'Local overwrites cloud',
      autoStrategyLocalHint: 'Conflicting files take the local version; cloud-only sessions are kept and merged.',
      autoStrategyUnion: 'Union both sides',
      autoStrategyUnionHint: 'Keep both sides as fork files; no bytes are dropped.',
      autoStrategyBack: 'Back',
      autoChoiceError: 'Could not submit the sync choice: ',
      autoChoiceSubmitting: 'Submitting…',
      removeMapping: 'Remove this mapping',
      emptyMapping: 'No cwd mapping yet. Cross-platform sessions land in the read-only --unmapped-- view.',
      mapFrom: 'Origin path',
      mapTo: 'Local path',
      mapArrow: '→',
      group: {
        connection: { title: 'Connection and repository', hint: 'Where bytes go. remote is required for pull/push; status/diff do not need it.' },
        encryption: { title: 'Encrypted transport', hint: 'Only effective for backend=encrypted. A missing age binary or empty recipient/identity degrades to plaintext with a warning.' },
        automation: { title: 'Automation', hint: 'Configuration grants the action; automatic runs do not ask again.' },
        conflict: { title: 'Conflict handling', hint: 'Default scheme for manual-sync conflicts; changes save immediately and persist until changed again.' },
        projection: { title: 'Confirmation and projection', hint: 'Confirmation channel for writes, cross-platform cwd projection, and the symlink boundary.' },
        runtime: { title: 'Runtime and commit identity', hint: 'Subprocess limits and the identity used for plugin commits.' },
      },
      fields: {
        backend: { label: 'Backend', hint: 'git = plaintext mirror; encrypted = age-encrypted mirror content. Do not mix backends in one repoDir.' },
        remote: { label: 'Git remote', hint: 'Your private repository. HTTPS / SSH / scp syntax. Empty values still allow status/diff/log. Prefer an SSH agent; do not put tokens in the URL.' },
        branch: { label: 'Branch', hint: 'Remote branch name; defaults to main.' },
        sessionRoot: { label: 'Session store root', hint: 'Empty = $DSH_HOME/sessions. Must not contain, or be contained by, repoDir.' },
        repoDir: { label: 'Sync worktree', hint: 'Empty = $DSH_HOME/dsh-session-sync/repo. This is the plugin’s own git worktree.' },
        gitBin: { label: 'git executable', hint: 'Defaults to git; an absolute path is accepted.' },
        ageBin: { label: 'age executable', hint: 'Defaults to age. Missing age degrades encrypted mode to plaintext.' },
        ageRecipient: { label: 'age recipient', hint: 'Public key or recipient string. Empty means encryption is impossible.' },
        ageIdentity: { label: 'age identity file', hint: 'Path to a passphrase-free private key. The plugin never stores or ships keys.' },
        ignoreArchived: { label: 'Ignore archived sessions', hint: 'Archived sessions are not mirrored, restored, or pushed while on; existing mirror and remote copies stay. Toggling refreshes the mirror and syncs once immediately.' },
        conflictStrategy: { label: 'Default conflict scheme', hint: 'Cloud overwrites local: conflicts take cloud; local overwrites cloud: conflicts take local; union: keep both. Manual-sync conflict dialogs prefill this scheme and still allow per-file changes.' },
        autoPullOnStart: { label: 'Pull on start', hint: 'Runs once when the plugin mounts; enabling it later takes effect on the next start.' },
        autoPushOnTurnEnd: { label: 'Push after each turn', hint: 'After turn/end, wait for the host durability barrier (durabilityTimeoutMs), then mirror and push.' },
        pullIntervalMinutes: { label: 'Periodic pull (minutes)', hint: '0 = off; range 0–10080.' },
        durabilityTimeoutMs: { label: 'Durability wait limit (ms)', hint: 'The host batches JSONL writes for about 200ms. 0 = do not wait; timeouts are logged and the push continues.' },
        confirmVia: { label: 'Confirmation channel', hint: 'auto prefers userQuestions, then approval. approval requires an open turn.' },
        cwdMap: { label: 'Cross-platform cwd map', hint: 'Longest matching prefix wins at segment boundaries. Unmatched foreign cwds go to the read-only --unmapped-- view.' },
        followSessionSymlinks: { label: 'Follow symlinks inside root', hint: 'Off by default. Only links whose realpath stays inside sessionRoot are read (Android/proot).' },
        graceMs: { label: 'git grace (ms)', hint: 'Grace period before a signal escalation on the child process.' },
        commandTimeoutMs: { label: 'Command timeout (ms)', hint: 'Cancels the sync operation when a git command exceeds it.' },
        maxOutputBytes: { label: 'Per-stream output limit (bytes)', hint: 'Caps collected git stdout/stderr.' },
        commitName: { label: 'Commit name', hint: 'Identity used by plugin commits; your global git config is untouched.' },
        commitEmail: { label: 'Commit email', hint: 'Email used by plugin commits.' },
      },
      options: {
        backend: { git: 'git (plaintext)', encrypted: 'encrypted (age)' },
        conflictStrategy: { union: 'Union both sides (default)', remote: 'Cloud overwrites local', local: 'Local overwrites cloud' },
        confirmVia: { auto: 'auto', userQuestions: 'userQuestions', approval: 'approval (open turn only)' },
      },
      errors: {
        required: 'Required',
        number: 'Enter an integer in range',
        map: 'Both the origin and local path are required',
        mapAbsolute: 'Both paths must be absolute (for example C:\\Users\\me or /home/me)',
        branch: 'Use only letters, digits, . _ - / in the branch name',
        nesting: 'sessionRoot and repoDir must not contain one another',
        invalid: 'Invalid value',
      },
    }

    function flattenDict(source, prefix = '', out = {}) {
      for (const [key, value] of Object.entries(source)) {
        const path = prefix === '' ? key : `${prefix}.${key}`
        if (value !== null && typeof value === 'object') flattenDict(value, path, out)
        else out[path] = String(value)
      }
      return out
    }

    const DICT = { zh: flattenDict(ZH), en: flattenDict(EN) }
    function fallbackT(key) {
      return DICT.zh[key] ?? DICT.en[key] ?? key
    }

    const CSS = `
.ss { display: flex; flex-direction: column; gap: 18px; max-width: 760px; color: var(--dsw-alias-label-primary); font-size: 14px; line-height: 22px; }
.ss-compact { max-width: 100%; gap: 14px; }
.ss-compact .ss-field { grid-template-columns: minmax(0, 1fr); gap: 8px; }
.ss-compact .ss-control { justify-content: flex-start; }
.ss-compact .ss-field-hint { margin-top: 1px; }
.ss-compact .ss-footer { width: 100%; bottom: 8px; border-radius: 14px; padding: 9px 11px 9px 14px; }
.ss-head { display: flex; flex-direction: column; gap: 4px; }
.ss-title { margin: 0; font-size: 14px; line-height: 20px; font-weight: 500; }
.ss-sub { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px; }
.ss-note { margin: 0; padding: 10px 12px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.ss-warn { color: var(--dsw-alias-state-warn-label); }
.ss-conflict { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.ss-conflict .ss-btn { flex: none; height: 30px; }
.ss-error { color: var(--dsw-alias-state-error-primary); }
.ss-group { border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 12px; padding: 0 16px 8px; background: var(--dsw-alias-bg-layer-1); }
.ss-group-head { display: flex; align-items: center; gap: 8px; padding: 14px 0 2px; }
.ss-group-title { margin: 0; font-size: 14px; line-height: 20px; font-weight: 500; }
.ss-group-desc { margin: 0; padding-bottom: 4px; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ss-badge { padding: 1px 6px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 6px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px; }
.ss-req { flex: none; padding: 0 5px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 5px; color: var(--dsw-alias-label-tertiary); font-size: 10px; line-height: 16px; font-weight: 400; }
.ss-req--required { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent); color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 7%, transparent); }
.ss-legend { margin: -4px 0 0; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
.ss-auto { display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; padding: 14px 16px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); }
.ss-auto-copy { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }
.ss-auto-title { margin: 0; font-size: 13px; line-height: 20px; font-weight: 500; }
.ss-auto-desc { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ss-auto-state { margin: 6px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
.ss-auto-state--error { color: var(--dsw-alias-state-error-primary); }
.ss-auto-state--code { color: var(--dsw-alias-brand-primary); font-weight: 500; }
.ss-auto-choice { display: flex; flex-direction: column; gap: 10px; }
.ss-choice-cards { display: grid; grid-template-columns: 1fr; gap: 8px; }
.ss-choice-card { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; box-sizing: border-box; width: 100%; padding: 11px 12px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 9px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font: inherit; text-align: left; cursor: pointer; }
.ss-choice-card:hover { border-color: var(--dsw-alias-brand-primary); }
.ss-choice-card strong { font-size: 13px; line-height: 20px; font-weight: 500; }
.ss-choice-card span { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ss-choice-card:disabled { opacity: 0.55; cursor: default; }
.ss-dialog-note { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ss-manual { display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; margin-top: 10px; padding: 12px 0 10px; border-top: 0.5px solid var(--dsw-alias-border-l2); }
.ss-manual-copy { display: flex; flex-direction: column; gap: 3px; min-width: 0; flex: 1; }
.ss-manual-title { font-size: 13px; line-height: 20px; font-weight: 500; }
.ss-manual-desc { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ss-manual-state { margin: 3px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.ss-manual-state--error { color: var(--dsw-alias-state-error-primary); }
.ss-diff { margin: 0 0 14px; padding: 10px 12px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.6; }
.ss-diff-row { display: flex; gap: 12px; flex-wrap: wrap; }
.ss-diff-stat { margin: 6px 0 0; max-height: 120px; overflow: auto; white-space: pre-wrap; font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 11px; }
.ss-conflict-card { margin: 0 0 12px; padding: 12px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 10px; background: var(--dsw-alias-bg-layer-2); }
.ss-conflict-head { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; }
.ss-conflict-path { font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 12px; overflow-wrap: anywhere; }
.ss-conflict-size { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.ss-preview-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.ss-preview { min-width: 0; }
.ss-preview-label { margin: 0 0 3px; color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.ss-preview pre { box-sizing: border-box; max-height: 150px; overflow: auto; margin: 0; padding: 8px; border-radius: 6px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 11px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.ss-choices { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.ss-choice { box-sizing: border-box; height: 28px; padding: 0 10px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 7px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; cursor: pointer; }
.ss-choice[aria-pressed='true'] { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent); }
@media (max-width: 620px) { .ss-preview-grid { grid-template-columns: 1fr; } }
.ss-modal { position: fixed; inset: 0; z-index: 2000; display: flex; align-items: center; justify-content: center; padding: 24px; background: var(--dsw-alias-bg-mask-1); backdrop-filter: blur(2px); }
.ss-dialog { box-sizing: border-box; width: min(560px, calc(100vw - 32px)); max-height: min(82vh, 720px); overflow: auto; padding: 20px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 16px; background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); box-shadow: var(--dsw-elevation-prominent); }
.ss-dialog-title { margin: 0 0 8px; font-size: 16px; line-height: 24px; font-weight: 600; }
.ss-dialog-intro { margin: 0 0 12px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.6; }
.ss-dialog-list { margin: 0 0 14px; padding-inline-start: 18px; display: flex; flex-direction: column; gap: 7px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.6; }
.ss-dialog-risk { margin: 0 0 18px; padding: 10px 12px; border: 0.5px solid var(--dsw-alias-state-warn-primary); border-radius: 8px; color: var(--dsw-alias-state-warn-label); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 7%, transparent); font-size: 12px; line-height: 1.6; }
.ss-dialog-actions { display: flex; align-items: center; justify-content: flex-end; gap: 8px; flex-wrap: wrap; }
.ss-dialog-state { margin: 0 0 12px; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.6; }
.ss-code-box { margin: 10px 0 14px; padding: 10px 12px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); }
.ss-code-label { margin: 0 0 3px; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
.ss-code-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.ss-code { font-family: var(--ds-font-family-code, ui-monospace, monospace); font-size: 18px; letter-spacing: .12em; font-weight: 600; }
.ss-code-hint { margin: 4px 0 0; color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 16px; }
.ss-link { color: var(--dsw-alias-brand-primary); text-decoration: none; font-size: 12px; }
.ss-log { margin: 12px 0; }
.ss-log summary { color: var(--dsw-alias-label-secondary); cursor: pointer; font-size: 12px; }
.ss-log pre { max-height: 180px; overflow: auto; margin: 6px 0 0; padding: 8px 10px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.ss-spinner { width: 12px; height: 12px; border: 2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 25%, transparent); border-top-color: var(--dsw-alias-brand-primary); border-radius: 50%; animation: ss-spin .8s linear infinite; display: inline-block; vertical-align: -1px; margin-inline-end: 6px; }
@keyframes ss-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .ss-spinner { animation: none; } }
.ss-field { display: grid; grid-template-columns: minmax(0, 1fr) minmax(180px, 280px); gap: 16px; align-items: start; padding: 12px 0; border-top: 0.5px solid var(--dsw-alias-border-l2); }
.ss-field-wide { grid-template-columns: minmax(0, 1fr); gap: 8px; }
.ss-label-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ss-field-label { font-size: 13px; line-height: 20px; font-weight: 500; }
.ss-reset { padding: 0; border: none; background: transparent; color: var(--dsw-alias-brand-primary); font: inherit; font-size: 12px; line-height: 18px; text-decoration: underline; cursor: pointer; }
.ss-reset:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; text-decoration: none; }
.ss-field-hint { margin: 2px 0 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ss-field-error { margin: 4px 0 0; color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 18px; }
.ss-control { display: flex; align-items: center; justify-content: flex-end; min-width: 0; }
.ss-input { box-sizing: border-box; width: 100%; height: 34px; padding: 0 10px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 8px; background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; line-height: 1.5; }
.ss-input::placeholder { color: var(--dsw-alias-label-tertiary); }
.ss-input:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; border-color: transparent; }
.ss-input[aria-invalid='true'] { border-color: var(--dsw-alias-state-error-primary); }
.ss-input:disabled { color: var(--dsw-alias-label-tertiary); cursor: default; }
.ss-switch { position: relative; box-sizing: border-box; width: 40px; height: 24px; padding: 0; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 999px; background: var(--dsw-alias-bg-layer-3); cursor: pointer; transition: background .15s ease; }
.ss-switch::after { position: absolute; top: 2px; left: 2px; width: 18px; height: 18px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); content: ''; transition: transform .15s ease, background .15s ease; }
.ss-switch[aria-checked='true'] { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-brand-primary); }
.ss-switch[aria-checked='true']::after { transform: translateX(16px); background: var(--dsw-alias-label-primary-foreground); }
.ss-switch:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.ss-switch:disabled { cursor: default; opacity: .6; }
.ss-map { display: flex; flex-direction: column; gap: 8px; }
.ss-map-row { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) auto; gap: 8px; align-items: center; }
.ss-map-arrow { color: var(--dsw-alias-label-tertiary); font-size: 13px; }
.ss-map-empty { margin: 0; color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ss-icon-btn { box-sizing: border-box; width: 30px; height: 30px; border: 0.5px solid var(--dsw-alias-border-l3); border-radius: 7px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 16px; line-height: 1; cursor: pointer; }
.ss-icon-btn:disabled { cursor: default; opacity: .5; }
.ss-footer { position: sticky; bottom: 12px; z-index: 3; box-sizing: border-box; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; width: min(100%, 680px); margin: 4px auto 0; padding: 10px 12px 10px 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 16px; background: var(--dsw-alias-bg-overlay); box-shadow: var(--dsw-elevation-prominent); }
.ss-footer-state { display: flex; flex-direction: column; gap: 2px; min-width: 0; font-size: 12px; line-height: 1.4; }
.ss-footer-hint { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 1.4; }
.ss-status { color: var(--dsw-alias-label-tertiary); font-size: 12px; line-height: 18px; }
.ss-status[data-tone='success'] { color: var(--dsw-alias-state-success-primary); }
.ss-status[data-tone='error'] { color: var(--dsw-alias-state-error-primary); }
.ss-actions { display: flex; align-items: center; gap: 8px; }
.ss-btn { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; height: 34px; padding: 0 14px; border-radius: 8px; font: inherit; font-size: 13px; line-height: 20px; cursor: pointer; }
.ss-btn:disabled { cursor: default; opacity: .55; }
.ss-btn-primary { border: none; background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground); }
.ss-btn-primary:not(:disabled):hover { background: var(--dsw-alias-button-primary-hover); }
.ss-btn-secondary { border: 0.5px solid var(--dsw-alias-border-l3); background: transparent; color: var(--dsw-alias-label-primary); }
.ss-btn-secondary:not(:disabled):hover { background: var(--dsw-alias-interactive-bg-hover); }
.ss-skeleton { height: 74px; border: 0.5px solid var(--dsw-alias-border-l2); border-radius: 12px; background: linear-gradient(90deg, var(--dsw-alias-bg-layer-2), var(--dsw-alias-bg-layer-1), var(--dsw-alias-bg-layer-2)); background-size: 200% 100%; animation: ss-shimmer 1.4s linear infinite; }
@keyframes ss-shimmer { to { background-position: -200% 0; } }
@media (prefers-reduced-motion: reduce) { .ss-skeleton { animation: none; } }
@media (pointer: coarse) { .ss-input { font-size: 16px; } }
@media (max-width: 720px) {
  .ss-field { grid-template-columns: minmax(0, 1fr); gap: 8px; }
  .ss-control { justify-content: flex-start; }
  .ss-footer { flex-direction: column; align-items: stretch; }
  .ss-actions { justify-content: flex-end; }
  .ss-map-row { grid-template-columns: minmax(0, 1fr) 30px; grid-template-areas: "from remove" "to remove"; align-items: start; }
  .ss-map-row > .ss-input:first-child { grid-area: from; }
  .ss-map-arrow { display: none; }
  .ss-map-row .ss-map-to { grid-area: to; }
  .ss-map-row .ss-icon-btn { grid-area: remove; }
}
`

    function clone(value) {
      if (value === undefined) return undefined
      return JSON.parse(JSON.stringify(value))
    }

    function valuesOf(snapshot) {
      const values = snapshot.value ?? {}
      const out = {}
      for (const key of Object.keys(FIELDS)) {
        out[key] = values[key] === undefined ? clone(FIELDS[key].default) : clone(values[key])
      }
      return out
    }

    function absoluteish(value) {
      return /^[A-Za-z]:[\\/]/u.test(value) || value.startsWith('/') || value.startsWith('\\')
    }

    function normalizePathish(value) {
      const text = String(value ?? '').trim().replace(/\\/gu, '/').replace(/\/+$/u, '')
      return /^[A-Za-z]:/u.test(text) ? text.toLowerCase() : text
    }

    function pathContains(parent, child) {
      const left = normalizePathish(parent)
      const right = normalizePathish(child)
      if (left === '' || right === '') return false
      return right === left || right.startsWith(`${left}/`)
    }

    function validateDraft(draft, dirty) {
      const errors = {}
      for (const key of dirty) {
        const def = FIELDS[key]
        const value = draft[key]
        if (def.type === 'number') {
          if (value === '' || !Number.isInteger(Number(value)) || Number(value) < def.min || Number(value) > def.max) {
            errors[key] = 'number'
          }
        } else if (def.type === 'map') {
          const rows = Array.isArray(value) ? value : []
          if (rows.some(row => String(row.from ?? '').trim() === '' || String(row.to ?? '').trim() === '')) {
            errors[key] = 'map'
          } else if (rows.some(row => !absoluteish(String(row.from ?? '').trim()) || !absoluteish(String(row.to ?? '').trim()))) {
            errors[key] = 'mapAbsolute'
          }
        } else if (def.required === true && String(value ?? '').trim() === '') {
          errors[key] = 'required'
        } else if (key === 'branch' && !/^[A-Za-z0-9._/-]+$/u.test(String(value ?? '').trim())) {
          errors[key] = 'branch'
        }
      }
      const session = String(draft.sessionRoot ?? '').trim()
      const repo = String(draft.repoDir ?? '').trim()
      if (session !== '' && repo !== '' && (pathContains(session, repo) || pathContains(repo, session))) {
        errors.sessionRoot = 'nesting'
        errors.repoDir = 'nesting'
      }
      return errors
    }

    function fieldLabel(t, key) {
      const keyPath = `fields.${key}`
      return t(`${keyPath}.label`)
    }

    function fieldHint(t, key) {
      return t(`fields.${key}.hint`)
    }

    function errorText(t, code) {
      return t(`errors.${code}`)
    }

    function FieldDescription({ t, name, error, id, labelAs = 'label', overridden, disabled, onReset, required }) {
      const hintId = `${id}-hint`
      const errorId = `${id}-error`
      const labelProps = { className: 'ss-field-label', id: `${id}-label` }
      if (labelAs === 'label') labelProps.htmlFor = id
      return h('div', null,
        h('div', { className: 'ss-label-row' },
          h(labelAs, labelProps, fieldLabel(t, name)),
          h('span', { className: `ss-req${required ? ' ss-req--required' : ''}` }, t(required ? 'required' : 'optional')),
          overridden
            ? h('button', {
                type: 'button',
                className: 'ss-reset',
                disabled,
                onClick: onReset,
              }, t('reset'))
            : null,
        ),
        h('p', { className: 'ss-field-hint', id: hintId }, fieldHint(t, name)),
        error ? h('p', { className: 'ss-field-error', id: errorId, role: 'alert' }, errorText(t, error)) : null,
      )
    }

    function Switch({ id, label, checked, disabled, describedBy, required, onChange }) {
      return h('button', {
        id,
        type: 'button',
        className: 'ss-switch',
        role: 'switch',
        'aria-checked': checked,
        'aria-label': label,
        'aria-describedby': describedBy,
        'aria-required': required || undefined,
        disabled,
        onClick: () => onChange(!checked),
      })
    }

    function MapField({ t, value, disabled, invalid, describedBy, labelId, onChange }) {
      const rows = Array.isArray(value) ? value : []
      const update = (index, side, next) => {
        const copy = rows.map((row, i) => i === index ? { ...row, [side]: next } : { ...row })
        onChange(copy)
      }
      return h('div', {
        className: 'ss-map',
        role: 'group',
        'aria-labelledby': labelId,
        'aria-describedby': describedBy,
      },
        rows.length === 0 ? h('p', { className: 'ss-map-empty' }, t('emptyMapping')) : null,
        rows.map((row, index) => h('div', { className: 'ss-map-row', key: index },
          h('input', {
            className: 'ss-input',
            value: row.from ?? '',
            placeholder: 'C:\\Users\\me',
            'aria-label': `${t('mapFrom')} ${index + 1}`,
            'aria-invalid': invalid ? 'true' : undefined,
            'aria-describedby': describedBy,
            disabled,
            onChange: event => update(index, 'from', event.target.value),
          }),
          h('span', { className: 'ss-map-arrow', 'aria-hidden': true }, t('mapArrow')),
          h('input', {
            className: 'ss-input ss-map-to',
            value: row.to ?? '',
            placeholder: '/Users/me/win',
            'aria-label': `${t('mapTo')} ${index + 1}`,
            'aria-invalid': invalid ? 'true' : undefined,
            'aria-describedby': describedBy,
            disabled,
            onChange: event => update(index, 'to', event.target.value),
          }),
          h('button', {
            type: 'button',
            className: 'ss-icon-btn',
            'aria-label': t('removeMapping'),
            title: t('removeMapping'),
            disabled,
            onClick: () => onChange(rows.filter((_row, i) => i !== index).map(item => ({ ...item }))),
          }, '×'),
        )),
        h('div', null,
          h('button', {
            type: 'button',
            className: 'ss-btn ss-btn-secondary',
            disabled,
            onClick: () => onChange([...rows.map(row => ({ ...row })), { from: '', to: '' }]),
          }, `+ ${t('addMapping')}`),
        ),
      )
    }

    function FieldRow({ t, name, draft, error, disabled, onEdit, overridden, onReset }) {
      const def = FIELDS[name]
      const id = `ss-${name}`
      const hintId = `${id}-hint`
      const errorId = `${id}-error`
      const describedBy = error ? `${hintId} ${errorId}` : hintId
      const required = REQUIRED_FIELDS.has(name)
      const value = draft[name]
      const wide = def.type === 'map'
      let control
      if (def.type === 'switch') {
        control = h('div', { className: 'ss-control' },
          h(Switch, {
            id,
            label: fieldLabel(t, name),
            describedBy,
            required,
            checked: value === true,
            disabled,
            onChange: next => onEdit(name, next),
          }),
        )
      } else if (def.type === 'select') {
        control = h('div', { className: 'ss-control' },
          h('select', {
            id,
            className: 'ss-input',
            value,
            disabled,
            'aria-label': fieldLabel(t, name),
            'aria-describedby': describedBy,
            'aria-required': required || undefined,
            'aria-invalid': error ? 'true' : undefined,
            onChange: event => onEdit(name, event.target.value),
          }, def.options.map(option => h('option', { key: option, value: option }, t(`options.${name}.${option}`)))),
        )
      } else if (def.type === 'number') {
        control = h('div', { className: 'ss-control' },
          h('input', {
            id,
            className: 'ss-input',
            type: 'number',
            min: def.min,
            max: def.max,
            step: 1,
            value: value === '' ? '' : value,
            disabled,
            'aria-label': fieldLabel(t, name),
            'aria-describedby': describedBy,
            'aria-required': required || undefined,
            'aria-invalid': error ? 'true' : undefined,
            onChange: event => onEdit(name, event.target.value === '' ? '' : Number(event.target.value)),
          }),
        )
      } else if (def.type === 'map') {
        control = h(MapField, {
          t,
          value,
          disabled,
          invalid: error !== undefined,
          describedBy,
          labelId: `${id}-label`,
          onChange: next => onEdit(name, next),
        })
      } else {
        control = h('div', { className: 'ss-control' },
          h('input', {
            id,
            className: 'ss-input',
            type: 'text',
            value,
            disabled,
            'aria-label': fieldLabel(t, name),
            'aria-describedby': describedBy,
            'aria-required': required || undefined,
            placeholder: name === 'remote' ? 'git@github.com:you/dsh-sessions.git' : undefined,
            'aria-invalid': error ? 'true' : undefined,
            onChange: event => onEdit(name, event.target.value),
          }),
        )
      }
      return h('div', { className: `ss-field${wide ? ' ss-field-wide' : ''}`, 'data-field': name },
        h(FieldDescription, { t, name, error, id, labelAs: wide ? 'div' : 'label', overridden, disabled, onReset, required }),
        control,
      )
    }

    function parseAutoControl(raw) {
      if (typeof raw !== 'string' || raw.trim() === '') return undefined
      try {
        const value = JSON.parse(raw)
        return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
      } catch {
        return undefined
      }
    }

    function AutoConfigCard({ t, status, disabled, dirty, onOpen }) {
      const running = status !== undefined && status.phase !== 'done' && status.phase !== 'error'
      const phase = status === undefined || typeof status.phase !== 'string' ? '' : t(`autoPhase.${status.phase}`)
      return h('section', { className: 'ss-auto' },
        h('div', { className: 'ss-auto-copy' },
          h('h4', { className: 'ss-auto-title' }, t('autoTitle')),
          h('p', { className: 'ss-auto-desc' }, t('autoShort')),
          status === undefined
            ? null
            : h('p', { className: `ss-auto-state${status.phase === 'error' ? ' ss-auto-state--error' : ''}` },
                `${phase}: ${String(status.message ?? '')}`),
          status !== undefined && status.code
            ? h('p', { className: 'ss-auto-state ss-auto-state--code' }, `${t('autoCode')}: ${status.code}`)
            : null,
        ),
        h('div', { className: 'ss-actions' },
          dirty
            ? h('span', { className: 'ss-footer-hint' }, t('autoDirty'))
            : null,
          h('button', {
            type: 'button',
            className: 'ss-btn ss-btn-secondary',
            disabled,
            onClick: onOpen,
          }, running ? t('autoView') : t('autoButton')),
        ),
      )
    }

    function AutoConfigDialog({ t, view, status, requestError, submitting, onStart, onCancel, onClose, onChoose, choiceBusy, choiceError }) {
      const [copied, setCopied] = React.useState(false)
      const [choiceStage, setChoiceStage] = React.useState('root')
      React.useEffect(() => {
        if (status !== undefined && status.phase === 'choosing-sync') setChoiceStage('root')
      }, [status?.id, status?.phase])
      const running = status !== undefined && status.phase !== 'done' && status.phase !== 'error'
      const code = status !== undefined && typeof status.code === 'string' ? status.code : undefined
      const phase = status === undefined || typeof status.phase !== 'string' ? t('autoRunning') : t(`autoPhase.${status.phase}`)
      const copyCode = () => {
        if (code === undefined || typeof navigator === 'undefined' || navigator.clipboard === undefined) return
        void navigator.clipboard.writeText(code).then(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1500)
        }).catch(() => {})
      }
      const choosing = status !== undefined && status.phase === 'choosing-sync'
      const choicePanel = choosing
        ? h('div', { className: 'ss-auto-choice' },
            h('p', { className: 'ss-dialog-intro' }, t('autoChoiceTitle')),
            h('p', { className: 'ss-dialog-note' }, t('autoChoiceDesc')),
            choiceStage === 'root'
              ? h('div', { className: 'ss-choice-cards' },
                  h('button', {
                    type: 'button',
                    className: 'ss-choice-card',
                    disabled: choiceBusy === true,
                    onClick: () => setChoiceStage('strategy'),
                  },
                    h('strong', null, t('autoChoiceNow')),
                    h('span', null, t('autoChoiceNowHint')),
                  ),
                  h('button', {
                    type: 'button',
                    className: 'ss-choice-card',
                    disabled: choiceBusy === true,
                    onClick: () => onChoose({ mode: 'later' }),
                  },
                    h('strong', null, t('autoChoiceLater')),
                    h('span', null, t('autoChoiceLaterHint')),
                  ),
                )
              : h('div', { className: 'ss-choice-cards' },
                  h('p', { className: 'ss-dialog-intro' }, t('autoStrategyTitle')),
                  h('button', {
                    type: 'button',
                    className: 'ss-choice-card',
                    disabled: choiceBusy === true,
                    onClick: () => onChoose({ mode: 'now', strategy: 'remote' }),
                  },
                    h('strong', null, t('autoStrategyRemote')),
                    h('span', null, t('autoStrategyRemoteHint')),
                  ),
                  h('button', {
                    type: 'button',
                    className: 'ss-choice-card',
                    disabled: choiceBusy === true,
                    onClick: () => onChoose({ mode: 'now', strategy: 'local' }),
                  },
                    h('strong', null, t('autoStrategyLocal')),
                    h('span', null, t('autoStrategyLocalHint')),
                  ),
                  h('button', {
                    type: 'button',
                    className: 'ss-choice-card',
                    disabled: choiceBusy === true,
                    onClick: () => onChoose({ mode: 'now', strategy: 'union' }),
                  },
                    h('strong', null, t('autoStrategyUnion')),
                    h('span', null, t('autoStrategyUnionHint')),
                  ),
                  h('button', {
                    type: 'button',
                    className: 'ss-btn ss-btn-secondary',
                    disabled: choiceBusy === true,
                    onClick: () => setChoiceStage('root'),
                  }, t('autoStrategyBack')),
                ),
            choiceError === null || choiceError === undefined
              ? null
              : h('p', { className: 'ss-dialog-risk' }, `${t('autoChoiceError')}${String(choiceError)}`),
            choiceBusy === true
              ? h('p', { className: 'ss-dialog-state' }, h('span', { className: 'ss-spinner', 'aria-hidden': 'true' }), t('autoChoiceSubmitting'))
              : null,
          )
        : null
      return h('div', { className: 'ss-modal', role: 'presentation' },
        h('div', {
          className: 'ss-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'ss-auto-title',
        },
          h('h3', { className: 'ss-dialog-title', id: 'ss-auto-title' }, t('autoTitle')),
          view === 'confirm'
            ? [
                h('p', { className: 'ss-dialog-intro', key: 'intro' }, t('autoConfirmIntro')),
                h('ol', { className: 'ss-dialog-list', key: 'steps' },
                  h('li', null, t('autoStepGh')),
                  h('li', null, t('autoStepAuth')),
                  h('li', null, t('autoStepRepo')),
                  h('li', null, t('autoStepPush')),
                ),
                h('p', { className: 'ss-dialog-risk', key: 'risk' }, t('autoRisk')),
                h('div', { className: 'ss-dialog-actions', key: 'actions' },
                  h('button', { type: 'button', className: 'ss-btn ss-btn-secondary', onClick: onCancel }, t('autoCancel')),
                  h('button', { type: 'button', className: 'ss-btn ss-btn-primary', onClick: onStart, disabled: submitting }, submitting ? t('autoRunning') : t('autoStart')),
                ),
              ]
            : [
                h('p', { className: 'ss-dialog-state', key: 'phase' },
                  running ? h('span', { className: 'ss-spinner', 'aria-hidden': 'true' }) : null,
                  `${phase}: ${status === undefined ? t('autoRunning') : String(status.message ?? '')}`,
                ),
                requestError === null ? null : h('p', { className: 'ss-dialog-risk', key: 'req-error' }, requestError),
                code === undefined
                  ? null
                  : h('div', { className: 'ss-code-box', key: 'code' },
                      h('p', { className: 'ss-code-label' }, t('autoCode')),
                      h('div', { className: 'ss-code-row' },
                        h('code', { className: 'ss-code' }, code),
                        h('button', { type: 'button', className: 'ss-btn ss-btn-secondary', onClick: copyCode }, copied ? t('autoCopied') : t('autoCopy')),
                      ),
                      h('p', { className: 'ss-code-hint' }, t('autoCodeHint')),
                    ),
                status !== undefined && typeof status.url === 'string'
                  ? h('p', { key: 'url' }, h('a', { className: 'ss-link', href: status.url, target: '_blank', rel: 'noreferrer' }, t('autoOpen')))
                  : null,
                status !== undefined && Array.isArray(status.log) && status.log.length > 0
                  ? h('details', { className: 'ss-log', key: 'log' },
                      h('summary', null, t('autoLog')),
                      h('pre', null, status.log.slice(-16).join('\n')),
                    )
                  : null,
                status !== undefined && status.phase === 'error'
                  ? h('p', { className: 'ss-dialog-risk', key: 'error' }, String(status.message ?? status.error ?? ''))
                  : null,
                choicePanel === null ? null : h('div', { key: 'choice' }, choicePanel),
                h('div', { className: 'ss-dialog-actions', key: 'actions' },
                  choosing
                    ? h('button', { type: 'button', className: 'ss-btn ss-btn-secondary', onClick: onClose, disabled: choiceBusy === true }, t('autoHide'))
                    : h('button', { type: 'button', className: 'ss-btn ss-btn-primary', onClick: onClose }, running ? t('autoHide') : t('autoClose')),
                ),
              ],
        ),
      )
    }

    function manualPhaseText(t, status) {
      if (status === undefined || status === null || typeof status.phase !== 'string') return t('manualWaiting')
      return t(`manualPhase.${status.phase}`)
    }

    function ManualSyncRow({ t, status, disabled, onStart, onView }) {
      const running = status !== undefined && status !== null && !['done', 'error'].includes(status.phase)
      return h('div', { className: 'ss-manual' },
        h('div', { className: 'ss-manual-copy' },
          h('div', { className: 'ss-manual-title' }, t('manualTitle')),
          h('p', { className: 'ss-manual-desc' }, t('manualShort')),
          status === undefined || status === null
            ? null
            : h('p', { className: `ss-manual-state${status.phase === 'error' ? ' ss-manual-state--error' : ''}` },
                `${manualPhaseText(t, status)}: ${String(status.message ?? '')}`),
        ),
        h('div', { className: 'ss-actions' },
          running
            ? h('button', { type: 'button', className: 'ss-btn ss-btn-secondary', onClick: onView }, t('manualView'))
            : h('button', { type: 'button', className: 'ss-btn ss-btn-secondary', disabled, onClick: onStart }, t('manualButton')),
        ),
      )
    }

    function ManualSyncDialog({ t, status, pollError, choices, busy, onChoice, onContinue, onCancel, onClose }) {
      const conflicts = status !== undefined && status !== null && Array.isArray(status.conflicts) ? status.conflicts : []
      const diff = status !== undefined && status !== null && status.diff !== null && typeof status.diff === 'object' ? status.diff : undefined
      const terminal = status !== undefined && status !== null && (status.phase === 'done' || status.phase === 'error')
      const defaultStrategy = status !== undefined && status !== null && typeof status.conflictStrategy === 'string' ? status.conflictStrategy : undefined
      const defaultStrategyLabel = defaultStrategy === 'remote'
        ? t('autoStrategyRemote')
        : defaultStrategy === 'local'
          ? t('autoStrategyLocal')
          : defaultStrategy === 'union'
            ? t('autoStrategyUnion')
            : t('manualDefaultSchemeUnknown')
      return h('div', { className: 'ss-modal', role: 'presentation' },
        h('div', { className: 'ss-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ss-manual-title' },
          h('h3', { className: 'ss-dialog-title', id: 'ss-manual-title' }, t('manualTitle')),
          h('p', { className: 'ss-dialog-state' },
            status !== undefined && status !== null && !terminal ? h('span', { className: 'ss-spinner', 'aria-hidden': 'true' }) : null,
            `${manualPhaseText(t, status)}${status === undefined || status === null || status.message === undefined ? '' : `: ${String(status.message)}`}`,
          ),
          pollError === null ? null : h('p', { className: 'ss-dialog-risk' }, pollError),
          diff === undefined
            ? null
            : h('div', { className: 'ss-diff' },
                h('div', { className: 'ss-diff-row' },
                  h('span', null, `${t('manualAhead')} ${String(diff.ahead ?? 0)}`),
                  h('span', null, `${t('manualBehind')} ${String(diff.behind ?? 0)}`),
                  h('span', null, `${t('manualDirty')} ${String(Array.isArray(diff.dirty) ? diff.dirty.length : 0)}`),
                ),
                h('pre', { className: 'ss-diff-stat' }, String(diff.diffStat ?? '') || t('manualClean')),
              ),
          conflicts.length === 0
            ? null
            : [
                h('p', { className: 'ss-dialog-intro', key: 'conflict-intro' }, `${t('manualConflictTitle')} — ${conflicts.length} ${t('manualConflictCount')}。${t('manualConflictHint')}`),
                h('p', { className: 'ss-dialog-note', key: 'conflict-default' },
                  `${t('manualDefaultScheme')}: ${defaultStrategyLabel} · ${t('manualDefaultSchemeHint')}`,
                ),
                ...conflicts.map((conflict, index) => h('div', { className: 'ss-conflict-card', key: `${conflict.path}-${index}` },
                  h('div', { className: 'ss-conflict-head' },
                    h('code', { className: 'ss-conflict-path' }, conflict.path),
                    h('span', { className: 'ss-conflict-size' },
                      `${String(conflict.localSize ?? 0)} B / ${String(conflict.remoteSize ?? 0)} B`),
                  ),
                  h('div', { className: 'ss-preview-grid' },
                    h('div', { className: 'ss-preview' },
                      h('p', { className: 'ss-preview-label' }, t('manualLocalSide')),
                      h('pre', null, conflict.binary ? t('manualBinary') : (conflict.localPreview || t('manualEmpty'))),
                    ),
                    h('div', { className: 'ss-preview' },
                      h('p', { className: 'ss-preview-label' }, t('manualRemoteSide')),
                      h('pre', null, conflict.binary ? t('manualBinary') : (conflict.remotePreview || t('manualEmpty'))),
                    ),
                  ),
                  h('div', { className: 'ss-choices' },
                    h('button', { type: 'button', className: 'ss-choice', 'aria-pressed': (choices[conflict.path] ?? 'both') === 'both', onClick: () => onChoice(conflict.path, 'both') }, t('manualBoth')),
                    h('button', { type: 'button', className: 'ss-choice', 'aria-pressed': choices[conflict.path] === 'local', onClick: () => onChoice(conflict.path, 'local') }, t('manualLocal')),
                    h('button', { type: 'button', className: 'ss-choice', 'aria-pressed': choices[conflict.path] === 'remote', onClick: () => onChoice(conflict.path, 'remote') }, t('manualRemote')),
                  ),
                )),
              ],
          h('div', { className: 'ss-dialog-actions' },
            conflicts.length === 0
              ? (terminal
                  ? h('button', { type: 'button', className: 'ss-btn ss-btn-primary', onClick: onClose }, t('manualClose'))
                  : h('button', { type: 'button', className: 'ss-btn ss-btn-secondary', onClick: onClose }, t('manualHide')))
              : [
                  h('button', { type: 'button', className: 'ss-btn ss-btn-secondary', disabled: busy, onClick: onCancel, key: 'cancel' }, t('manualCancel')),
                  h('button', { type: 'button', className: 'ss-btn ss-btn-primary', disabled: busy, onClick: onContinue, key: 'continue' }, t('manualContinue')),
                ],
          ),
        ),
      )
    }

    function SettingsIcon({ size = 16 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        'aria-hidden': true,
        focusable: 'false',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
      },
        h('path', { d: 'M3 6.5a5 5 0 0 1 8.5-2' }),
        h('path', { d: 'M12 2.5v3h-3' }),
        h('path', { d: 'M13 9.5a5 5 0 0 1-8.5 2' }),
        h('path', { d: 'M4 13.5v-3h3' }),
      )
    }

    function SettingsSectionPage(props) {
      return h(SettingsPage, { ...props, compact: true })
    }

    function SettingsPage(props) {
      const form = props.configForm
      const t = typeof props.t === 'function' ? props.t : fallbackT
      const [snapshot, setSnapshot] = React.useState(() => form === undefined ? { status: 'unavailable', value: undefined, user: undefined, revision: undefined, writable: false } : form.getSnapshot())
      const [draft, setDraft] = React.useState(() => valuesOf(snapshot))
      const [dirty, setDirty] = React.useState(() => new Set())
      const [errors, setErrors] = React.useState({})
      const [status, setStatus] = React.useState('idle')
      const [saving, setSaving] = React.useState(false)
      const [conflict, setConflict] = React.useState(false)
      const [autoView, setAutoView] = React.useState(null)
      const [autoId, setAutoId] = React.useState(null)
      const [autoToken, setAutoToken] = React.useState(null)
      const [autoChoiceBusy, setAutoChoiceBusy] = React.useState(false)
      const [autoChoiceError, setAutoChoiceError] = React.useState(null)
      const [autoSubmitting, setAutoSubmitting] = React.useState(false)
      const [autoRequestError, setAutoRequestError] = React.useState(null)
      const [autoPollError, setAutoPollError] = React.useState(null)
      const [autoStatus, setAutoStatus] = React.useState(null)
      const autoStartLock = React.useRef(false)
      const autoRemoteSaved = React.useRef(null)
      const [manualId, setManualId] = React.useState(null)
      const [manualToken, setManualToken] = React.useState(null)
      const [manualView, setManualView] = React.useState(null)
      const [manualStatus, setManualStatus] = React.useState(null)
      const [manualPollError, setManualPollError] = React.useState(null)
      const [manualError, setManualError] = React.useState(null)
      const [manualBusy, setManualBusy] = React.useState(false)
      const [manualChoices, setManualChoices] = React.useState({})
      const manualStartLock = React.useRef(false)
      const baseRevision = React.useRef(undefined)
      const loadedRevision = React.useRef(snapshot.status === 'ready' ? snapshot.revision : undefined)

      React.useEffect(() => {
        if (form === undefined) return undefined
        const update = () => setSnapshot(form.getSnapshot())
        update()
        return form.subscribe(update)
      }, [form])

      React.useEffect(() => {
        if (autoView === null) return undefined
        const onKey = (event) => {
          if (event.key === 'Escape' && autoView === 'confirm') setAutoView(null)
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [autoView])

      // Live auto-config progress comes from a read-only Host route, not the
      // settings document, so progress cannot collide with the loader/HMR lock.
      React.useEffect(() => {
        if (autoId === null) return undefined
        let cancelled = false
        let timer
        const poll = async () => {
          try {
            const response = await fetch(`/api/dsh-session-sync/auto-status?id=${encodeURIComponent(autoId)}`, { cache: 'no-store' })
            if (!response.ok) throw new Error(`status ${response.status}`)
            const body = await response.json()
            if (cancelled) return
            const next = body !== null && typeof body === 'object' ? body.status ?? null : null
            setAutoStatus(next)
            setAutoPollError(null)
            if (next !== null && next.phase === 'done' && typeof next.remoteToApply === 'string' && autoRemoteSaved.current !== autoId) {
              autoRemoteSaved.current = autoId
              const latest = form.getSnapshot()
              void form.mutate([{ op: 'set', path: ['remote'], value: next.remoteToApply }], latest.revision).then((ok) => {
                if (ok) {
                  setStatus('saved')
                  setDraft(valuesOf(form.getSnapshot()))
                  setDirty(new Set())
                } else {
                  setAutoRequestError(t('autoRequestFailed'))
                }
              }).catch((error) => {
                setAutoRequestError(String(error?.message ?? error))
              })
            }
            if (next !== null && (next.phase === 'done' || next.phase === 'error')) return
          } catch (error) {
            if (!cancelled) setAutoPollError(String(error?.message ?? error))
          }
          if (!cancelled) timer = setTimeout(poll, 600)
        }
        void poll()
        return () => {
          cancelled = true
          clearTimeout(timer)
        }
      }, [autoId, form])

      // A successful choice keeps the buttons busy until the Host advances the
      // phase, preventing a duplicate POST during the 600ms poll window.
      React.useEffect(() => {
        if (autoStatus !== null && autoStatus !== undefined && autoStatus.phase !== 'choosing-sync') {
          setAutoChoiceBusy(false)
          setAutoChoiceError(null)
        }
      }, [autoStatus])

      // A request survives a page reload. Resume polling its id.
      React.useEffect(() => {
        const request = parseAutoControl(snapshot.value === undefined ? undefined : snapshot.value.autoConfig)
        if (request?.action === 'start' && typeof request.id === 'string' && autoId === null) {
          setAutoId(request.id)
          setAutoToken(typeof request.token === 'string' ? request.token : null)
        }
      }, [snapshot.value, autoId])

      // Resume a manual-sync request after a page reload.
      React.useEffect(() => {
        const request = parseAutoControl(snapshot.value === undefined ? undefined : snapshot.value.manualSync)
        if (request?.action === 'start' && typeof request.id === 'string' && typeof request.token === 'string' && manualId === null) {
          setManualId(request.id)
          setManualToken(request.token)
        }
      }, [snapshot.value, manualId])

      // Progress route carries its own random token; no settings writes.
      React.useEffect(() => {
        if (manualId === null || manualToken === null) return undefined
        let cancelled = false
        let timer
        const poll = async () => {
          try {
            const response = await fetch(`/api/dsh-session-sync/manual-sync?id=${encodeURIComponent(manualId)}&token=${encodeURIComponent(manualToken)}`, { cache: 'no-store' })
            if (!response.ok) throw new Error(`status ${response.status}`)
            const body = await response.json()
            if (cancelled) return
            const next = body !== null && typeof body === 'object' ? body.status ?? null : null
            setManualStatus(next)
            setManualPollError(null)
            if (next !== null && Array.isArray(next.conflicts) && next.conflicts.length > 0) {
              setManualChoices(prev => {
                const copy = { ...prev }
                const defaultChoice = next.conflictStrategy === 'remote'
                  ? 'remote'
                  : next.conflictStrategy === 'local'
                    ? 'local'
                    : 'both'
                for (const conflict of next.conflicts) {
                  if (typeof conflict.path === 'string' && copy[conflict.path] === undefined) copy[conflict.path] = defaultChoice
                }
                return copy
              })
            }
            if (next !== null && (next.phase === 'done' || next.phase === 'error')) return
          } catch (error) {
            if (!cancelled) setManualPollError(String(error?.message ?? error))
          }
          if (!cancelled) timer = setTimeout(poll, 600)
        }
        void poll()
        return () => {
          cancelled = true
          clearTimeout(timer)
        }
      }, [manualId, manualToken])

      // Load drafts on the first ready snapshot and after a successful save.
      // A revision that arrives while the user has unsaved edits is a conflict:
      // keep the draft and make the user reload explicitly instead of losing it.
      React.useEffect(() => {
        if (snapshot.status !== 'ready' || saving) return
        if (loadedRevision.current === snapshot.revision) return
        if (loadedRevision.current !== undefined && dirty.size > 0) {
          setConflict(true)
          return
        }
        setDraft(valuesOf(snapshot))
        setDirty(new Set())
        setErrors({})
        setConflict(false)
        baseRevision.current = undefined
        loadedRevision.current = snapshot.revision
      }, [snapshot.revision, snapshot.status, saving, dirty.size])

      if (form === undefined) {
        return h('div', { className: 'ss' }, h('p', { className: 'ss-note' }, t('unavailable')))
      }

      const ready = snapshot.status === 'ready'
      const writable = snapshot.writable === true
      const disabled = !ready || !writable || saving || conflict
      const setField = (name, value) => {
        if (conflict) return
        if (dirty.size === 0) baseRevision.current = snapshot.revision
        setDraft(prev => ({ ...prev, [name]: value }))
        setDirty(prev => {
          const next = new Set(prev)
          next.add(name)
          return next
        })
        setErrors(prev => {
          const clear = name === 'sessionRoot' || name === 'repoDir' ? ['sessionRoot', 'repoDir'] : [name]
          if (clear.every(key => prev[key] === undefined)) return prev
          const next = { ...prev }
          for (const key of clear) delete next[key]
          return next
        })
        setStatus('idle')
        if (name === 'ignoreArchived') void applyLiveField('ignoreArchived', value === true)
        else if (name === 'conflictStrategy') void applyLiveField('conflictStrategy', value)
      }
      const reloadHost = () => {
        const latest = form.getSnapshot()
        setSnapshot(latest)
        setDraft(valuesOf(latest))
        setDirty(new Set())
        setErrors({})
        setConflict(false)
        setStatus('idle')
        baseRevision.current = undefined
        loadedRevision.current = latest.revision
      }
      const resetField = async (name) => {
        if (!writable || saving || conflict || typeof form.unset !== 'function') return
        setSaving(true)
        setStatus('saving')
        try {
          const ok = await form.unset(name)
          const latest = form.getSnapshot()
          setSnapshot(latest)
          if (ok) {
            const latestValues = valuesOf(latest)
            setDraft(prev => ({ ...prev, [name]: latestValues[name] }))
            setDirty(prev => {
              const next = new Set(prev)
              next.delete(name)
              return next
            })
            setErrors(prev => {
              const next = { ...prev }
              delete next[name]
              delete next._form
              return next
            })
            baseRevision.current = dirty.size <= 1 ? undefined : latest.revision
            loadedRevision.current = latest.revision
            setStatus(dirty.size <= 1 ? 'saved' : 'idle')
          } else {
            setStatus('refused')
          }
        } catch (error) {
          setStatus('failed')
          setErrors({ _form: String(error?.message ?? error) })
        } finally {
          setSaving(false)
        }
      }
      const discard = () => {
        setDraft(valuesOf(snapshot))
        setDirty(new Set())
        setErrors({})
        setConflict(false)
        setStatus('idle')
        baseRevision.current = undefined
        loadedRevision.current = snapshot.revision
      }
      const save = async () => {
        if (!writable || saving || conflict || dirty.size === 0) return
        const nextErrors = validateDraft(draft, dirty)
        if (Object.keys(nextErrors).length > 0) {
          setErrors(nextErrors)
          setStatus('refused')
          const first = Object.keys(nextErrors)[0]
          if (first !== undefined && first !== '_form' && typeof document !== 'undefined') {
            document.getElementById(`ss-${first}`)?.focus()
          }
          return
        }
        const ops = []
        for (const key of dirty) {
          const def = FIELDS[key]
          let value = draft[key]
          if (def.type === 'number') value = Number(value)
          else if (def.type === 'map') value = (Array.isArray(value) ? value : []).map(row => ({ from: String(row.from ?? '').trim(), to: String(row.to ?? '').trim() }))
          else if (def.type === 'switch') value = value === true
          else value = String(value ?? '').trim()
          ops.push({ op: 'set', path: [key], value })
        }
        setSaving(true)
        setStatus('saving')
        try {
          const ok = await form.mutate(ops, baseRevision.current ?? snapshot.revision)
          const latest = form.getSnapshot()
          setSnapshot(latest)
          if (ok) {
            setDraft(valuesOf(latest))
            setDirty(new Set())
            setErrors({})
            setConflict(false)
            baseRevision.current = undefined
            loadedRevision.current = latest.revision
            setStatus('saved')
          } else {
            // Host refused: keep the draft so the user can correct it. A changed
            // revision is surfaced as a conflict by the effect above.
            setStatus('refused')
          }
        } catch (error) {
          setStatus('failed')
          setErrors({ _form: String(error?.message ?? error) })
        } finally {
          setSaving(false)
        }
      }

      const applyLiveField = async (name, value) => {
        if (!writable || saving || conflict) return
        setSaving(true)
        setStatus('saving')
        try {
          const latest = form.getSnapshot()
          const ok = await form.mutate([{ op: 'set', path: [name], value }], latest.revision)
          const after = form.getSnapshot()
          setSnapshot(after)
          const values = valuesOf(after)
          if (ok) {
            const remaining = new Set(dirty)
            remaining.delete(name)
            setDraft(prev => ({ ...prev, [name]: values[name] }))
            setDirty(remaining)
            setErrors(prev => {
              const copy = { ...prev }
              delete copy[name]
              delete copy._form
              return copy
            })
            baseRevision.current = remaining.size === 0 ? undefined : after.revision
            loadedRevision.current = after.revision
            setStatus('saved')
          } else {
            setStatus('refused')
          }
        } catch (error) {
          setStatus('failed')
          setErrors(prev => ({ ...prev, _form: String(error?.message ?? error) }))
        } finally {
          setSaving(false)
        }
      }

      const autoRunning = autoStatus !== null && autoStatus !== undefined && autoStatus.phase !== 'done' && autoStatus.phase !== 'error'
      const autoDisabled = !ready || !writable || saving || autoSubmitting || (dirty.size > 0 && !autoRunning)
      const openAuto = () => {
        if (autoDisabled && !autoRunning) return
        setAutoRequestError(null)
        if (autoRunning) {
          setAutoId(autoStatus.id)
          setAutoView('progress')
        } else {
          setAutoId(null)
          setAutoView('confirm')
        }
      }
      const startAuto = async () => {
        if (autoStartLock.current || !writable || dirty.size > 0) return
        autoStartLock.current = true
        const id = `ac-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        const token = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
        setAutoSubmitting(true)
        setAutoId(id)
        setAutoToken(token)
        setAutoView('progress')
        setAutoRequestError(null)
        setAutoPollError(null)
        setAutoChoiceError(null)
        setAutoStatus(null)
        autoRemoteSaved.current = null
        try {
          const ok = await form.mutate([{ op: 'set', path: ['autoConfig'], value: JSON.stringify({ id, action: 'start', token }) }], snapshot.revision)
          if (!ok) setAutoRequestError(t('autoRequestFailed'))
        } catch (error) {
          setAutoRequestError(String(error?.message ?? error))
        } finally {
          autoStartLock.current = false
          setAutoSubmitting(false)
        }
      }
      const chooseAuto = async (choice) => {
        if (autoId === null || autoToken === null) {
          setAutoChoiceError(t('autoRequestFailed'))
          return
        }
        setAutoChoiceBusy(true)
        setAutoChoiceError(null)
        try {
          const response = await fetch(`/api/dsh-session-sync/auto-config?id=${encodeURIComponent(autoId)}&token=${encodeURIComponent(autoToken)}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(choice.mode === 'later'
              ? { action: 'choose', mode: 'later' }
              : { action: 'choose', mode: 'now', strategy: choice.strategy }),
          })
          if (!response.ok) throw new Error(`choice failed: ${response.status}`)
        } catch (error) {
          setAutoChoiceError(String(error?.message ?? error))
          setAutoChoiceBusy(false)
        }
      }
      const closeAuto = () => {
        setAutoView(null)
        if (autoStatus !== null && autoStatus.id === autoId && autoStatus.phase === 'done') {
          void form.unset('autoConfig')
          reloadHost()
        }
        setAutoId(null)
        setAutoToken(null)
        setAutoStatus(null)
        setAutoPollError(null)
        setAutoChoiceError(null)
        setAutoChoiceBusy(false)
      }
      const autoDialogStatus = autoStatus === null || autoStatus === undefined || autoId === null || autoStatus.id === autoId ? autoStatus : undefined
      const manualRunning = manualStatus !== null && !['done', 'error'].includes(manualStatus.phase)
      const manualDisabled = !ready || !writable || saving || dirty.size > 0 || autoRunning || manualRunning || manualBusy || (manualId !== null && manualStatus === null)
      const openManual = () => setManualView('progress')
      const clearManualRequest = () => {
        void form.unset('manualSync')
        setManualId(null)
        setManualToken(null)
        setManualStatus(null)
        setManualChoices({})
        setManualPollError(null)
        setManualError(null)
      }
      const startManualSync = async () => {
        if (manualStartLock.current || !writable || saving || dirty.size > 0 || manualRunning) return
        manualStartLock.current = true
        const id = `ms-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        const token = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
        setManualBusy(true)
        setManualError(null)
        setManualPollError(null)
        try {
          const ok = await form.mutate([{ op: 'set', path: ['manualSync'], value: JSON.stringify({ action: 'start', id, token }) }], snapshot.revision)
          if (!ok) {
            setManualError(t('manualStartFailed'))
            setManualView('progress')
          } else {
            setManualId(id)
            setManualToken(token)
            setManualStatus(null)
            setManualChoices({})
            setManualView('progress')
          }
        } catch (error) {
          setManualError(String(error?.message ?? error))
          setManualView('progress')
        } finally {
          manualStartLock.current = false
          setManualBusy(false)
        }
      }
      const resolveManualSync = async () => {
        if (manualId === null || manualToken === null || manualStatus === null || !Array.isArray(manualStatus.conflicts) || manualStatus.conflicts.length === 0) return
        const decisions = manualStatus.conflicts.map(conflict => ({
          localRel: conflict.path,
          forkRel: conflict.forkPath,
          choice: manualChoices[conflict.path] ?? 'both',
        }))
        setManualBusy(true)
        setManualError(null)
        try {
          const response = await fetch(`/api/dsh-session-sync/manual-sync?id=${encodeURIComponent(manualId)}&token=${encodeURIComponent(manualToken)}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'resolve', decisions }),
          })
          if (!response.ok) throw new Error(`resolve failed: ${response.status}`)
        } catch (error) {
          setManualError(String(error?.message ?? error))
        } finally {
          setManualBusy(false)
        }
      }
      const cancelManualSync = async () => {
        if (manualId === null || manualToken === null) return
        setManualBusy(true)
        try {
          await fetch(`/api/dsh-session-sync/manual-sync?id=${encodeURIComponent(manualId)}&token=${encodeURIComponent(manualToken)}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ action: 'cancel' }),
          })
        } catch (error) {
          setManualError(String(error?.message ?? error))
        } finally {
          setManualBusy(false)
          setManualView(null)
          clearManualRequest()
        }
      }
      const closeManualSync = () => {
        setManualView(null)
        if (manualStatus !== null && (manualStatus.phase === 'done' || manualStatus.phase === 'error')) {
          clearManualRequest()
          reloadHost()
        }
      }

      const overridden = new Set(snapshot.user !== null && typeof snapshot.user === 'object' && !Array.isArray(snapshot.user) ? Object.keys(snapshot.user) : [])
      const warnings = []
      if (String(draft.backend ?? '') === 'encrypted'
        && (String(draft.ageRecipient ?? '').trim() === '' || String(draft.ageIdentity ?? '').trim() === '')) {
        warnings.push(t('warnEncryption'))
      }
      if (String(draft.remote ?? '').trim() === ''
        && (draft.autoPushOnTurnEnd === true || Number(draft.pullIntervalMinutes ?? 0) > 0)) {
        warnings.push(t('warnRemoteAuto'))
      }
      const statusTone = status === 'saved' ? 'success' : (conflict || status === 'refused' || status === 'failed' ? 'error' : undefined)
      const statusText = conflict ? t('conflict')
        : status === 'saving' ? t('saving')
          : status === 'saved' ? t('saved')
            : status === 'refused' ? t('refused')
              : status === 'failed' ? `${t('failed')}${errors._form ?? ''}`
                : dirty.size > 0 ? `${dirty.size} ${t('dirty')}` : t('clean')
      const liveMode = status === 'saving' || status === 'saved' || status === 'refused' || status === 'failed' || conflict ? 'polite' : 'off'

      return h('div', { className: `ss${props.compact === true ? ' ss-compact' : ''}` },
        h('style', null, CSS),
        h('header', { className: 'ss-head' },
          h('h3', { className: 'ss-title' }, t('title')),
          h('p', { className: 'ss-sub' }, t('subtitle')),
        ),
        h('p', { className: 'ss-note' }, t('note')),
        h('p', { className: 'ss-note' }, t('fixedNote')),
        conflict
          ? h('div', { className: 'ss-note ss-warn ss-conflict' },
              h('span', null, t('conflict')),
              h('button', { type: 'button', className: 'ss-btn ss-btn-secondary', onClick: reloadHost }, t('reload')),
            )
          : null,
        warnings.map((warning, index) => h('p', { className: 'ss-note ss-warn', key: index }, warning)),
        ready
          ? h(AutoConfigCard, {
              t,
              status: autoStatus ?? undefined,
              disabled: autoDisabled,
              dirty: dirty.size > 0,
              onOpen: openAuto,
            })
          : null,
        ready ? h('p', { className: 'ss-legend' }, t('badgeNote')) : null,
        snapshot.status === 'loading'
          ? [
              h('p', { className: 'ss-note', 'aria-busy': 'true', key: 'loading' }, t('loading')),
              ...[0, 1, 2].map(index => h('div', { className: 'ss-skeleton', key: index })),
            ]
          : snapshot.status === 'unavailable'
            ? h('p', { className: 'ss-note ss-warn' }, t('unavailable'))
            : !writable
              ? h('p', { className: 'ss-note ss-warn' }, t('readonly'))
              : null,
        ready
          ? GROUPS.map(group => h('section', { className: 'ss-group', key: group.id, 'data-group': group.id },
              h('div', { className: 'ss-group-head' },
                h('h4', { className: 'ss-group-title' }, t(`group.${group.id}.title`)),
                group.advanced ? h('span', { className: 'ss-badge' }, t('advanced')) : null,
              ),
              h('p', { className: 'ss-group-desc' }, t(`group.${group.id}.hint`)),
              group.fields.map(name => h(FieldRow, {
                key: name,
                t,
                name,
                draft,
                error: errors[name],
                disabled,
                onEdit: setField,
                overridden: overridden.has(name),
                onReset: () => resetField(name),
              })),
              group.id === 'automation'
                ? h(ManualSyncRow, {
                    key: 'manual-sync-row',
                    t,
                    status: manualStatus ?? undefined,
                    disabled: manualDisabled,
                    onStart: startManualSync,
                    onView: openManual,
                  })
                : null,
            ))
          : null,
        ready ? h('div', { className: 'ss-footer' },
          h('div', { className: 'ss-footer-state' },
            h('span', { className: 'ss-status', 'data-tone': statusTone, role: 'status', 'aria-live': liveMode }, statusText),
            h('span', { className: 'ss-footer-hint' }, t('footerHint')),
          ),
          h('div', { className: 'ss-actions' },
            h('button', { type: 'button', className: 'ss-btn ss-btn-secondary', disabled: dirty.size === 0 || saving, onClick: discard }, t('discard')),
            h('button', { type: 'button', className: 'ss-btn ss-btn-primary', disabled: dirty.size === 0 || !writable || saving, onClick: save }, saving ? t('saving') : t('save')),
          ),
        ) : null,
        autoView === null
          ? null
          : h(AutoConfigDialog, {
              t,
              view: autoView,
              status: autoDialogStatus ?? undefined,
              requestError: autoRequestError ?? autoPollError,
              submitting: autoSubmitting,
              onStart: startAuto,
              onCancel: () => setAutoView(null),
              onClose: closeAuto,
              onChoose: chooseAuto,
              choiceBusy: autoChoiceBusy,
              choiceError: autoChoiceError,
            }),
        manualView === null
          ? null
          : h(ManualSyncDialog, {
              t,
              status: manualStatus ?? undefined,
              pollError: manualPollError ?? manualError,
              choices: manualChoices,
              busy: manualBusy,
              onChoice: (path, choice) => setManualChoices(prev => ({ ...prev, [path]: choice })),
              onContinue: resolveManualSync,
              onCancel: cancelManualSync,
              onClose: closeManualSync,
            }),
      )
    }

    return {
      inject: ['slots', 'configForms', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: DICT.zh, en: DICT.en }))
        const tr = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : fallbackT

        // Settings → left navigation: one page under settings.section. The
        // settings shell owns the modal/nav; this page only supplies content.
        ctx.slots.inject('settings.section', () => {
          const form = ctx.configForms.get('session-sync')
          return ctx.slots.register({
            name: 'settings.section',
            id: 'session-sync',
            order: 25,
            label: () => tr('navLabel'),
            locale: NS,
            inject: () => ({ configForm: form }),
          }, SettingsSectionPage)
        })
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'session-sync',
          order: 25,
        }, SettingsIcon))

        // Plugins → Installed → Session Sync: the bundle page also exposes the
        // same form, so the page is reachable from both management surfaces.
        ctx.slots.inject('plugins.bundle.config', () => {
          const form = ctx.configForms.get('session-sync')
          return ctx.slots.register({
            name: 'plugins.bundle.config',
            key: '@zenux/dsh-session-sync',
            locale: NS,
            inject: () => ({ configForm: form }),
          }, SettingsPage)
        })
      },
    }
  },
})
