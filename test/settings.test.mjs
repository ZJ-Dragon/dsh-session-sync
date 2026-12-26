// test/settings.test.mjs — live settings surface for the Plugins page.
//
// The Host marks every volatile Config field, so dsh-settings exposes it and the
// browser page edits it through the settings namespace. These tests pin the two
// seams the page depends on: Config wrappers unwrap to plain values, and the
// sync_* tools accept lazy engine getters so a settings change can rebuild the
// engine without remounting the plugin.

import test from 'node:test'
import assert from 'node:assert/strict'
import * as plugin from '../index.mjs'

const { Config, readConfig, resolveConfig, makeSyncStatusTool, makeSyncPullTool, makeSyncPushTool } = plugin

test('volatile Config fields expose live references and plain snapshots', () => {
  const parsed = new Config({ remote: 'git@example.com:me/sessions.git', durabilityTimeoutMs: 1234, backend: 'encrypted', sessionRoot: '/tmp/sessions', repoDir: '/tmp/repo' })
  assert.equal(typeof parsed.remote, 'object')
  assert.equal(typeof parsed.remote.get, 'function')
  assert.equal(parsed.remote.get(), 'git@example.com:me/sessions.git')

  const plain = readConfig(parsed)
  assert.equal(plain.remote, 'git@example.com:me/sessions.git')
  assert.equal(plain.durabilityTimeoutMs, 1234)
  assert.equal(plain.backend, 'encrypted')

  const resolved = resolveConfig(/** @type {any} */ (parsed))
  assert.equal(resolved.remote, 'git@example.com:me/sessions.git')
  assert.equal(resolved.durabilityTimeoutMs, 1234)
  assert.equal(resolved.backend, 'encrypted')
  assert.equal(resolved.conflictStrategy, 'union')
  assert.equal(resolveConfig(/** @type {any} */ ({ conflictStrategy: 'remote', sessionRoot: '/tmp/sessions', repoDir: '/tmp/repo' })).conflictStrategy, 'remote')
  assert.equal(resolveConfig(/** @type {any} */ ({ ignoreArchived: true, sessionRoot: '/tmp/sessions', repoDir: '/tmp/repo' })).ignoreArchived, true)
})

test('readConfig accepts plain Config objects used by tests and older callers', () => {
  const plain = readConfig({ remote: 'git@example.com:me/sessions.git', branch: 'main' })
  assert.deepEqual(plain, { remote: 'git@example.com:me/sessions.git', branch: 'main' })
  assert.equal(resolveConfig({ durabilityTimeoutMs: 0, sessionRoot: '/tmp/sessions', repoDir: '/tmp/repo' }).durabilityTimeoutMs, 0)
})

test('sync_status accepts a lazy engine getter', async () => {
  let calls = 0
  const status = {
    ok: true, branch: 'main', remote: '<unset>', ahead: 0, behind: 0,
    dirty: [], forks: [], diffStat: '', mergeInProgress: false, lastCommits: [],
  }
  const tool = makeSyncStatusTool(() => {
    calls += 1
    return { status: async () => status }
  }, async () => ({}))
  const result = await tool.execute({}, {})
  assert.equal(calls, 1)
  assert.equal(result.ok, true)
  assert.equal(result.branch, 'main')
})

test('sync_pull and sync_push read the engine and confirmation channel lazily', async () => {
  let engineCalls = 0
  let confirmCalls = 0
  const engine = {
    pull: async () => ({ ok: true, pulled: false }),
    push: async () => ({ ok: true, pushed: false }),
  }
  const common = {
    engine: () => { engineCalls += 1; return engine },
    ctx: {
      get: (name) => name === 'userQuestions' ? {
        ask: async () => ({ answers: [{ id: 'session-sync-confirm', selected: ['Pull'] }] }),
      } : undefined,
    },
    confirmVia: () => { confirmCalls += 1; return 'userQuestions' },
    eventGate: () => ({ append: false, ignorable: false }),
    logger: { warn() {} },
  }
  const pull = makeSyncPullTool(common)
  const push = makeSyncPushTool({ ...common, ctx: { get: (name) => name === 'userQuestions' ? {
    ask: async () => ({ answers: [{ id: 'session-sync-confirm', selected: ['Push'] }] }),
  } : undefined } })
  assert.equal((await pull.execute({}, { agent: { session: null } })).ok, true)
  assert.equal((await push.execute({}, { agent: { session: null } })).ok, true)
  assert.equal(engineCalls, 2)
  assert.equal(confirmCalls, 2)
})
