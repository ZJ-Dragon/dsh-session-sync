// test/manual-sync.test.mjs — manual sync orchestration with a scripted engine.
//
// The real engine is covered by engine.test.mjs; this suite pins the dialog
// contract: diff -> pull -> optional conflict choices -> resolve -> push.

import test from 'node:test'
import assert from 'node:assert/strict'
import { runManualSync } from '../lib/manual-sync.mjs'

function harness(overrides = {}) {
  const reports = []
  const calls = []
  const deps = {
    id: 'ms-1',
    report: async (status) => { reports.push(status) },
    engine: {
      status: async () => ({ ok: true, branch: 'main', remote: 'https://example/repo', head: 'a', remoteHead: 'b', ahead: 1, behind: 2, dirty: ['sessions/x'], diffStat: '1 file changed', lastCommits: ['a x'], mergeInProgress: false }),
      pull: async () => ({ ok: true, pulled: true, merged: true, adopted: 1, appended: 0, diverged: 0, forks: [], restored: 2 }),
      resolveForks: async (decisions) => { calls.push(['resolveForks', decisions]); return { ok: true, head: 'c', restored: 1, applied: decisions.length } },
      push: async () => ({ ok: true, pushed: true, head: 'c', remote: 'https://example/repo' }),
    },
    buildConflicts: async (forks) => forks.map(fork => ({
      path: fork.replace(/\.remote-fork-\d{14}-[0-9a-z]{8}(?=\.|$)/iu, ''),
      forkPath: fork,
      localSize: 10,
      remoteSize: 20,
      localPreview: 'local',
      remotePreview: 'remote',
      binary: false,
    })),
    waitForDecisions: async () => [{ localRel: 'sessions/x/f.jsonl', forkRel: 'sessions/x/f.jsonl.remote-fork-20260101000000-a1b2c3d4', choice: 'both' }],
    logger: { warn() {}, info() {} },
  }
  return { deps: { ...deps, ...overrides }, reports, calls }
}

test('manual sync without conflicts reports diff, pulls, and pushes', async () => {
  const { deps, reports, calls } = harness()
  const result = await runManualSync(deps)
  assert.deepEqual(result, { ok: true, conflicts: [], pushed: true })
  assert.deepEqual(calls, [])
  assert.deepEqual(reports.map(status => status.phase), ['diffing', 'diffing', 'pulling', 'pushing', 'done'])
  assert.equal(reports[1].diff.behind, 2)
  assert.equal(reports.at(-1).head, 'c')
})

test('manual sync pauses on forks and applies the chosen decisions before pushing', async () => {
  const fork = 'sessions/x/f.jsonl.remote-fork-20260101000000-a1b2c3d4'
  const { deps, reports, calls } = harness({
    engine: {
      status: async () => ({ ok: true, branch: 'main', remote: 'https://example/repo', ahead: 0, behind: 1, dirty: [], diffStat: '', lastCommits: [] }),
      pull: async () => ({ ok: true, pulled: true, merged: true, adopted: 0, appended: 1, diverged: 0, forks: [fork], restored: 1 }),
      resolveForks: async (decisions) => { calls.push(['resolveForks', decisions]); return { ok: true, head: 'resolved', restored: 1, applied: 1 } },
      push: async () => ({ ok: true, pushed: true, head: 'resolved' }),
    },
  })
  const result = await runManualSync(deps)
  assert.deepEqual(result, { ok: true, conflicts: [{
    path: 'sessions/x/f.jsonl', forkPath: fork, localSize: 10, remoteSize: 20,
    localPreview: 'local', remotePreview: 'remote', binary: false,
  }], pushed: true })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'resolveForks')
  assert.equal(calls[0][1][0].choice, 'both')
  assert.ok(reports.some(status => status.phase === 'conflicts'))
  assert.equal(reports.at(-1).phase, 'done')
})

test('cancelling while waiting for choices reports an error and never pushes', async () => {
  const fork = 'sessions/x/f.jsonl.remote-fork-20260101000000-a1b2c3d4'
  let pushed = false
  const { deps, reports } = harness({
    engine: {
      status: async () => ({ ok: true, ahead: 0, behind: 1, dirty: [], diffStat: '', lastCommits: [] }),
      pull: async () => ({ ok: true, pulled: true, merged: true, forks: [fork] }),
      resolveForks: async () => ({ ok: true }),
      push: async () => { pushed = true; return { ok: true } },
    },
    waitForDecisions: async () => { throw new Error('manual sync cancelled by user') },
  })
  const result = await runManualSync(deps)
  assert.equal(result.ok, false)
  assert.match(result.error, /cancelled/u)
  assert.equal(pushed, false)
  assert.equal(reports.at(-1).phase, 'error')
})
