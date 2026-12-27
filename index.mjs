// index.mjs — dsh-session-sync 插件入口（唯一 host 面文件）。
//
// 功能：把 DSH 会话存储目录（默认 $DSH_HOME/sessions）作为不透明字节镜像进
// 一个专用 git 工作树并同步到自定义 remote：
// - 默认 git 后端（ctx.subprocess 跑 git；动词白名单 + 绝不强推）；backend 词汇
//   预留端到端加密后端（age/GPG 类），密钥不入仓库（当前配置即响亮失败）。
// - /sync 命令（status|pull|push|diff|log|help；pull/push 走确认门）与
//   sync_pull / sync_push / sync_status 模型工具（操作走审批，轮次内可用）。
// - 冲突裁决：会话日志 append-only —— 双边纯追加/真实分歧一律"本地保留 +
//   远端留存 fork 文件"，绝不静默覆盖（lib/merge.mjs 语义 + 测试）。
// - 自动模式：autoPullOnStart / autoPushOnTurnEnd（turn/end 会话事件）/
//   pullIntervalMinutes（周期拉取；定时与事件全部走 ctx.effect 可逆）。
// - 同步元数据（设备 id、最近推/拉、最近错误）存 ctx.storageDomain 领域
//   'session-sync'。
//
// 只消费公开服务：sessions / commands / storageDomain / subprocess（inject
// 声明），tools 经 ctx.inject 可选注册；userQuestions / approval 可选查找
// （缺失 = 失败关闭）。lib/ 零 DSH 依赖，服务只在边界接线。

import { createHash, randomUUID } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import path from 'node:path'
import Schema from '@deepseek-ai/schemastery'
import { KNOWN_SESSION_EVENT_TYPES, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  BACKENDS,
  COMMAND_NAME,
  CONFIRM_CHANNELS,
  CONFLICT_STRATEGIES,
  DEFAULTS,
  LIMITS,
  PLUGIN_NAME,
  SESSION_EVENTS,
  STATE_KEY,
  TOOL_PULL,
  TOOL_PUSH,
  TOOL_STATUS,
} from './lib/constants.mjs'
import {
  badConfig,
  backendUnsupported,
  messageOf,
  registryUnavailable,
} from './lib/errors.mjs'
import {
  archivedPathMatcher,
  assertNestingSafe,
  resolveRepoDir,
  resolveSessionRoot,
  sessionIdOfForkPath,
} from './lib/paths.mjs'
import { GitBackend } from './lib/git.mjs'
import { SyncEngine } from './lib/engine.mjs'
import { EncryptedBackend, encryptTree, decryptTree, mergeTrees } from './lib/encrypted.mjs'
import { selectEncryptionMode } from './lib/backend.mjs'
import { detectAge, ageEncrypt, ageDecrypt } from './lib/age.mjs'
import { collectStatus } from './lib/status.mjs'
import { renderDiff, renderPull, renderPush, renderStatus, errorValue } from './lib/render.mjs'
import { confirmSync, hasOpenTurn, makeEventGate, maybeAppendSessionEvent, openTurnFromProjection } from './lib/gate.mjs'
import { sessionSyncDomainSpec } from './lib/domain.mjs'
import { waitForSessionDurability } from './lib/durability.mjs'
import {
  matchCwdMap,
  normalizeCwdMap,
  projectCwd,
  projectKey,
  projectedRelOf,
} from './lib/cwdmap.mjs'
import {
  canonicalizeProjectedFile,
  planRestoreFile,
  readProjectionState,
} from './lib/projection.mjs'
import { readSessionHeader } from './lib/sessionlog.mjs'
import { parseAutoConfig, runAutoConfigure } from './lib/autoconfig.mjs'
import { redactText } from './lib/sanitize.mjs'
import { runManualSync } from './lib/manual-sync.mjs'

export const name = PLUGIN_NAME

/** 必需服务：缺失即加载失败（响亮）。 */
export const inject = ['sessions', 'commands', 'storageDomain', 'subprocess']

/**
 * Schemastery `.volatile()` 配置引用在运行期的共享标记（cosmokit 的
 * `Symbol.for('cosmokit.volatile.write')`）。这里不 import cosmokit：插件
 * 只需要识别“这个字段是活引用”，读到当前快照即可。
 */
const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

/** @param {unknown} value @returns {boolean} */
function isConfigRef(value) {
  return value !== null && typeof value === 'object' && VOLATILE_WRITE in value
}

/**
 * 把 Loader 传入的 Config（可能是 volatile 引用）展开为 plain 对象。
 * 设置页写入的 live 字段通过引用更新，每次操作前重新展开就能拿到最新值。
 * @param {object} [config] - Loader 传入的 Config。
 * @returns {object} 未包装的配置快照。
 */
export function readConfig(config = {}) {
  const out = {}
  for (const [key, value] of Object.entries(config)) {
    out[key] = isConfigRef(value) ? value.get() : value
  }
  return out
}

/**
 * 宿主 append 是否盖章 ignorable 信封（运行时能力探测）。
 *
 * 0.3 起 `@deepseek-ai/dsh-session` 不再提供默认 `SessionStore` 导出；store
 * 拆到 `@deepseek-ai/dsh-session-store` 且 create()/append() 形状变化，旧的
 * detached-context 探测无法跨版本安全复制。这里关闭可选的 ignorable 通道；
 * `KNOWN_SESSION_EVENT_TYPES` 收录了事件类型时门仍会自动打开。sync/* 在 0.3
 * 上不在已知集合里，因此仍是「跳过 append」而不是让会话加载失败。
 * @returns {boolean} 宿主支持 ignorable 信封（0.3 上恒为 false）。
 */
export function probeIgnorableAppend() {
  return false
}

/**
 * 插件配置（Schemastery，全部可 cordis.yml 覆盖；无硬编码 tunable）。
 * @typedef {object} Config
 * @property {boolean} [enabled] 整体开关；false 时不注册任何东西。
 * @property {string} [backend] 同步后端词汇；只有 'git' 实现，其余（加密后端）预留并响亮失败。
 * @property {string} [sessionRoot] 会话存储根；空 = $DSH_HOME/sessions（两者皆缺响亮失败）。
 * @property {string} [repoDir] 同步 git 工作树根；空 = $DSH_HOME/dsh-session-sync/repo。
 * @property {string} [remote] 远端地址（自定义 remote；pull/push 前必须非空，status/diff 不需要）。
 * @property {string} [branch] 远端分支名（默认 main）。
 * @property {string} [gitBin] git 可执行路径（默认 'git'）。
 * @property {string} [ageBin] age 可执行路径（默认 'age'；backend: encrypted 时探测，缺失降级明文）。
 * @property {string} [ageRecipient] age 收件人（公钥/身份串；空 = 无法加密，降级明文）。
 * @property {string} [ageIdentity] age 身份文件路径（无口令私钥；空 = 无法解密，降级明文）。
 * @property {boolean} [autoPullOnStart] 挂载时自动拉取一次（配置即授权，不再确认）。
 * @property {boolean} [autoPushOnTurnEnd] 每个 turn/end 后自动推送（配置即授权）。
 * @property {number} [durabilityTimeoutMs] 自动推送前等该会话落盘的上限 ms（宿主 JSONL 有 200ms 批量写窗；0 = 不等待，超时只记日志并继续）。
 * @property {number} [pullIntervalMinutes] 周期自动拉取间隔分钟（0 = 关闭）。
 * @property {'auto'|'userQuestions'|'approval'} [confirmVia] 确认通道（auto 优先 userQuestions）。
 * @property {ReadonlyArray<{from: string, to: string}>} [cwdMap] 恢复期 cwd 投影表（最长前缀优先；未命中的跨平台 cwd 归一到 sessionRoot/--unmapped--）。
 * @property {boolean} [followSessionSymlinks] 镜像时是否跟随 realpath 仍在 sessionRoot 内的符号链接（默认 false）。
 * @property {boolean} [ignoreArchived] 忽略已归档会话：不镜像/恢复/推送它们的字节（默认 false）。
 * @property {'remote'|'local'|'union'} [conflictStrategy] 手动同步冲突默认方案（云端优先/本地优先/自动取并集；默认 union）。
 * @property {number} [graceMs] git 子进程终止宽限（ms）。
 * @property {number} [commandTimeoutMs] 单条 git 命令超时（ms）。
 * @property {number} [maxOutputBytes] git 输出单流收集上限（字节）。
 * @property {string} [commitName] 插件提交者名。
 * @property {string} [commitEmail] 插件提交者邮箱。
 * @property {boolean} [registerCommand] 注册 /sync 命令。
 * @property {boolean} [registerTools] tools 服务存在时注册 sync_* 工具。
 * @property {string} [autoConfig] 内部一键配置请求（JSON）；进度由只读 HTTP 路由轮询，不是用户调优项。
 * @property {string} [manualSync] 内部手动同步请求（JSON）；进度同样由只读 HTTP 路由轮询。
 */
