// test/autoconfig.test.mjs — one-click GitHub setup workflow with scripted Host commands.
//
// No network, gh, brew, or GitHub account is touched here. The runner records
// the exact argv the Host would execute and the workflow reports phases through
// the same JSON status channel the settings page watches.

import test from 'node:test'
import assert from 'node:assert/strict'
import { parseAutoConfig, runAutoConfigure } from '../lib/autoconfig.mjs'

const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })

function harness(overrides = {}) {
  const reports = []
  const calls = []
  let remote = overrides.remote ?? ''
  let syncedRemote
  let syncedStrategy
  /** @type {any} */
  const base = {
    id: 'req-1',
    report: async (status) => { reports.push(status) },
    run: async (args) => {
      calls.push(args)
      const joined = args.join(' ')
      if (joined.startsWith('gh --version')) return ok('gh version 2.0.0\n')
      if (joined.startsWith('gh auth status')) return ok('Logged in to github.com\n')
      if (joined.startsWith('gh api user')) return ok('alice\n')
      if (joined.startsWith('gh repo view')) return { code: 1, stdout: '', stderr: 'not found' }
      if (joined.startsWith('gh repo create')) return ok('')
      return { code: 1, stdout: '', stderr: `unexpected ${joined}` }
    },
    runStream: async () => ({ code: 0, output: '' }),
    getConfig: () => ({ remote }),
    waitForSyncChoice: async () => ({ mode: 'now', strategy: 'union' }),
    syncWithRemote: async (value, strategy) => {
      syncedRemote = value
      syncedStrategy = strategy
      return { ok: true, head: 'abc123', forks: 0, resolvedForks: 0 }
    },
    platform: 'darwin',
    logger: { warn() {} },
  }
  return {
    deps: { ...base, ...overrides },
    reports,
    calls,
    getRemote: () => remote,
    getSyncedRemote: () => syncedRemote,
    getSyncedStrategy: () => syncedStrategy,
  }
}

test('parseAutoConfig accepts requests and rejects garbage', () => {
  assert.deepEqual(parseAutoConfig('{"action":"start","id":"x"}'), { action: 'start', id: 'x' })
  assert.equal(parseAutoConfig(''), undefined)
  assert.equal(parseAutoConfig('not json'), undefined)
  assert.equal(parseAutoConfig('[]'), undefined)
  assert.equal(parseAutoConfig(null), undefined)
})

test('auto-config creates a private repository, sets remote, and pushes', async () => {
  const { deps, reports, calls, getRemote, getSyncedRemote } = harness()
  const result = await runAutoConfigure(deps)
  assert.deepEqual(result, { ok: true })
  assert.equal(getRemote(), '')
  assert.equal(getSyncedRemote(), 'https://github.com/alice/dsh-chathistory.git')
  const created = calls.find(args => args.join(' ').startsWith('gh repo create'))
  assert.deepEqual(created, ['gh', 'repo', 'create', 'alice/dsh-chathistory', '--private'])
  assert.ok(reports.some(status => status.phase === 'configuring-remote'))
  assert.ok(reports.some(status => status.phase === 'choosing-sync'))
  assert.ok(reports.some(status => status.phase === 'syncing'))
  const done = reports.at(-1)
  assert.equal(done.phase, 'done')
  assert.match(done.message, /完成/u)
  assert.equal(done.remote, 'https://github.com/alice/dsh-chathistory.git')
  assert.equal(done.remoteToApply, 'https://github.com/alice/dsh-chathistory.git')
})

test('auto-config reuses an existing remote and never creates a repo', async () => {
  const { deps, reports, calls } = harness({ remote: 'https://github.com/alice/existing.git' })
  const result = await runAutoConfigure(deps)
  assert.deepEqual(result, { ok: true })
  assert.equal(calls.some(args => args[0] === 'gh' && args[1] === 'repo'), false)
  assert.ok(reports.some(status => status.phase === 'configuring-remote' && /保留/u.test(status.message)))
  assert.equal(reports.at(-1).phase, 'done')
})

test('missing gh without a package manager reports an actionable error', async () => {
  const reports = []
  const { deps } = harness({
    report: async (status) => { reports.push(status) },
    run: async (args) => {
      const joined = args.join(' ')
      if (joined === 'gh --version') return { code: 1, stdout: '', stderr: 'not found' }
      if (joined === 'brew --version') return { code: 1, stdout: '', stderr: 'not found' }
      throw new Error(`unexpected ${joined}`)
    },
  })
  const result = await runAutoConfigure(deps)
  assert.equal(result.ok, false)
  assert.match(result.error, /Homebrew/u)
  assert.equal(reports.at(-1).phase, 'error')
})

