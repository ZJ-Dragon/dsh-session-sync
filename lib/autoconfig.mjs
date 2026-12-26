// lib/autoconfig.mjs — one-click GitHub setup orchestration.
//
// The browser page cannot spawn commands, so the settings form carries one
// internal JSON field (`autoConfig`): the client writes { action, id }. The
// Host keeps phase/status/log in memory and serves it on a read-only HTTP route;
// this module owns the workflow only, with the subprocess runner and temporary
// push runtime injected.
//
// Safety:
// - Every external action starts only after the client's confirmation dialog.
// - A pre-existing `remote` is never replaced; repo creation is skipped and the
//   current remote is used.
// - The created repository is private; install/auth output is redacted and
//   truncated before it can reach the settings field or logs.
// - Missing gh is installed only through the platform's own package manager
//   (Homebrew on macOS, winget on Windows). Other systems get an actionable
//   error instead of an improvised download.

import { redactText, sanitizeRemote } from './sanitize.mjs'

/** Internal Config field carrying the one-click request JSON (request only; progress is polled). */
export const AUTO_CONFIG_FIELD = 'autoConfig'

/** Default GitHub repository name; deliberately distinct from the plugin package name. */
export const AUTO_CONFIG_REPO = 'dsh-chathistory'

/** GitHub device-authorization page shown while gh waits for the user. */
export const GITHUB_DEVICE_URL = 'https://github.com/login/device'