// Service Definition — Config: the plugin's public configuration contract
// (Schemastery schema), validated loudly at load by resolveConfig.
export const Config = Schema.object({
  // 总开关保持普通字段：设置页不暴露它，避免用户从设置页把整页功能关掉。
  enabled: Schema.boolean().default(DEFAULTS.ENABLED),
  // 以下 live 字段用 .volatile()：设置页（dsh-settings Volatile form）可直接
  // 编辑并在下一次同步操作时重建引擎，无需重载插件。插件在 apply 内保存
  // Config 引用，每次操作前 readConfig() 展开最新值。
  backend: Schema.union(Object.values(BACKENDS)).default(DEFAULTS.BACKEND).volatile(),
  sessionRoot: Schema.string().default(DEFAULTS.SESSION_ROOT).volatile(),
  repoDir: Schema.string().default(DEFAULTS.REPO_DIR).volatile(),
  remote: Schema.string().default(DEFAULTS.REMOTE).volatile(),
  branch: Schema.string().default(DEFAULTS.BRANCH).volatile(),
  gitBin: Schema.string().default(DEFAULTS.GIT_BIN).volatile(),
  ageBin: Schema.string().default(DEFAULTS.AGE_BIN).volatile(),
  ageRecipient: Schema.string().default(DEFAULTS.AGE_RECIPIENT).volatile(),
  ageIdentity: Schema.string().default(DEFAULTS.AGE_IDENTITY).volatile(),
  autoPullOnStart: Schema.boolean().default(DEFAULTS.AUTO_PULL_ON_START).volatile(),
  autoPushOnTurnEnd: Schema.boolean().default(DEFAULTS.AUTO_PUSH_ON_TURN_END).volatile(),
  durabilityTimeoutMs: Schema.number().default(DEFAULTS.DURABILITY_TIMEOUT_MS).volatile(),
  pullIntervalMinutes: Schema.number().default(DEFAULTS.PULL_INTERVAL_MINUTES).volatile(),
  conflictStrategy: Schema.union(Object.values(CONFLICT_STRATEGIES)).default(DEFAULTS.CONFLICT_STRATEGY).volatile(),
  confirmVia: Schema.union(Object.values(CONFIRM_CHANNELS)).default(DEFAULTS.CONFIRM_VIA).volatile(),
  cwdMap: Schema.array(Schema.object({
    from: Schema.string().required(),
    to: Schema.string().required(),
  })).default([...DEFAULTS.CWD_MAP]).volatile(),
  followSessionSymlinks: Schema.boolean().default(DEFAULTS.FOLLOW_SESSION_SYMLINKS).volatile(),
  // Archived sessions stay in the live store and in an already-synced mirror,
  // but their bytes are not mirrored/restored/pushed while this is on.
  ignoreArchived: Schema.boolean().default(DEFAULTS.IGNORE_ARCHIVED).volatile(),
  graceMs: Schema.number().default(DEFAULTS.GRACE_MS).volatile(),
  commandTimeoutMs: Schema.number().default(DEFAULTS.COMMAND_TIMEOUT_MS).volatile(),
  maxOutputBytes: Schema.number().default(DEFAULTS.MAX_OUTPUT_BYTES).volatile(),
  commitName: Schema.string().default(DEFAULTS.COMMIT_NAME).volatile(),
  commitEmail: Schema.string().default(DEFAULTS.COMMIT_EMAIL).volatile(),
  // Internal transport for the one-click GitHub setup dialog; the settings page
  // never renders it. The client writes {action:'start',id}; progress is served
  // from a read-only Host route, not written back into this field.
  autoConfig: Schema.string().default(DEFAULTS.AUTO_CONFIG).volatile(),
  // Internal request channel for the manual-sync dialog. Progress is served on
  // a read-only HTTP route; this field only carries {action,id,token}.
  manualSync: Schema.string().default(DEFAULTS.MANUAL_SYNC).volatile(),
  // 注册面开关保持普通字段：它们决定 apply 时是否挂载命令/工具，不提供 live 切换。
  registerCommand: Schema.boolean().default(DEFAULTS.REGISTER_COMMAND),
  registerTools: Schema.boolean().default(DEFAULTS.REGISTER_TOOLS),
})

/**
 * 显式补齐默认 + 加载期校验（非法配置响亮失败）。
 * @param {Partial<Config>|undefined} config - cordis loader 传入的配置（可含 volatile 引用）。
 * @returns {Required<Config>} 校验后的 plain 配置。
 */
export function resolveConfig(config = {}) {
  const source = readConfig(config)
  const resolved = {
    enabled: source.enabled ?? DEFAULTS.ENABLED,
    backend: source.backend ?? DEFAULTS.BACKEND,
    sessionRoot: source.sessionRoot ?? DEFAULTS.SESSION_ROOT,
    repoDir: source.repoDir ?? DEFAULTS.REPO_DIR,
    remote: source.remote ?? DEFAULTS.REMOTE,
    branch: source.branch ?? DEFAULTS.BRANCH,
    gitBin: source.gitBin ?? DEFAULTS.GIT_BIN,
    ageBin: source.ageBin ?? DEFAULTS.AGE_BIN,
    ageRecipient: source.ageRecipient ?? DEFAULTS.AGE_RECIPIENT,
    ageIdentity: source.ageIdentity ?? DEFAULTS.AGE_IDENTITY,
    autoPullOnStart: source.autoPullOnStart ?? DEFAULTS.AUTO_PULL_ON_START,
    autoPushOnTurnEnd: source.autoPushOnTurnEnd ?? DEFAULTS.AUTO_PUSH_ON_TURN_END,
    durabilityTimeoutMs: source.durabilityTimeoutMs ?? DEFAULTS.DURABILITY_TIMEOUT_MS,
    pullIntervalMinutes: source.pullIntervalMinutes ?? DEFAULTS.PULL_INTERVAL_MINUTES,
    conflictStrategy: source.conflictStrategy ?? DEFAULTS.CONFLICT_STRATEGY,
    confirmVia: source.confirmVia ?? DEFAULTS.CONFIRM_VIA,
    cwdMap: normalizeCwdMap(source.cwdMap ?? DEFAULTS.CWD_MAP),
    followSessionSymlinks: source.followSessionSymlinks ?? DEFAULTS.FOLLOW_SESSION_SYMLINKS,
    ignoreArchived: source.ignoreArchived ?? DEFAULTS.IGNORE_ARCHIVED,
    graceMs: source.graceMs ?? DEFAULTS.GRACE_MS,
    commandTimeoutMs: source.commandTimeoutMs ?? DEFAULTS.COMMAND_TIMEOUT_MS,
    maxOutputBytes: source.maxOutputBytes ?? DEFAULTS.MAX_OUTPUT_BYTES,
    commitName: source.commitName ?? DEFAULTS.COMMIT_NAME,
    commitEmail: source.commitEmail ?? DEFAULTS.COMMIT_EMAIL,
    autoConfig: source.autoConfig ?? DEFAULTS.AUTO_CONFIG,
    manualSync: source.manualSync ?? DEFAULTS.MANUAL_SYNC,
    registerCommand: source.registerCommand ?? DEFAULTS.REGISTER_COMMAND,
    registerTools: source.registerTools ?? DEFAULTS.REGISTER_TOOLS,
  }
  if (resolved.enabled === false) return resolved
  if (!Object.values(BACKENDS).includes(/** @type {any} */ (resolved.backend))) {
    throw backendUnsupported(/** @type {any} */ (resolved.backend))
  }
  if (!Object.values(CONFIRM_CHANNELS).includes(resolved.confirmVia)) {
    throw badConfig(`confirmVia ${JSON.stringify(resolved.confirmVia)} must be one of auto|userQuestions|approval`)
  }
  if (typeof resolved.gitBin !== 'string' || resolved.gitBin.length === 0) {
    throw badConfig('gitBin must be a non-empty string')
  }
  if (typeof resolved.ageBin !== 'string' || resolved.ageBin.length === 0) {
    throw badConfig('ageBin must be a non-empty string')
  }
  if (typeof resolved.ageRecipient !== 'string') {
    throw badConfig('ageRecipient must be a string')
  }
  if (typeof resolved.ageIdentity !== 'string') {
    throw badConfig('ageIdentity must be a string')
  }
  if (typeof resolved.branch !== 'string' || resolved.branch.length === 0 || !/^[A-Za-z0-9._/-]+$/u.test(resolved.branch)) {
    throw badConfig('branch must be a non-empty ref-safe string')
  }
  if (!Number.isFinite(resolved.graceMs) || resolved.graceMs < LIMITS.MIN_GRACE_MS || resolved.graceMs > LIMITS.MAX_GRACE_MS) {
    throw badConfig(`graceMs must be an integer in [${LIMITS.MIN_GRACE_MS}, ${LIMITS.MAX_GRACE_MS}]`)
  }
  if (!Number.isFinite(resolved.commandTimeoutMs) || resolved.commandTimeoutMs < LIMITS.MIN_COMMAND_TIMEOUT_MS || resolved.commandTimeoutMs > LIMITS.MAX_COMMAND_TIMEOUT_MS) {
    throw badConfig(`commandTimeoutMs must be an integer in [${LIMITS.MIN_COMMAND_TIMEOUT_MS}, ${LIMITS.MAX_COMMAND_TIMEOUT_MS}]`)
  }
  if (!Number.isFinite(resolved.maxOutputBytes) || resolved.maxOutputBytes < LIMITS.MIN_MAX_OUTPUT_BYTES || resolved.maxOutputBytes > LIMITS.MAX_MAX_OUTPUT_BYTES) {
    throw badConfig(`maxOutputBytes must be an integer in [${LIMITS.MIN_MAX_OUTPUT_BYTES}, ${LIMITS.MAX_MAX_OUTPUT_BYTES}]`)
  }
  if (!Number.isInteger(resolved.pullIntervalMinutes) || resolved.pullIntervalMinutes < LIMITS.MIN_PULL_INTERVAL_MINUTES || resolved.pullIntervalMinutes > LIMITS.MAX_PULL_INTERVAL_MINUTES) {
    throw badConfig(`pullIntervalMinutes must be an integer in [${LIMITS.MIN_PULL_INTERVAL_MINUTES}, ${LIMITS.MAX_PULL_INTERVAL_MINUTES}]`)
  }
  if (!Number.isInteger(resolved.durabilityTimeoutMs) || resolved.durabilityTimeoutMs < LIMITS.MIN_DURABILITY_TIMEOUT_MS || resolved.durabilityTimeoutMs > LIMITS.MAX_DURABILITY_TIMEOUT_MS) {
    throw badConfig(`durabilityTimeoutMs must be an integer in [${LIMITS.MIN_DURABILITY_TIMEOUT_MS}, ${LIMITS.MAX_DURABILITY_TIMEOUT_MS}]`)
  }
  if (typeof resolved.followSessionSymlinks !== 'boolean') {
    throw badConfig('followSessionSymlinks must be a boolean')
  }
  if (typeof resolved.commitName !== 'string' || resolved.commitName.trim().length === 0) {
    throw badConfig('commitName must be a non-empty string')
  }
  if (typeof resolved.commitEmail !== 'string' || resolved.commitEmail.trim().length === 0) {
    throw badConfig('commitEmail must be a non-empty string')
  }
  if (resolved.sessionRoot === '' && process.env.DSH_HOME === undefined) {
    throw badConfig('sessionRoot is empty and $DSH_HOME is not set; run under dsh or set sessionRoot explicitly')
  }
  if (resolved.repoDir === '' && process.env.DSH_HOME === undefined) {
    throw badConfig('repoDir is empty and $DSH_HOME is not set; run under dsh or set repoDir explicitly')
  }
  return resolved
}