test('unauthenticated gh streams the one-time code, then proceeds', async () => {
  let statusCalls = 0
  const reports = []
  const { deps } = harness({
    report: async (status) => { reports.push(status) },
    run: async (args) => {
      const joined = args.join(' ')
      if (joined === 'gh --version') return ok('gh version 2.0.0\n')
      if (joined === 'gh auth status') {
        statusCalls += 1
        return statusCalls === 1 ? { code: 1, stdout: '', stderr: 'not logged in' } : ok('Logged in\n')
      }
      if (joined.startsWith('gh api user')) return ok('alice\n')
      if (joined.startsWith('gh repo view')) return ok('{}')
      throw new Error(`unexpected ${joined}`)
    },
    runStream: async (_args, _opts, onData) => {
      onData('! First copy your one-time code: ABCD-1234\nPress Enter to open github.com in your browser...\n')
      return { code: 0, output: 'authorized\n' }
    },
  })
  const result = await runAutoConfigure(deps)
  assert.deepEqual(result, { ok: true })
  const codeStatus = reports.find(status => status.code === 'ABCD-1234')
  assert.ok(codeStatus, 'the one-time code must be published')
  assert.equal(codeStatus.url, 'https://github.com/login/device')
  assert.equal(reports.at(-1).phase, 'done')
})

test('a failed sync surfaces as an error status', async () => {
  const { deps, reports } = harness({
    syncWithRemote: async () => ({ ok: false, error: 'remote rejected' }),
  })
  const result = await runAutoConfigure(deps)
  assert.equal(result.ok, false)
  assert.match(result.error, /remote rejected/u)
  assert.equal(reports.at(-1).phase, 'error')
})

test('makeRunCli forwards argv/cwd/env through ctx.subprocess and returns collected output', async () => {
  const { makeRunCli } = await import('../index.mjs')
  const calls = []
  const subprocess = {
    resolveExecutable: async (name) => `/opt/bin/${name}`,
    spawn: (spec) => {
      calls.push(spec)
      return {
        done: Promise.resolve({ exitCode: 0, signal: null }),
        collected: {
          stdout: { readFrom: () => ({ text: 'gh version 2.0.0\n' }) },
          stderr: { readFrom: () => ({ text: '' }) },
        },
      }
    },
  }
  const run = makeRunCli(/** @type {any} */ (subprocess), { graceMs: 1000, commandTimeoutMs: 5000, maxOutputBytes: 4096 })
  const result = await run(['gh', '--version'], { cwd: '/tmp/repo' })
  assert.deepEqual(result, { code: 0, stdout: 'gh version 2.0.0\n', stderr: '' })
  assert.deepEqual(calls[0].argv, ['/opt/bin/gh', '--version'])
  assert.equal(calls[0].cwd, '/tmp/repo')
  assert.equal(calls[0].env.NO_COLOR, '1')
  assert.equal(calls[0].env.GH_PROMPT_DISABLED, '1')
  assert.equal(calls[0].stdio.stdin, 'ignore')
})


test('auto-config forwards the chosen conflict strategy', async () => {
  for (const strategy of ['remote', 'local', 'union']) {
    const { deps, reports, getSyncedStrategy } = harness({
      waitForSyncChoice: async () => ({ mode: 'now', strategy }),
    })
    const result = await runAutoConfigure(deps)
    assert.deepEqual(result, { ok: true })
    assert.equal(getSyncedStrategy(), strategy)
    assert.equal(reports.at(-1).strategy, strategy)
    assert.equal(reports.at(-1).synced, true)
  }
})

test('choosing later configures the repo and remote but skips sync', async () => {
  const { deps, reports, calls, getSyncedRemote } = harness({
    waitForSyncChoice: async () => ({ mode: 'later' }),
  })
  const result = await runAutoConfigure(deps)
  assert.deepEqual(result, { ok: true })
  assert.equal(getSyncedRemote(), undefined)
  assert.ok(calls.some(args => args.join(' ').startsWith('gh repo create')))
  assert.ok(reports.some(status => status.phase === 'choosing-sync'))
  const done = reports.at(-1)
  assert.equal(done.phase, 'done')
  assert.equal(done.syncSkipped, true)
  assert.match(done.message, /跳过同步/u)
  assert.equal(done.remoteToApply, 'https://github.com/alice/dsh-chathistory.git')
})