const MAX_LOG_LINES = 40
const MAX_LOG_LINE = 500
const MAX_STATUS_BYTES = 16_000
const AUTH_TIMEOUT_MS = 300_000
const INSTALL_TIMEOUT_MS = 900_000
const COMMAND_TIMEOUT_MS = 120_000
const ANSI_RE = /\u001b\[[0-9;?]*[ -/]*[@-~]/gu

/**
 * Parse the internal control field.
 * @param {unknown} raw - JSON string or object.
 * @returns {{action?: string, id?: string, phase?: string, [key: string]: unknown}|undefined} Parsed value.
 */
export function parseAutoConfig(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  try {
    const value = JSON.parse(raw)
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
    return value
  } catch {
    return undefined
  }
}

/** Strip ANSI color codes (gh writes them even when piped). */
function plain(text) {
  return String(text).replace(ANSI_RE, '')
}

/**
 * Run the one-click setup.
 *
 * @param {object} deps - Host wiring.
 * @param {string} deps.id - Request id from the client (echoed in every status).
 * @param {(status: object) => Promise<void>} deps.report - Persist one status update.
 * @param {(args: string[], opts?: object) => Promise<{code: number, stdout?: string, stderr?: string}>} deps.run - Collected command runner.
 * @param {(args: string[], opts: object, onData: (text: string) => void) => Promise<{code: number, output?: string}>} deps.runStream - Streaming command runner.
 * @param {() => object} deps.getConfig - Current plain plugin config.
 * @param {(id: string) => Promise<{mode: 'now'|'later', strategy?: 'remote'|'local'|'union'}>} deps.waitForSyncChoice - Ask the browser after login whether to sync now and with which conflict strategy.
 * @param {(remote: string, strategy: 'remote'|'local'|'union') => Promise<object>} deps.syncWithRemote - Pull + resolve + push through a temporary runtime using this remote; does not persist it.
 * @param {string} deps.platform - `process.platform`.
 * @param {{warn: Function}} [deps.logger] - Optional logger.
 * @returns {Promise<{ok: boolean, error?: string}>} Settlement; never throws for expected failures.
 */
export async function runAutoConfigure(deps) {
  const { id, report, run, runStream, getConfig, waitForSyncChoice, syncWithRemote, platform, logger } = deps
  /** @type {string[]} */
  const log = []
  let chain = Promise.resolve()
  let lastAuthCode

  const record = (text) => {
    for (const rawLine of plain(text).split('\n')) {
      const line = redactText(rawLine.trim()).slice(0, MAX_LOG_LINE)
      if (line === '') continue
      log.push(line)
      if (log.length > MAX_LOG_LINES) log.splice(0, log.length - MAX_LOG_LINES)
    }
  }

  /**
   * Serialize status writes so a later phase cannot arrive before an earlier one.
   * @param {string} phase - Machine phase.
   * @param {string} message - Human message.
   * @param {object} [extra] - Additional status fields.
   * @returns {Promise<void>}
   */
  const emit = (phase, message, extra = {}) => {
    const status = {
      id,
      phase,
      message,
      updatedAt: Date.now(),
      log: [...log],
      ...extra,
    }
    let encoded = JSON.stringify(status)
    if (encoded.length > MAX_STATUS_BYTES) {
      const trim = { ...status, log: status.log.slice(-10) }
      encoded = JSON.stringify(trim)
    }
    chain = chain.then(() => report(JSON.parse(encoded))).catch((error) => {
      logger?.warn(`auto-config status write failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    return chain
  }

  /**
   * Run one collected command and reject a non-zero exit.
   * @param {string[]} args - Complete argv (first item is the executable name).
   * @param {object} [opts] - Runner options.
   * @returns {Promise<{code: number, stdout: string, stderr: string}>}
   */
  async function must(args, opts = {}) {
    const result = await run(args, { timeoutMs: COMMAND_TIMEOUT_MS, ...opts })
    if (result.code !== 0) {
      record(`$ ${args.join(' ')}`)
      record(result.stderr ?? '')
      record(result.stdout ?? '')
      const detail = redactText(String(result.stderr ?? '').trim().split('\n').slice(-3).join(' | ') || `exit ${result.code}`)
      throw new Error(`${args[0]} ${args[1] ?? ''} failed: ${detail}`)
    }
    return { code: result.code, stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') }
  }

  /** Ensure gh exists, installing it only through the platform package manager. */
  async function ensureGh() {
    let probe
    try {
      probe = await run(['gh', '--version'], { timeoutMs: 30_000 })
    } catch {
      probe = { code: 1, stdout: '', stderr: 'gh not found' }
    }
    if (probe.code === 0) {
      record(plain(String(probe.stdout ?? '')).trim().split('\n')[0] ?? 'gh found')
      return
    }
    await emit('installing', '未找到 gh，准备通过系统包管理器安装…')
    if (platform === 'darwin') {
      let brew
      try {
        brew = await run(['brew', '--version'], { timeoutMs: 30_000 })
      } catch {
        brew = { code: 1 }
      }
      if (brew.code !== 0) {
        throw new Error('未找到 gh，且没有 Homebrew。请先安装 Homebrew（https://brew.sh）或手动安装 GitHub CLI。')
      }
      await emit('installing', '正在通过 Homebrew 安装 gh，可能需要几分钟…')
      const installed = await run(['brew', 'install', 'gh'], {
        timeoutMs: INSTALL_TIMEOUT_MS,
        onOutput: (text) => record(text),
      })
      if (installed.code !== 0) {
        throw new Error('Homebrew 安装 gh 失败；请检查网络或手动执行 `brew install gh`。')
      }
    } else if (platform === 'win32') {
      const installed = await run(['winget', 'install', '--id', 'GitHub.cli', '-e', '--silent', '--accept-package-agreements', '--accept-source-agreements'], {
        timeoutMs: INSTALL_TIMEOUT_MS,
        onOutput: (text) => record(text),
      })
      if (installed.code !== 0) {
        throw new Error('winget 安装 GitHub CLI 失败；请手动安装 gh 后重试。')
      }
    } else {
      throw new Error('未找到 gh。请先用系统包管理器安装 GitHub CLI（如 apt install gh / dnf install gh）后重试。')
    }
    const again = await run(['gh', '--version'], { timeoutMs: 30_000 })
    if (again.code !== 0) throw new Error('gh 安装后仍无法执行；请打开新终端确认 PATH 后重试。')
    record(plain(String(again.stdout ?? '')).trim().split('\n')[0] ?? 'gh installed')
  }

  /** Ensure the current gh account is authenticated. */
  async function ensureAuth() {
    const status = await run(['gh', 'auth', 'status'], { timeoutMs: 30_000 })
    if (status.code === 0) {
      await emit('checking', 'GitHub 账户已登录。')
      return
    }
    await emit('authenticating', '未登录 GitHub。正在启动浏览器授权；请在弹出的页面输入一次性代码。', {
      url: GITHUB_DEVICE_URL,
    })
    const result = await runStream([
      'gh', 'auth', 'login',
      '--hostname', 'github.com',
      '--git-protocol', 'https',
      '--web',
    ], { timeoutMs: AUTH_TIMEOUT_MS }, (text) => {
      record(text)
      const match = plain(text).match(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/u)
      if (match === null || match[0] === lastAuthCode) return
      lastAuthCode = match[0]
      void emit('authenticating', `在 GitHub 页面输入一次性代码 ${lastAuthCode}。`, {
        code: lastAuthCode,
        url: GITHUB_DEVICE_URL,
      })
    })
    if (result.code !== 0) {
      record(result.output ?? '')
      throw new Error('GitHub 授权未完成；请重新点击一键配置，或先在终端执行 `gh auth login`。')
    }
    const verify = await run(['gh', 'auth', 'status'], { timeoutMs: 30_000 })
    if (verify.code !== 0) throw new Error('GitHub 授权结束后仍未登录，请重新尝试。')
    await emit('authenticating', 'GitHub 账户已登录。')
  }

  try {
    if (typeof id !== 'string' || id.length === 0) throw new Error('missing auto-config request id')
    await emit('checking', '检查本机 gh 与 GitHub 账户…')
    await ensureGh()
    await ensureAuth()

    try {
      await run(['gh', 'auth', 'setup-git'], { timeoutMs: 30_000 })
    } catch {
      // HTTPS push can still work through gh's credential helper configuration.
    }
    const user = await must(['gh', 'api', 'user', '--jq', '.login'])
    const login = user.stdout.trim().split('\n').filter(Boolean).at(-1) ?? ''
    if (login === '') throw new Error('无法读取 GitHub 登录名；请检查 gh auth status。')
    record(`GitHub user: ${login}`)

    // The login is done; ask how the first sync should treat an existing remote.
    // Even a later-sync choice still creates/configures the repository below.
    await emit('choosing-sync', 'GitHub 已登录。选择首次同步方式。')
    const requestedChoice = typeof waitForSyncChoice === 'function'
      ? await waitForSyncChoice(id)
      : { mode: 'now', strategy: 'union' }
    const mode = requestedChoice?.mode === 'later' ? 'later' : 'now'
    /** @type {'remote'|'local'|'union'} */
    const strategy = requestedChoice?.strategy === 'remote'
      ? 'remote'
      : requestedChoice?.strategy === 'local'
        ? 'local'
        : 'union'

    const current = getConfig()
    let remote = typeof current.remote === 'string' ? current.remote.trim() : ''
    let repo
    if (remote === '') {
      repo = `${login}/${AUTO_CONFIG_REPO}`
      await emit('creating-repo', `检查 GitHub 仓库 ${repo}…`, { repo })
      const viewed = await run(['gh', 'repo', 'view', repo, '--json', 'name'], { timeoutMs: COMMAND_TIMEOUT_MS })
      if (viewed.code !== 0) {
        await emit('creating-repo', `创建私有仓库 ${repo}…`, { repo })
        const created = await run(['gh', 'repo', 'create', repo, '--private'], { timeoutMs: COMMAND_TIMEOUT_MS })
        if (created.code !== 0) {
          record(String(created.stderr ?? ''))
          throw new Error(`创建 GitHub 仓库 ${repo} 失败；请确认 gh 权限与网络。`)
        }
      }
      remote = `https://github.com/${repo}.git`
      await emit('configuring-remote', '使用新建仓库；remote 将在完成后写回设置。', {
        repo,
        remote: sanitizeRemote(remote),
      })
    } else {
      await emit('configuring-remote', '检测到已有 remote，保留它并用于同步。', {
        remote: sanitizeRemote(remote),
      })
    }

    if (mode === 'later') {
      await emit('done', '自动配置完成：GitHub 已连接，仓库与 remote 已配置，已跳过同步；稍后可手动同步。', {
        remote: sanitizeRemote(remote),
        ...(repo === undefined ? {} : { remoteToApply: remote }),
        ...(repo === undefined ? {} : { repo }),
        syncSkipped: true,
      })
      return { ok: true }
    }

    const strategyLabel = strategy === 'remote'
      ? '云端覆盖本地（冲突取云端）'
      : strategy === 'local'
        ? '本地覆盖云端（冲突取本地）'
        : '自动取并集'
    await emit('syncing', `执行首次同步：${strategyLabel}…`, {
      remote: sanitizeRemote(remote),
      ...(repo === undefined ? {} : { repo }),
      strategy,
    })
    const synced = await syncWithRemote(remote, strategy)
    if (synced.ok !== true) throw new Error(synced.error ?? 'sync failed')
    await emit('done', `自动配置完成：GitHub 已连接，首次同步已完成（${strategyLabel}）。`, {
      remote: sanitizeRemote(remote),
      // Only the URL this workflow created is safe to persist. An existing
      // remote is never replaced; the client leaves it untouched.
      ...(repo === undefined ? {} : { remoteToApply: remote }),
      ...(repo === undefined ? {} : { repo }),
      strategy,
      synced: true,
      head: synced.head,
      forks: synced.forks ?? 0,
      resolvedForks: synced.resolvedForks ?? 0,
    })
    return { ok: true }
  } catch (error) {
    const message = redactText(error instanceof Error ? error.message : String(error)).slice(0, 1000)
    record(message)
    await emit('error', message, { error: message })
    logger?.warn(`auto-config failed: ${message}`)
    return { ok: false, error: message }
  }
}