/**
 * git runner：ctx.subprocess 上的 collect/pipe 封装。
 * binary=true 时 stdout 走原始字节管道（读 blob 必需），否则 collect 文本。
 * @param {import('@deepseek-ai/dsh-subprocess').SubprocessRuntime} subprocess - 宿主子进程服务。
 * @param {object} opts - {gitBin, graceMs, commandTimeoutMs, maxOutputBytes}。
 * @returns {(args: string[], runOpts?: object) => Promise<{code: number, stdout: string|Buffer, stderr: string}>}
 */
export function makeRunGit(subprocess, opts) {
  return async (args, runOpts = {}) => {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error(`git ${args[0] ?? ''} timed out after ${opts.commandTimeoutMs}ms`))
    }, opts.commandTimeoutMs)
    const onAbort = () => {
      controller.abort(runOpts.signal?.reason instanceof Error ? runOpts.signal.reason : new Error('sync operation aborted'))
    }
    if (runOpts.signal !== undefined) {
      runOpts.signal.addEventListener('abort', onAbort, { once: true })
    }
    try {
      const executable = await subprocess.resolveExecutable(opts.gitBin, undefined, controller.signal)
      const handle = subprocess.spawn({
        argv: [executable, ...args],
        cwd: runOpts.cwd,
        stdio: {
          stdin: 'ignore',
          stdout: runOpts.binary === true ? 'pipe' : { maxBytes: opts.maxOutputBytes },
          stderr: { maxBytes: opts.maxOutputBytes },
        },
        graceMs: opts.graceMs,
        signal: controller.signal,
        env: {
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
        },
      })
      let raw
      if (runOpts.binary === true) {
        const chunks = []
        for await (const chunk of handle.stdout) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)))
        raw = Buffer.concat(chunks)
      }
      const outcome = await handle.done
      if (timedOut) {
        throw new Error(`git ${args[0] ?? ''} timed out after ${opts.commandTimeoutMs}ms`)
      }
      if (runOpts.signal?.aborted === true) {
        throw runOpts.signal.reason instanceof Error ? runOpts.signal.reason : new Error('sync operation aborted')
      }
      const stdout = raw ?? handle.collected.stdout.readFrom(0).text
      const stderr = handle.collected.stderr.readFrom(0).text
      return { code: outcome.exitCode ?? (outcome.signal !== null ? 128 : 0), stdout, stderr }
    } finally {
      clearTimeout(timer)
      if (runOpts.signal !== undefined) {
        runOpts.signal.removeEventListener('abort', onAbort)
      }
    }
  }
}

/**
 * age runner：ctx.subprocess 上的 collect 封装（与 makeRunGit 同构）。
 * args 为「含可执行路径的完整 argv」（lib/age.mjs 的 runner 契约），只做文本
 * 输出收集与退出码/超时/取消语义；age 加解密经文件入参（-o out in），无需 stdin。
 * @param {import('@deepseek-ai/dsh-subprocess').SubprocessRuntime} subprocess - 宿主子进程服务。
 * @param {object} opts - {graceMs, commandTimeoutMs, maxOutputBytes}。
 * @returns {(args: string[], runOpts?: object) => Promise<{code: number, stdout: string, stderr: string}>}
 */
export function makeRunAge(subprocess, opts) {
  return async (args, runOpts = {}) => {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error(`age ${args[0] ?? ''} timed out after ${opts.commandTimeoutMs}ms`))
    }, opts.commandTimeoutMs)
    const onAbort = () => {
      controller.abort(runOpts.signal?.reason instanceof Error ? runOpts.signal.reason : new Error('sync operation aborted'))
    }
    if (runOpts.signal !== undefined) {
      runOpts.signal.addEventListener('abort', onAbort, { once: true })
    }
    try {
      const executable = await subprocess.resolveExecutable(args[0], undefined, controller.signal)
      const handle = subprocess.spawn({
        argv: [executable, ...args.slice(1)],
        // SubprocessSpawnSpec.cwd is required and validated unconditionally on DSH >= 0.2.2; an
        // undefined cwd aborted every encrypted push/pull with "Cannot read properties of
        // undefined (reading 'includes')" (#34). Fall back to a real directory.
        cwd: typeof runOpts.cwd === 'string' && runOpts.cwd.length > 0 ? runOpts.cwd : process.cwd(),
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: opts.maxOutputBytes },
          stderr: { maxBytes: opts.maxOutputBytes },
        },
        graceMs: opts.graceMs,
        signal: controller.signal,
      })
      const outcome = await handle.done
      if (timedOut) {
        throw new Error(`age ${args[0] ?? ''} timed out after ${opts.commandTimeoutMs}ms`)
      }
      if (runOpts.signal?.aborted === true) {
        throw runOpts.signal.reason instanceof Error ? runOpts.signal.reason : new Error('sync operation aborted')
      }
      const stdout = handle.collected.stdout.readFrom(0).text
      const stderr = handle.collected.stderr.readFrom(0).text
      return { code: outcome.exitCode ?? (outcome.signal !== null ? 128 : 0), stdout, stderr }
    } finally {
      clearTimeout(timer)
      if (runOpts.signal !== undefined) {
        runOpts.signal.removeEventListener('abort', onAbort)
      }
    }
  }
}

/**
 * Resolve a CLI from the host's restricted PATH plus the usual package-manager
 * locations. Finder-launched Desktop processes often lack /opt/homebrew/bin,
 * even though the user's terminal finds gh and brew there.
 * @param {import('@deepseek-ai/dsh-subprocess').SubprocessRuntime} subprocess - host subprocess service.
 * @param {string} name - executable name.
 * @returns {Promise<string>} absolute path.
 */
async function resolveCliExecutable(subprocess, name) {
  try {
    return await subprocess.resolveExecutable(name)
  } catch {
    // Fall through to explicit candidates.
  }
  const candidates = []
  if (name.includes('/') || name.includes('\\')) candidates.push(name)
  const win = process.platform === 'win32'
  const dirs = [
    ...(process.env.PATH ?? '').split(path.delimiter).filter(Boolean),
    '/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', '/usr/bin', '/bin',
    ...(win ? [
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WindowsApps') : '',
      process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'GitHub CLI') : '',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'GitHub CLI') : '',
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'GitHubCLI', 'bin') : '',
      process.env.ProgramData ? path.join(process.env.ProgramData, 'chocolatey', 'bin') : '',
      process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'scoop', 'shims') : '',
    ].filter(Boolean) : []),
  ]
  for (const dir of dirs) {
    candidates.push(path.join(dir, name))
    if (win && !/\.[A-Za-z0-9]+$/u.test(name)) {
      candidates.push(path.join(dir, `${name}.exe`))
      candidates.push(path.join(dir, `${name}.cmd`))
    }
  }
  const mode = win ? fsConstants.F_OK : fsConstants.X_OK
  for (const candidate of candidates) {
    try {
      await access(candidate, mode)
      return candidate
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error(`executable not found: ${name}`)
}

/**
 * gh/brew 等 CLI 的收集式 runner（与 makeRunGit 同构，但允许非 git 命令与自定义超时）。
 * @param {import('@deepseek-ai/dsh-subprocess').SubprocessRuntime} subprocess - 宿主子进程服务。
 * @param {{graceMs: number, commandTimeoutMs: number, maxOutputBytes: number}} opts - 默认边界。
 * @returns {(args: string[], runOpts?: object) => Promise<{code: number, stdout: string, stderr: string}>}
 */
export function makeRunCli(subprocess, opts) {
  return async (args, runOpts = {}) => {
    const controller = new AbortController()
    const timeoutMs = Number.isFinite(runOpts.timeoutMs) ? Number(runOpts.timeoutMs) : opts.commandTimeoutMs
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error(`command ${args[0] ?? ''} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    const onAbort = () => {
      controller.abort(runOpts.signal?.reason instanceof Error ? runOpts.signal.reason : new Error('auto-config aborted'))
    }
    if (runOpts.signal !== undefined) runOpts.signal.addEventListener('abort', onAbort, { once: true })
    try {
      const executable = await resolveCliExecutable(subprocess, args[0])
      const handle = subprocess.spawn({
        argv: [executable, ...args.slice(1)],
        cwd: typeof runOpts.cwd === 'string' && runOpts.cwd.length > 0 ? runOpts.cwd : process.cwd(),
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: opts.maxOutputBytes },
          stderr: { maxBytes: opts.maxOutputBytes },
        },
        graceMs: opts.graceMs,
        signal: controller.signal,
        env: {
          NO_COLOR: '1',
          GH_NO_UPDATE_NOTIFIER: '1',
          GH_PROMPT_DISABLED: '1',
          ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
          ...(process.platform === 'win32' && process.env.PATHEXT !== undefined ? { PATHEXT: process.env.PATHEXT } : {}),
        },
      })
      const outcome = await handle.done
      const stdout = handle.collected.stdout.readFrom(0).text
      const stderr = handle.collected.stderr.readFrom(0).text
      if (timedOut) throw new Error(`command ${args[0] ?? ''} timed out after ${timeoutMs}ms`)
      if (runOpts.signal?.aborted === true) throw runOpts.signal.reason instanceof Error ? runOpts.signal.reason : new Error('auto-config aborted')
      if (typeof runOpts.onOutput === 'function') {
        try { runOpts.onOutput(stdout) } catch { /* display only */ }
        try { runOpts.onOutput(stderr) } catch { /* display only */ }
      }
      return { code: outcome.exitCode ?? (outcome.signal !== null ? 128 : 0), stdout, stderr }
    } finally {
      clearTimeout(timer)
      if (runOpts.signal !== undefined) runOpts.signal.removeEventListener('abort', onAbort)
    }
  }
}

/**
 * 交互式 CLI 的流式 runner（一键配置的 gh auth login 需要展示一次性代码）。
 * stdout/stderr 以 pipe 读取，gh 的 "Press Enter" 提示会自动补一个换行。
 * @param {import('@deepseek-ai/dsh-subprocess').SubprocessRuntime} subprocess - 宿主子进程服务。
 * @param {{graceMs: number, commandTimeoutMs: number}} opts - 默认边界。
 * @returns {(args: string[], runOpts: object, onData: (text: string) => void) => Promise<{code: number, output: string}>}
 */
export function makeRunCliStreaming(subprocess, opts) {
  return async (args, runOpts, onData) => {
    const controller = new AbortController()
    const timeoutMs = Number.isFinite(runOpts.timeoutMs) ? Number(runOpts.timeoutMs) : opts.commandTimeoutMs
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error(`command ${args[0] ?? ''} timed out after ${timeoutMs}ms`))
    }, timeoutMs)
    let output = ''
    const append = (chunk) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      output = `${output}${text}`.slice(-64_000)
      try { onData?.(text) } catch { /* display only */ }
    }
    try {
      const executable = await resolveCliExecutable(subprocess, args[0])
      const handle = subprocess.spawn({
        argv: [executable, ...args.slice(1)],
        cwd: typeof runOpts.cwd === 'string' && runOpts.cwd.length > 0 ? runOpts.cwd : process.cwd(),
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
        graceMs: opts.graceMs,
        signal: controller.signal,
        env: {
          NO_COLOR: '1',
          GH_NO_UPDATE_NOTIFIER: '1',
          ...(process.env.PATH === undefined ? {} : { PATH: process.env.PATH }),
          ...(process.platform === 'win32' && process.env.PATHEXT !== undefined ? { PATHEXT: process.env.PATHEXT } : {}),
        },
      })
      let nudged = false
      const nudge = () => {
        if (nudged) return
        nudged = true
        try { handle.stdin?.write('\n') } catch { /* stdin may be gone */ }
      }
      const nudgeTimer = setTimeout(nudge, 1500)
      const read = async (stream) => {
        if (stream === undefined) return
        for await (const chunk of stream) {
          append(chunk)
          if (/press enter|open github/iu.test(String(chunk))) nudge()
        }
      }
      try {
        await Promise.all([read(handle.stdout), read(handle.stderr)])
      } finally {
        clearTimeout(nudgeTimer)
      }
      const outcome = await handle.done
      if (timedOut) throw new Error(`command ${args[0] ?? ''} timed out after ${timeoutMs}ms`)
      return { code: outcome.exitCode ?? (outcome.signal !== null ? 128 : 0), output }
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * 工具参数/输出描述（双语）。
 */
const TOOL_TEXT = {
  en: {
    statusDescription: 'Show the session-sync git mirror state: branch, sanitized remote, ahead/behind counts, uncommitted files, fork files from conflicts, and the last pull/push times. Read-only: never confirms, never touches the network.',
    pullDescription: 'Pull remote session changes into the local sync mirror with append-only keep-both merge semantics (local version kept, remote version preserved as fork files — never silently overwritten). Requires user confirmation.',
    pushDescription: 'Mirror local session files into the sync repo, commit, and push to the configured remote. Never force-pushes; a rejected push reconciles by pulling first and retries once. Requires user confirmation.',
  },
}

/** sync_status 工具规范结果（与工具 schema 同构）。 */
/** @typedef {{ok: boolean, branch: string, remote: string, head?: string, remoteHead?: string, ahead: number, behind: number, dirty: string[], forks: string[], diffStat: string, mergeInProgress: boolean, lastCommits: string[], lastPullAt?: number, lastPushAt?: number, lastError?: string, error?: string, skippedSymlinks?: number, skippedSymlinkPaths?: string[], followedSymlinks?: number, cwdMapped?: number, cwdUnmapped?: number, cwdProjectionSkipped?: number, cwdPlaceholder?: string, followSessionSymlinks?: boolean, warnings?: string[]}} StatusValue */
/** @typedef {{ok: boolean, pulled?: boolean, merged?: boolean, adopted?: number, appended?: number, diverged?: number, forks?: string[], head?: string, restored?: number, cwdMapped?: number, cwdUnmapped?: number, error?: string, warnings?: string[]}} PullValue */
/** @typedef {{ok: boolean, pushed?: boolean, head?: string, mirrored?: number, deleted?: number, remote?: string, skippedSymlinks?: number, skippedSymlinkPaths?: string[], error?: string, warnings?: string[]}} PushValue */

/**
 * sync_status 工具定义（read-only：不确认、不触网）。
 * @param {any} engine - 同步引擎或引擎 getter（设置页改配置后可重建）。
 * @param {() => Promise<object>} readMeta - 元数据读取。
 * @returns {object} 工具定义。
 */
export function makeSyncStatusTool(engine, readMeta) {
  const engineOf = typeof engine === 'function' ? engine : () => engine
  return defineTool({
    name: TOOL_STATUS,
    description: TOOL_TEXT.en.statusDescription,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          branch: { type: 'string' },
          remote: { type: 'string' },
          head: { type: 'string' },
          remoteHead: { type: 'string' },
          ahead: { type: 'integer' },
          behind: { type: 'integer' },
          dirty: { type: 'array', items: { type: 'string' } },
          forks: { type: 'array', items: { type: 'string' } },
          diffStat: { type: 'string' },
          mergeInProgress: { type: 'boolean' },
          lastCommits: { type: 'array', items: { type: 'string' } },
          lastPullAt: { type: 'integer' },
          lastPushAt: { type: 'integer' },
          lastError: { type: 'string' },
          error: { type: 'string' },
          skippedSymlinks: { type: 'integer' },
          skippedSymlinkPaths: { type: 'array', items: { type: 'string' } },
          followedSymlinks: { type: 'integer' },
          cwdMapped: { type: 'integer' },
          cwdUnmapped: { type: 'integer' },
          cwdProjectionSkipped: { type: 'integer' },
          cwdPlaceholder: { type: 'string' },
          followSessionSymlinks: { type: 'boolean' },
          warnings: { type: 'array', items: { type: 'string' } },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: renderStatus(value) }]
      },
    },
    async execute(_args, exec) {
      exec.signal?.throwIfAborted()
      let status
      try {
        status = await engineOf().status()
      } catch (error) {
        return errorValue(messageOf(error))
      }
      try {
        const meta = await readMeta()
        // 只合并有值的键：把 undefined 展开进工具结果会让宿主按
        // “value is not lossless JSON” 拒绝整个 sync_status 结果（#29）。
        const extra = {}
        if (meta.lastPullAt !== undefined) extra.lastPullAt = meta.lastPullAt
        if (meta.lastPushAt !== undefined) extra.lastPushAt = meta.lastPushAt
        if (meta.lastError !== undefined) extra.lastError = meta.lastError
        const out = { ...status, ...extra }
        // 工具结果必须是 lossless JSON：collectStatus 的 head/remoteHead/error
        // 在空仓库或未配置远端时是 undefined，展开后会让宿主拒绝整个结果。
        for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key]
        return out
      } catch {
        return status
      }
    },
  })
}

/**
 * sync_pull 工具定义（操作走确认门；execute 尊重 exec.signal）。
 * @param {{engine: (() => object)|object, ctx: object, confirmVia: (() => string)|string, eventGate: (type: string) => {append: boolean, ignorable: boolean}, logger: object}} deps - 引擎/确认通道可传 getter，设置页改配置后即时生效。
 * @returns {object} 工具定义。
 */
export function makeSyncPullTool(deps) {
  const engineOf = typeof deps.engine === 'function' ? deps.engine : () => deps.engine
  const confirmVia = typeof deps.confirmVia === 'function' ? deps.confirmVia : () => deps.confirmVia
  return defineTool({
    name: TOOL_PULL,
    description: TOOL_TEXT.en.pullDescription,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          pulled: { type: 'boolean' },
          merged: { type: 'boolean' },
          adopted: { type: 'integer' },
          appended: { type: 'integer' },
          diverged: { type: 'integer' },
          forks: { type: 'array', items: { type: 'string' } },
          head: { type: 'string' },
          restored: { type: 'integer' },
          cwdMapped: { type: 'integer' },
          cwdUnmapped: { type: 'integer' },
          error: { type: 'string' },
          warnings: { type: 'array', items: { type: 'string' } },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: renderPull(value) }]
      },
    },
    async execute(_args, exec) {
      exec.signal?.throwIfAborted()
      try {
        const verdict = await confirmSync(
          { ctx: deps.ctx, confirmVia: confirmVia(), action: 'pull', summary: 'Download remote session changes into the local sync mirror (keep-both merge; never overwrites).' },
          exec.agent,
          exec.signal,
        )
        if (!verdict.allowed) {
          return errorValue(verdict.reason ?? 'confirmation failed (fail closed)')
        }
        const result = await engineOf().pull({ signal: exec.signal })
        if (exec.agent?.session !== null && exec.agent?.session !== undefined) {
          maybeAppendSessionEvent(exec.agent.session, SESSION_EVENTS.PULL, {
            sessionId: exec.agent.session.id,
            ok: result.ok,
            error: result.error,
            pulled: result.pulled,
            merged: result.merged,
            adopted: result.adopted,
            appended: result.appended,
            diverged: result.diverged,
            forks: result.forks,
            head: result.head,
          }, deps.eventGate, (message) => deps.logger.warn(message))
        }
        return result
      } catch (error) {
        return errorValue(messageOf(error))
      }
    },
  })
}

/**
 * sync_push 工具定义（操作走确认门；execute 尊重 exec.signal）。
 * @param {{engine: (() => object)|object, ctx: object, confirmVia: (() => string)|string, eventGate: (type: string) => {append: boolean, ignorable: boolean}, logger: object}} deps - 引擎/确认通道可传 getter。
 * @returns {object} 工具定义。
 */
export function makeSyncPushTool(deps) {
  const engineOf = typeof deps.engine === 'function' ? deps.engine : () => deps.engine
  const confirmVia = typeof deps.confirmVia === 'function' ? deps.confirmVia : () => deps.confirmVia
  return defineTool({
    name: TOOL_PUSH,
    description: TOOL_TEXT.en.pushDescription,
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          pushed: { type: 'boolean' },
          head: { type: 'string' },
          mirrored: { type: 'integer' },
          deleted: { type: 'integer' },
          remote: { type: 'string' },
          skippedSymlinks: { type: 'integer' },
          skippedSymlinkPaths: { type: 'array', items: { type: 'string' } },
          error: { type: 'string' },
          warnings: { type: 'array', items: { type: 'string' } },
        },
      },
      render(_args, value) {
        return [{ type: 'text', text: renderPush(value) }]
      },
    },
    async execute(_args, exec) {
      exec.signal?.throwIfAborted()
      try {
        const verdict = await confirmSync(
          { ctx: deps.ctx, confirmVia: confirmVia(), action: 'push', summary: 'Upload local session changes to the sync remote (commit + push; never force-pushes).' },
          exec.agent,
          exec.signal,
        )
        if (!verdict.allowed) {
          return errorValue(verdict.reason ?? 'confirmation failed (fail closed)')
        }
        const result = await engineOf().push({ signal: exec.signal })
        if (exec.agent?.session !== null && exec.agent?.session !== undefined) {
          maybeAppendSessionEvent(exec.agent.session, SESSION_EVENTS.PUSH, {
            sessionId: exec.agent.session.id,
            ok: result.ok,
            error: result.error,
            pushed: result.pushed,
            mirrored: result.mirrored,
            deleted: result.deleted,
            head: result.head,
          }, deps.eventGate, (message) => deps.logger.warn(message))
        }
        return result
      } catch (error) {
        return errorValue(messageOf(error))
      }
    },
  })
}

/**
 * 向 fork 子会话注入冲突通知：说明远端版本已留存为 fork 文件、两边历史
 * 都完整。通知是持久的 user/message（本插件自有的 producer-owned source），
 * 派生历史会投影它。
 *
 * 宿主 0.1.7 起 `MessageSourceMap` 是**可合并扩展的联合**，没有共享的兜底
 * `plugin` kind；`{ kind: 'plugin' }` 已被退役（`session-format-v3-to-v4`
 * 的 `assertV4MessageSources` 直接拒收）。这里声明本插件自己的 kind —— 与
 * `types.d.ts` 的声明合并同名，缺一不可（见 test/source-readback.test.mjs）。
 * @param {import('@deepseek-ai/dsh-session').Session} child - fork 子会话。
 * @param {string[]} forkPaths - 本会话相关 fork 文件路径。
 * @param {string} parentId - 原会话 id。
 */
export function injectForkNotice(child, forkPaths, parentId) {
  const text = [
    'session-sync resolved a cross-device conflict by keeping both sides:',
    `the local lineage of session ${parentId} continues here (this forked session);`,
    'the remote version was preserved as fork file(s):',
    ...forkPaths.slice(0, 10).map(path => `  ${path}`),
    forkPaths.length > 10 ? `  … ${forkPaths.length - 10} more` : '',
    'Both histories are intact in the sync repository; nothing was overwritten.',
  ].filter(line => line.length > 0).join('\n')
  try {
    /** @type {import('@deepseek-ai/dsh-llm').UserMessage} 冲突通知消息（本插件 producer-owned source）。 */
    const notice = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'dsh-session-sync', form: 'notice', summary: 'session-sync conflict fork' },
    })
    child.append('user/message', notice, { surfaceOp: 'append' })
  } catch (error) {
    // 通知是锦上添花：append 失败绝不能把一次成功的拉取变成失败。
    return
  }
}

/**
 * 在 live store 里 fork 一个会话。DSH 0.4 起 `SessionStore.fork` 已移除：
 * 用 `readonlyView().fork` 生成子数据，再 `prepare → flush → enter → announce`；
 * 旧宿主仍走同步的 `ctx.sessions.fork`。
 * @param {any} ctx - Cordis 上下文（需有 `sessions` 服务）。
 * @param {any} session - 父会话。
 * @returns {Promise<any>} 子会话（已进入 store）。
 */
export async function forkLiveSession(ctx, session) {
  const legacyFork = /** @type {any} */ (ctx.sessions).fork
  if (typeof legacyFork === 'function') return legacyFork.call(ctx.sessions, session)
  const view = session.readonlyView()
  if (view.seq <= 0) throw new Error('session has no stored event to fork')
  const childId = SessionId(`session-${randomUUID()}`)
  const data = await view.fork(childId, { at: SessionSeq(view.seq - 1) })
  /** @type {(() => void) | undefined} */
  let detach
  try {
    const child = ctx.sessions.prepare(data, { mode: 'create' })
    await data.flush()
    detach = ctx.sessions.enter(child)
    ctx.sessions.announce(child)
    return child
  } catch (error) {
    try {
      detach?.()
    } catch {
      // 回滚 detach 失败不覆盖原始错误。
    }
    await data.close().catch(() => undefined)
    throw error
  }
}

/**
 * 插件挂载。enabled:false 时不注册任何东西；非法配置在加载期响亮抛错。
 * @param {import('@deepseek-ai/cordis').Context} ctx - Cordis 上下文。
 * @param {Partial<Config>} [config] - 插件配置。
 */
export function apply(ctx, config = {}) {
  const initial = resolveConfig(config)
  if (initial.enabled === false) return

  const logger = ctx.logger(PLUGIN_NAME)
  const warn = (message) => logger.warn(message)
  const eventGate = makeEventGate(KNOWN_SESSION_EVENT_TYPES, probeIgnorableAppend())

  // 设置页只暴露 volatile 字段；这里声明本插件由自己的页面呈现（auto:false），
  // 避免 dsh-settings 再生成一份默认表单。service 缺失时插件照常工作。
  const entryId = ctx.fiber?.entry?.options.id ?? 'session-sync'
  ctx.inject(['settings'], (settingsCtx) => {
    try {
      const settings = /** @type {any} */ (settingsCtx).settings
      settingsCtx.effect(() => settings.configure({ auto: false }, ctx.fiber), `${PLUGIN_NAME}.settings.presentation`)
      // A request can predate this plugin generation (for example after a
      // profile reload). Start it only once Settings is live, so status writes
      // have a channel; the timeout also avoids touching later declarations.
      settingsCtx.effect(() => {
        const timer = setTimeout(() => { maybeStartAutoConfig(); maybeStartManualSync() }, 100)
        return () => clearTimeout(timer)
      }, `${PLUGIN_NAME}.auto-config.resume`)
    } catch (error) {
      warn(`settings presentation unavailable: ${messageOf(error)}`)
    }
  })

  // --- 同步元数据：ctx.storageDomain 领域 'session-sync'（异步打开，操作路径 await）。
  // V2 形态（A02）：effect 在 apply 帧内**同步注册**并持有打开句柄——异步 open 期间
  // 卸载时，disposer 仍会等到 promise 落定后关闭句柄，不会出现「INACTIVE_EFFECT
  // 吞掉注册 ⇒ 域句柄永不关闭」。拒绝显式处理（记录原因 + 一次可见告警），不再用
  // 静默的 `.catch(() => {})` 掩盖。
  /** @type {Promise<object>} 打开后的领域 state 表（消费方各自 await）。 */
  let tablePromise
  ctx.effect(() => {
    const opened = ctx.storageDomain.open(sessionSyncDomainSpec)
    tablePromise = opened.then((domain) => domain.table('state'))
    tablePromise.catch((error) => {
      warn(`storage domain open failed: ${error?.message ?? String(error)}`)
    })
    return () => {
      void opened.then((domain) => domain.close()).catch((error) => {
        warn(`storage domain close failed: ${error?.message ?? String(error)}`)
      })
    }
  }, `${PLUGIN_NAME}.domain.close`)

  /** @type {{deviceId: string, lastPullAt?: number, lastPushAt?: number, lastPushHead?: string, lastError?: string}|undefined} 元数据缓存。 */
  let metaCache
  let metaOps = Promise.resolve()
  const withMeta = (fn) => {
    const run = metaOps.then(fn, fn)
    metaOps = run.then(() => undefined, () => undefined)
    return run
  }

  /** 确保设备 id 已持久化并读入缓存。 */
  async function ensureMeta() {
    if (metaCache !== undefined) return metaCache
    const table = await tablePromise
    let state = await table.get(STATE_KEY)
    if (state === undefined) {
      state = { deviceId: randomUUID() }
      await table.put(STATE_KEY, state)
    }
    metaCache = state
    return state
  }

  /** 元数据补丁（引擎回调；串行写领域）。 */
  function reportMeta(patch) {
    void withMeta(async () => {
      try {
        const current = await ensureMeta()
        const next = { ...current, ...patch }
        // `undefined` 表示删除该键（清空 lastError），而不是写入一个非 JSON 值。
        for (const key of Object.keys(patch)) if (patch[key] === undefined) delete next[key]
        const table = await tablePromise
        await table.put(STATE_KEY, next)
        metaCache = next
      } catch (error) {
        warn(`sync metadata write failed: ${messageOf(error)}`)
      }
    })
  }

  /** 最近错误（引擎回调；串行写领域）。 */
  function reportError(message) {
    reportMeta({ lastError: message.slice(0, 500) })
  }

  /** fork 文件产生回调：尝试把冲突会话在会话层面 fork（安全时）。 */
  async function handleForks(forkPaths) {
    const bySession = new Map()
    let unmapped = 0
    for (const forkPath of forkPaths) {
      const sessionId = sessionIdOfForkPath(forkPath)
      if (sessionId === undefined) {
        unmapped += 1
        continue
      }
      const list = bySession.get(sessionId) ?? []
      list.push(forkPath)
      bySession.set(sessionId, list)
    }
    if (unmapped > 0) {
      logger.warn(`sync: ${unmapped} fork path(s) outside the project/session layout were not mapped to a session-level fork (files preserved)`)
    }
    for (const [sessionId, paths] of bySession) {
      const session = ctx.sessions.get(sessionId)
      if (session === undefined) continue
      maybeAppendSessionEvent(session, SESSION_EVENTS.CONFLICT, {
        sessionId: session.id,
        forkPaths: paths,
        diverged: paths.length,
      }, eventGate, warn)
      const openTurn = openTurnFromProjection(ctx, session)
      if (openTurn !== false) {
        // true=轮次进行中；undefined=投影缺席。两者都跳过会话级 fork：拿不到
        // 权威轮次状态时绝不在可能开放的轮次里 fork，fork 文件仍全部保留。
        logger.info(`sync conflict on live session ${sessionId}: ${openTurn === true ? 'turn open' : 'turn state unavailable (turnBoundary projection absent)'}, session-level fork skipped (files preserved as forks)`)
        continue
      }
      try {
        const child = await forkLiveSession(ctx, session)
        injectForkNotice(child, paths, session.id)
        maybeAppendSessionEvent(session, SESSION_EVENTS.CONFLICT, {
          sessionId: session.id,
          forkPaths: paths,
          childSessionId: child.id,
        }, eventGate, warn)
        logger.info(`sync conflict on session ${sessionId}: forked → ${child.id} (both lineages kept)`)
      } catch (error) {
        logger.warn(`sync conflict session fork failed for ${sessionId}: ${messageOf(error)} (fork files preserved)`)
      }
    }
  }

  /**
   * 由一份 plain 配置构造引擎。设置页写 volatile 字段后，下一次同步操作会
   * 用新的 plain 快照重建这里；不需要重载插件。
   * @param {ReturnType<typeof resolveConfig>} resolved - 已校验的 plain 配置。
   * @returns {{resolved: object, engine: object, sessionRoot: string, repoDir: string}} 运行时。
   */
  const sharedChain = { tail: Promise.resolve() }
  function buildRuntime(resolved) {
    const sessionRoot = resolveSessionRoot(resolved.sessionRoot)
    const repoDir = resolveRepoDir(resolved.repoDir)
    assertNestingSafe(sessionRoot, repoDir)
    const git = new GitBackend({
      repoDir,
      remote: resolved.remote,
      branch: resolved.branch,
      commitName: resolved.commitName,
      commitEmail: resolved.commitEmail,
      chain: sharedChain,
      run: makeRunGit(ctx.subprocess, {
        gitBin: resolved.gitBin,
        graceMs: resolved.graceMs,
        commandTimeoutMs: resolved.commandTimeoutMs,
        maxOutputBytes: resolved.maxOutputBytes,
      }),
      timeoutMs: resolved.commandTimeoutMs,
    })
    /** @type {{expires: number, matcher: (rel: string) => boolean}} */
    const archiveCache = { expires: 0, matcher: () => false }
    /**
     * Read the live workspace archive set. The registry is optional: without
     * it (older host or unit harness) nothing is considered archived.
     * @param {string} rel - repository-relative path.
     * @returns {boolean}
     */
    const isArchivedRel = (rel) => {
      if (resolved.ignoreArchived !== true) return false
      const now = Date.now()
      if (now >= archiveCache.expires) {
        let ids = []
        try {
          const registry = ctx.get('workspaceRegistry')
          if (Array.isArray(registry?.archivedSessionIds)) ids = registry.archivedSessionIds
        } catch {
          ids = []
        }
        archiveCache.matcher = archivedPathMatcher(ids)
        archiveCache.expires = now + 1000
      }
      return archiveCache.matcher(rel)
    }
    const engineDeps = {
      git,
      sessionRoot,
      repoDir,
      remote: resolved.remote,
      branch: resolved.branch,
      deviceId: metaCache?.deviceId ?? 'pending',
      cwdMap: resolved.cwdMap,
      followSessionSymlinks: resolved.followSessionSymlinks,
      excludeArchivedRel: isArchivedRel,
      reportMeta,
      reportError,
      logger,
      onForks: (forkPaths) => handleForks(forkPaths).catch((error) => logger.warn(`sync conflict session fork failed: ${messageOf(error)} (fork files preserved)`)),
    }
    const engine = resolved.backend === BACKENDS.ENCRYPTED
      ? new EncryptedBackend({
          ...engineDeps,
          run: makeRunAge(ctx.subprocess, {
            graceMs: resolved.graceMs,
            commandTimeoutMs: resolved.commandTimeoutMs,
            maxOutputBytes: resolved.maxOutputBytes,
          }),
          ageBin: resolved.ageBin,
          ageRecipient: resolved.ageRecipient,
          ageIdentity: resolved.ageIdentity,
          timeoutMs: resolved.commandTimeoutMs,
        })
      : new SyncEngine(engineDeps)
    return { resolved, engine, sessionRoot, repoDir }
  }

  /** 引擎指纹：autoConfig 是 UI 控制通道，变化不应触发引擎重建。 */
  function configFingerprint(resolved) {
    const rest = { ...resolved }
    delete rest.autoConfig
    return JSON.stringify(rest)
  }

  /** 当前运行时；配置变化时惰性重建。 */
  let runtime
  let runtimeKey
  function currentRuntime() {
    const next = resolveConfig(config)
    const key = configFingerprint(next)
    if (runtime === undefined || runtimeKey !== key) {
      runtime = buildRuntime(next)
      runtimeKey = key
      if (metaCache !== undefined) runtime.engine.deviceId = metaCache.deviceId
      logger.info(`sync runtime rebuilt (backend=${next.backend}, repoDir=${runtime.repoDir})`)
    }
    return runtime
  }

  // 首次加载就构造一次运行时：路径嵌套等 BAD_CONFIG 仍在加载期响亮失败，
  // 而不是拖到第一次 /sync 才暴露。
  runtime = buildRuntime(initial)
  runtimeKey = configFingerprint(initial)

  // 设备 id 来自元数据领域；在领域就绪后补齐（fork 命名/设备文件用）。
  void ensureMeta().then((meta) => {
    if (runtime !== undefined) runtime.engine.deviceId = meta.deviceId
  }).catch(error => warn(`sync metadata open failed: ${messageOf(error)}`))

  // --- 自动模式（全部 effect/事件：随插件卸载自动撤销；配置写入后即时读取）。
  // 挂载时自动拉取：只影响启动，设置页中途开启需下次启动才触发。
  if (initial.autoPullOnStart) {
    ctx.effect(() => {
      void currentRuntime().engine.pull().then(result => {
        if (!result.ok) warn(`auto pull failed: ${result.error ?? 'unknown error'}`)
      }).catch(error => warn(`auto pull failed: ${messageOf(error)}`))
      return () => {}
    }, `${PLUGIN_NAME}.auto-pull-on-start`)
  }

  // turn/end 自动推送：监听器常驻，回调按当前配置决定是否执行，因此设置页
  // 打开/关闭 autoPushOnTurnEnd 会立即生效。
  logger.info(`auto push listener registered (session/event turn/end → push); pullIntervalMinutes=${initial.pullIntervalMinutes}; durabilityTimeoutMs=${initial.durabilityTimeoutMs}`)
  let durabilityUnsupportedWarned = false
  async function autoPush(session, resolved) {
    // 宿主的 JSONL 持久化对 live 事件有 200ms 批量写窗（见 lib/durability.mjs）：
    // 不等这层落盘屏障，镜像就会缺最后一条 turn/end —— 跨设备恢复会看到未闭合
    // 轮次。等待有上限且绝不抛出：超时/失败只记日志，照常推送当前盘上快照。
    const durability = await waitForSessionDurability(session, {
      sessions: ctx.sessions,
      timeoutMs: resolved.durabilityTimeoutMs,
    })
    if (durability.timedOut === true) {
      warn(`auto push: session ${session.id} was not durable within ${resolved.durabilityTimeoutMs}ms; mirroring the current on-disk snapshot`)
    } else if (durability.unsupported === true) {
      if (!durabilityUnsupportedWarned) {
        durabilityUnsupportedWarned = true
        warn('auto push: this host exposes no sessions.flush(); mirroring without a durability wait (host older than 0.2.2)')
      }
    } else if (durability.error !== undefined) {
      warn(`auto push: durability wait failed for session ${session.id}: ${durability.error}; mirroring the current on-disk snapshot`)
    }
    const result = await currentRuntime().engine.push()
    maybeAppendSessionEvent(session, SESSION_EVENTS.PUSH, {
      sessionId: session.id,
      ok: result.ok,
      error: result.error,
      pushed: result.pushed,
      mirrored: result.mirrored,
      deleted: result.deleted,
      head: result.head,
    }, eventGate, warn)
    if (!result.ok) warn(`auto push failed: ${result.error ?? 'unknown error'}`)
  }
  ctx.on('session/event', (session, event) => {
    if (event.type !== 'turn/end') return
    let resolved
    try {
      resolved = resolveConfig(config)
    } catch (error) {
      warn(`auto push skipped: invalid live config: ${messageOf(error)}`)
      return
    }
    if (!resolved.autoPushOnTurnEnd) return
    void autoPush(session, resolved).catch(error => warn(`auto push failed: ${messageOf(error)}`))
  })

  // --- 一键自动配置：客户端把请求写进内部 autoConfig 字段，Host 执行
  // gh 检查/安装、GitHub 授权、仓库规划与首推。进度存放在 Host 内存中，
  // 浏览器轮询只读路由读取；不写 settings 文档，避免 loader/HMR 事务冲突。
  let autoConfigRunning = false
  let autoConfigLastId
  /** Live progress lives outside the settings/HMR transaction and is polled by the page. */
  const autoConfigStatuses = new Map()
  const autoConfigTokens = new Map()
  const autoConfigWaiters = new Map()
  async function publishAutoConfig(status) {
    if (typeof status?.id === 'string') {
      autoConfigStatuses.set(status.id, status)
      while (autoConfigStatuses.size > 20) {
        const oldest = autoConfigStatuses.keys().next().value
        if (oldest === undefined) break
        autoConfigStatuses.delete(oldest)
      }
    }
  }
  // The browser polls this read-only route while the confirmation dialog is
  // open. Keeping progress out of the settings document avoids the loader/HMR
  // transaction that otherwise rejects the first status write ("HMR
  // transactions cannot be nested") and leaves the dialog spinning forever.
  ctx.inject(['webServer'], (webCtx) => {
    const webServer = /** @type {any} */ (webCtx).webServer
    webCtx.effect(() => webServer.register({
      kind: 'exact',
      path: '/api/dsh-session-sync/auto-status',
      resource(request) {
        const id = new URL(request.url).searchParams.get('id') ?? ''
        const status = autoConfigStatuses.get(id) ?? null
        return new Response(JSON.stringify({ status }), {
          status: 200,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        })
      },
    }), `${PLUGIN_NAME}.auto-config.status-route`)
  })

  async function handleAutoConfigChoiceRoute(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const id = url.searchParams.get('id') ?? ''
      const token = url.searchParams.get('token') ?? ''
      if (id === '' || token === '' || autoConfigTokens.get(id) !== token) {
        sendJson(res, 403, { error: 'forbidden' })
        return
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'method not allowed' })
        return
      }
      const payload = await readJsonBody(req)
      if (payload?.action !== 'choose') {
        sendJson(res, 400, { error: 'unknown action' })
        return
      }
      const mode = payload.mode === 'later' ? 'later' : payload.mode === 'now' ? 'now' : ''
      if (mode === '') {
        sendJson(res, 400, { error: 'invalid mode' })
        return
      }
      const strategy = mode === 'now' ? payload.strategy : undefined
      if (mode === 'now' && !['remote', 'local', 'union'].includes(strategy)) {
        sendJson(res, 400, { error: 'invalid strategy' })
        return
      }
      const waiter = autoConfigWaiters.get(id)
      if (waiter === undefined) {
        sendJson(res, 409, { error: 'auto-config is not waiting for a sync choice' })
        return
      }
      autoConfigWaiters.delete(id)
      waiter.resolve(mode === 'later' ? { mode: 'later' } : { mode: 'now', strategy })
      sendJson(res, 200, { ok: true })
    } catch (error) {
      sendJson(res, 400, { error: messageOf(error) })
    }
  }

  ctx.inject(['webServer'], (webCtx) => {
    const webServer = /** @type {any} */ (webCtx).webServer
    webCtx.effect(() => webServer.register({
      kind: 'exact',
      path: '/api/dsh-session-sync/auto-config',
      handler: handleAutoConfigChoiceRoute,
    }), `${PLUGIN_NAME}.auto-config.choice-route`)
  })

  function waitForAutoSyncChoice(id, token) {
    return new Promise((resolve) => {
      autoConfigWaiters.set(id, { token, resolve })
    })
  }
  function maybeStartAutoConfig() {
    const parsed = parseAutoConfig(readConfig(config).autoConfig)
    if (parsed?.action !== 'start' || typeof parsed.id !== 'string' || parsed.id.length === 0) return
    if (autoConfigRunning || parsed.id === autoConfigLastId) return
    autoConfigLastId = parsed.id
    autoConfigRunning = true
    const autoToken = typeof parsed.token === 'string' ? parsed.token : ''
    if (autoToken !== '') autoConfigTokens.set(parsed.id, autoToken)
    const runCli = makeRunCli(ctx.subprocess, {
      graceMs: initial.graceMs,
      commandTimeoutMs: initial.commandTimeoutMs,
      maxOutputBytes: initial.maxOutputBytes,
    })
    const runStream = makeRunCliStreaming(ctx.subprocess, {
      graceMs: initial.graceMs,
      commandTimeoutMs: initial.commandTimeoutMs,
    })
    // Run outside the settings/HMR transaction that delivered this request:
    // writing the first status back inside that transaction is rejected as a
    // nested HMR change, which used to leave the UI stuck at "autorunning".
    setTimeout(() => {
      void runAutoConfigure({
        id: parsed.id,
        report: publishAutoConfig,
        // gh/brew do not need the sync worktree; using a directory that may not
        // exist yet would fail the spawn before PATH resolution is even tried.
        run: (args, opts = {}) => runCli(args, { ...opts, cwd: process.cwd() }),
        runStream: (args, opts, onData) => runStream(args, { ...opts, cwd: process.cwd() }, onData),
        getConfig: () => readConfig(config),
        waitForSyncChoice: async (requestId) => {
          // Requests created before the choice UI existed have no token and
          // must not hang; skip sync and let the user run manual sync later.
          if (autoToken === '') return { mode: 'later' }
          return waitForAutoSyncChoice(requestId, autoToken)
        },
        syncWithRemote: async (remote, strategy) => {
          const resolved = resolveConfig(config)
          const temporary = buildRuntime({ ...resolved, remote })
          const engine = /** @type {any} */ (temporary.engine)
          const pulled = await engine.pull({ suppressForks: true })
          if (pulled.ok !== true) throw new Error(pulled.error ?? 'pull failed')
          const forks = Array.isArray(pulled.forks) ? pulled.forks : []
          let resolvedForks = 0
          if (forks.length > 0 && strategy !== 'union') {
            if (typeof engine.resolveForks !== 'function') {
              throw new Error('this sync backend cannot resolve conflict choices automatically; choose auto union instead')
            }
            const decisions = forks.map(forkRel => ({
              localRel: forkOriginRel(forkRel),
              forkRel,
              choice: strategy === 'remote' ? 'remote' : 'local',
            }))
            const applied = await engine.resolveForks(decisions)
            if (applied.ok !== true) throw new Error(applied.error ?? 'conflict resolution failed')
            resolvedForks = applied.applied ?? decisions.length
          }
          const pushed = await engine.push()
          if (pushed.ok !== true) throw new Error(pushed.error ?? 'push failed')
          return {
            ok: true,
            head: pushed.head,
            strategy,
            pulled: pulled.pulled === true,
            forks: forks.length,
            resolvedForks,
          }
        },
        platform: process.platform,
        logger,
      }).catch((error) => {
        warn(`auto-config workflow failed: ${messageOf(error)}`)
      }).finally(() => {
        autoConfigRunning = false
        autoConfigWaiters.delete(parsed.id)
        autoConfigTokens.delete(parsed.id)
      })
    }, 100)
  }
  // --- 手动同步：一次比较、拉取、冲突选择、推送。状态与自动配置一样放在
  // Host 内存并经只读/带 token 的 HTTP 路由轮询；设置文档只承载启动请求。
  const manualSyncStatuses = new Map()
  const manualSyncTokens = new Map()
  const manualSyncWaiters = new Map()
  const manualSyncAllowed = new Map()
  let manualSyncRunning = false
  let manualSyncLastId

  /** Remove the `.remote-fork-*` marker from a fork filename to name its local sibling. */
  function forkOriginRel(forkRel) {
    const parts = forkRel.split('/')
    const base = parts.pop() ?? ''
    const local = base.replace(/\.remote-fork-\d{14}-[0-9a-z]{8}(?=\.|$)/iu, '')
    return [...parts, local].join('/')
  }

  /** Bounded, redacted textual preview for the conflict dialog. */
  function previewBytes(buffer) {
    if (buffer === undefined) return { text: '', binary: false, size: 0 }
    const sample = buffer.subarray(0, 8000)
    try {
      const decoded = new TextDecoder('utf-8', { fatal: true }).decode(sample)
      return { text: redactText(decoded).slice(0, 6000), binary: false, size: buffer.length }
    } catch {
      return { text: '', binary: true, size: buffer.length }
    }
  }

  /** Read both sides of each fork into a browser-safe conflict entry. */
  async function buildManualConflicts(forks) {
    const { repoDir } = currentRuntime()
    const entries = []
    for (const forkRel of forks.slice(0, 40)) {
      const localRel = forkOriginRel(forkRel)
      const localAbs = path.join(repoDir, ...localRel.split('/'))
      const forkAbs = path.join(repoDir, ...forkRel.split('/'))
      const [local, remote] = await Promise.all([
        readFile(localAbs).catch(() => undefined),
        readFile(forkAbs).catch(() => undefined),
      ])
      const localPreview = previewBytes(local)
      const remotePreview = previewBytes(remote)
      entries.push({
        path: localRel,
        forkPath: forkRel,
        localSize: localPreview.size,
        remoteSize: remotePreview.size,
        localPreview: localPreview.text,
        remotePreview: remotePreview.text,
        binary: localPreview.binary || remotePreview.binary,
        localHash: local === undefined ? undefined : createHash('sha256').update(local).digest('hex').slice(0, 12),
        remoteHash: remote === undefined ? undefined : createHash('sha256').update(remote).digest('hex').slice(0, 12),
      })
    }
    return entries
  }

  function manualConflictStrategy() {
    try {
      return resolveConfig(config).conflictStrategy
    } catch {
      return 'union'
    }
  }

  function publishManual(status) {
    if (typeof status?.id === 'string') {
      manualSyncStatuses.set(status.id, status)
      while (manualSyncStatuses.size > 20) {
        const oldest = manualSyncStatuses.keys().next().value
        if (oldest === undefined) break
        manualSyncStatuses.delete(oldest)
      }
    }
  }

  function waitForManualDecisions(id, token) {
    return new Promise((resolve, reject) => {
      manualSyncWaiters.set(id, { token, resolve, reject })
    })
  }

  function sendJson(res, code, value) {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(value))
  }

  async function readJsonBody(req, limit = 128 * 1024) {
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      size += chunk.length
      if (size > limit) throw new Error('request body too large')
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }

  async function handleManualSyncRoute(req, res) {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const id = url.searchParams.get('id') ?? ''
      const token = url.searchParams.get('token') ?? ''
      if (id === '' || token === '' || manualSyncTokens.get(id) !== token) {
        sendJson(res, 403, { error: 'forbidden' })
        return
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        sendJson(res, 200, { status: manualSyncStatuses.get(id) ?? null })
        return
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { error: 'method not allowed' })
        return
      }
      const payload = await readJsonBody(req)
      if (payload?.action === 'cancel') {
        const waiter = manualSyncWaiters.get(id)
        manualSyncWaiters.delete(id)
        waiter?.reject(new Error('manual sync cancelled by user'))
        sendJson(res, 200, { ok: true })
        return
      }
      if (payload?.action !== 'resolve') {
        sendJson(res, 400, { error: 'unknown action' })
        return
      }
      const allowed = manualSyncAllowed.get(id) ?? new Set()
      const decisions = Array.isArray(payload.decisions) ? payload.decisions : []
      for (const decision of decisions) {
        if (!allowed.has(`${decision?.localRel}\u0000${decision?.forkRel}`)) {
          sendJson(res, 400, { error: 'unknown conflict path' })
          return
        }
        if (!['both', 'local', 'remote'].includes(decision?.choice)) {
          sendJson(res, 400, { error: 'invalid choice' })
          return
        }
      }
      const waiter = manualSyncWaiters.get(id)
      if (waiter === undefined) {
        sendJson(res, 409, { error: 'manual sync is not waiting for decisions' })
        return
      }
      manualSyncWaiters.delete(id)
      waiter.resolve(decisions)
      sendJson(res, 200, { ok: true })
    } catch (error) {
      sendJson(res, 400, { error: messageOf(error) })
    }
  }

  ctx.inject(['webServer'], (webCtx) => {
    const webServer = /** @type {any} */ (webCtx).webServer
    webCtx.effect(() => webServer.register({
      kind: 'exact',
      path: '/api/dsh-session-sync/manual-sync',
      handler: handleManualSyncRoute,
    }), `${PLUGIN_NAME}.manual-sync.route`)
  })

  function maybeStartManualSync() {
    const request = parseAutoConfig(readConfig(config).manualSync)
    if (request?.action !== 'start' || typeof request.id !== 'string' || request.id.length === 0) return
    if (manualSyncRunning || request.id === manualSyncLastId) return
    if (typeof request.token !== 'string' || request.token.length === 0) return
    manualSyncLastId = request.id
    manualSyncRunning = true
    manualSyncTokens.set(request.id, request.token)
    setTimeout(() => {
      const engine = currentRuntime().engine
      void runManualSync({
        id: request.id,
        engine,
        report: (status) => publishManual({ ...status, conflictStrategy: manualConflictStrategy() }),
        buildConflicts: async (forks) => {
          const conflicts = await buildManualConflicts(forks)
          manualSyncAllowed.set(request.id, new Set(conflicts.map(entry => (
            `${entry.path}\u0000${entry.forkPath}`
          ))))
          return conflicts
        },
        waitForDecisions: (id) => waitForManualDecisions(id, request.token),
        logger,
      }).then((result) => {
        if (result.ok !== true) return
        manualSyncStatuses.set(request.id, {
          ...manualSyncStatuses.get(request.id),
          phase: 'done',
          message: '手动同步完成。',
          updatedAt: Date.now(),
        })
      }).catch((error) => {
        warn(`manual sync failed: ${messageOf(error)}`)
      }).finally(() => {
        manualSyncRunning = false
        manualSyncWaiters.delete(request.id)
      })
    }, 100)
  }

  // 周期拉取：间隔本身也是 live 字段；配置变更时重建定时器。
  let intervalTimer
  let intervalMinutes = -1
  function syncPullInterval() {
    let resolved
    try {
      resolved = resolveConfig(config)
    } catch (error) {
      warn(`periodic pull skipped: invalid live config: ${messageOf(error)}`)
      return
    }
    if (resolved.pullIntervalMinutes === intervalMinutes) return
    intervalMinutes = resolved.pullIntervalMinutes
    if (intervalTimer !== undefined) clearInterval(intervalTimer)
    intervalTimer = undefined
    if (intervalMinutes > 0) {
      intervalTimer = setInterval(() => {
        try {
          void currentRuntime().engine.pull().then(result => {
            if (!result.ok) warn(`periodic pull failed: ${result.error ?? 'unknown error'}`)
          }).catch(error => warn(`periodic pull failed: ${messageOf(error)}`))
        } catch (error) {
          warn(`periodic pull skipped: ${messageOf(error)}`)
        }
      }, intervalMinutes * 60_000)
    }
  }
  ctx.effect(() => () => {
    if (intervalTimer !== undefined) clearInterval(intervalTimer)
    intervalTimer = undefined
  }, `${PLUGIN_NAME}.periodic-pull`)
  let lastIgnoreArchived = initial.ignoreArchived === true
  let ignoreArchivedSyncTimer
  /**
   * A switch change is a configuration change the user expects to see at once:
   * mirror once (business state) and push once (sync). Debounce rapid toggles,
   * and skip network work when no remote is configured.
   */
  function maybeSyncAfterIgnoreArchivedChange() {
    const next = readConfig(config).ignoreArchived === true
    if (next === lastIgnoreArchived) return
    lastIgnoreArchived = next
    if (ignoreArchivedSyncTimer !== undefined) clearTimeout(ignoreArchivedSyncTimer)
    ignoreArchivedSyncTimer = setTimeout(() => {
      ignoreArchivedSyncTimer = undefined
      void (async () => {
        try {
          const runtime = currentRuntime()
          if (resolveConfig(config).remote.trim() === '') {
            const snapshot = await runtime.engine.status()
            logger.info(`ignoreArchived=${String(next)}: local mirror refreshed (${snapshot.dirty?.length ?? 0} dirty file(s); no remote configured)`)
            return
          }
          const pulled = await runtime.engine.pull({ suppressForks: true })
          if (pulled.ok !== true) {
            warn(`ignoreArchived sync failed during pull: ${pulled.error ?? 'unknown error'}`)
            return
          }
          const pushed = await runtime.engine.push()
          if (pushed.ok !== true) {
            warn(`ignoreArchived sync failed during push: ${pushed.error ?? 'unknown error'}`)
            return
          }
          logger.info(`ignoreArchived=${String(next)}: sync pulled ${pulled.pulled === true ? 'remote' : 'no remote changes'} and pushed ${pushed.head ?? ''}`)
        } catch (error) {
          warn(`ignoreArchived sync failed: ${messageOf(error)}`)
        }
      })()
    }, 150)
  }
  ctx.effect(() => () => {
    if (ignoreArchivedSyncTimer !== undefined) clearTimeout(ignoreArchivedSyncTimer)
    ignoreArchivedSyncTimer = undefined
  }, `${PLUGIN_NAME}.ignore-archived-sync`)

  const eventCtx = /** @type {any} */ (ctx)
  eventCtx.on('settings/document-updated', (ns) => {
    if (ns !== entryId) return
    syncPullInterval()
    maybeSyncAfterIgnoreArchivedChange()
    maybeStartAutoConfig()
    maybeStartManualSync()
  })
  syncPullInterval()

  // Service Provider — /sync 命令注册进宿主 commands 服务；其 handler 是消费面（Consumer）。
  if (initial.registerCommand) {
    ctx.commands.register({
      name: COMMAND_NAME,
      description: 'Cross-device session sync: status, pull/push the git mirror with keep-both conflict resolution, or diff against the last-fetched remote.',
      input: { hint: '[status | pull | push | diff | log | help]' },
      async handler(invocation) {
        return handleSyncCommand(invocation)
      },
    })
  }

  /**
   * /sync 命令处理器。
   * @param {import('@deepseek-ai/dsh-commands').CommandInvocation} invocation - 命令调用。
   * @returns {Promise<import('@deepseek-ai/dsh-commands').CommandResult>} 命令结果。
   */
  async function handleSyncCommand(invocation) {
    const { agent, rawInput, signal } = invocation
    const session = agent?.session
    const action = rawInput.trim().split(/\s+/u)[0]?.toLowerCase() || 'status'
    try {
      if (action === 'help' || (action !== 'status' && action !== 'pull' && action !== 'push' && action !== 'diff' && action !== 'log')) {
        return {
          kind: 'success',
          text: [
            'sync: usage — /sync [status | pull | push | diff | log | help]',
            '  status  show mirror state (default): branch, remote, ahead/behind, dirty, forks',
            '  pull    fetch + merge remote changes (keep-both; confirms first)',
            '  push    mirror + commit + push local changes (confirms first)',
            '  diff    uncommitted changes + HEAD..remote stat (read-only)',
            '  log     last commits in the sync repository',
            '  settings are edited in Plugins → Session Sync',
          ].join('\n'),
        }
      }
      const rt = currentRuntime()
      if (action === 'status') {
        const status = await rt.engine.status()
        let meta = {}
        try {
          meta = await ensureMeta()
        } catch {
          // 元数据只读失败不阻断状态展示。
        }
        return { kind: status.ok ? 'success' : 'error', text: renderStatus({ ...status, lastPullAt: meta.lastPullAt, lastPushAt: meta.lastPushAt }) }
      }
      if (action === 'diff') {
        const status = await rt.engine.status()
        return { kind: status.ok ? 'success' : 'error', text: renderDiff(status) }
      }
      if (action === 'log') {
        const status = await rt.engine.status()
        const lines = status.lastCommits.length > 0 ? status.lastCommits : ['(no commits yet)']
        return { kind: 'success', text: `sync: last commits in ${rt.repoDir}:\n${lines.map(line => `  ${line}`).join('\n')}` }
      }
      // pull / push：覆盖性操作必须经确认门（无回答者失败关闭）。
      const summary = action === 'push'
        ? 'Local session files will be mirrored, committed, and pushed to the sync remote (never force-pushed).'
        : 'Remote session changes will be merged into the local mirror with keep-both semantics (local kept, remote preserved as fork files).'
      const verdict = await confirmSync({ ctx, confirmVia: rt.resolved.confirmVia, action, summary }, agent, signal)
      if (!verdict.allowed) {
        const reason = verdict.reason ?? 'no confirmation answerer (fail closed)'
        logger.info(`sync ${action} denied (${verdict.channel}: ${reason})`)
        return { kind: 'error', text: `sync: cancelled: ${reason}` }
      }
      if (action === 'push') {
        const result = await rt.engine.push({ signal })
        if (session !== null && session !== undefined) {
          maybeAppendSessionEvent(session, SESSION_EVENTS.PUSH, {
            sessionId: session.id,
            ok: result.ok,
            error: result.error,
            pushed: result.pushed,
            mirrored: result.mirrored,
            deleted: result.deleted,
            head: result.head,
          }, eventGate, warn)
        }
        return { kind: result.ok ? 'success' : 'error', text: renderPush(result) }
      }
      const result = await rt.engine.pull({ signal })
      if (session !== null && session !== undefined) {
        maybeAppendSessionEvent(session, SESSION_EVENTS.PULL, {
          sessionId: session.id,
          ok: result.ok,
          error: result.error,
          pulled: result.pulled,
          merged: result.merged,
          adopted: result.adopted,
          appended: result.appended,
          diverged: result.diverged,
          forks: result.forks,
          head: result.head,
        }, eventGate, warn)
      }
      return { kind: result.ok ? 'success' : 'error', text: renderPull(result) }
    } catch (error) {
      const message = `sync: ${action || 'status'} failed: ${messageOf(error)}`
      logger.error(message)
      return { kind: 'error', text: message }
    }
  }

  // --- sync_* 模型工具（Consumer；tools 服务存在时才注册，随 fiber 卸载撤销）。
  if (initial.registerTools) {
    ctx.inject(['tools'], (toolCtx) => {
      toolCtx.tools.register(makeSyncStatusTool(() => currentRuntime().engine, ensureMeta))
      toolCtx.tools.register(makeSyncPullTool({ engine: () => currentRuntime().engine, ctx, confirmVia: () => currentRuntime().resolved.confirmVia, eventGate, logger }))
      toolCtx.tools.register(makeSyncPushTool({ engine: () => currentRuntime().engine, ctx, confirmVia: () => currentRuntime().resolved.confirmVia, eventGate, logger }))
    })
  }
}

export {
  // 复用/测试面：引擎、后端、纯函数与词汇。
  GitBackend,
  SyncEngine,
  EncryptedBackend,
  selectEncryptionMode,
  detectAge,
  ageEncrypt,
  ageDecrypt,
  encryptTree,
  decryptTree,
  mergeTrees,
  collectStatus,
  renderStatus,
  renderDiff,
  renderPull,
  renderPush,
  confirmSync,
  makeEventGate,
  maybeAppendSessionEvent,
  hasOpenTurn,
  openTurnFromProjection,
  resolveSessionRoot,
  resolveRepoDir,
  assertNestingSafe,
  sessionSyncDomainSpec,
  registryUnavailable,
  errorValue,
  // 跨平台 cwd 投影（#28）与符号链接诊断（#30）的复用/测试面。
  normalizeCwdMap,
  matchCwdMap,
  projectCwd,
  projectKey,
  projectedRelOf,
  planRestoreFile,
  canonicalizeProjectedFile,
  readProjectionState,
  readSessionHeader,
}
