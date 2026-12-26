// lib/manual-sync.mjs — one manual sync gesture: compare, pull, optionally
// resolve conflicts in the browser, then push once.
//
// The automatic pull never loses bytes: every remote sibling is kept in a
// `.remote-fork-*` file next to the local version. This runner turns those
// forks into a user choice (both/local/remote) and only then commits and pushes.
// It owns no DSH service; the engine, status callback, conflict reader and
// decision waiter are injected.

/**
 * Run one manual sync.
 *
 * @param {object} deps - Host wiring.
 * @param {string} deps.id - Manual-sync request id.
 * @param {(status: object) => Promise<void>|void} deps.report - Publish one phase/status.
 * @param {{
 *   status: () => Promise<object>,
 *   pull: (opts?: object) => Promise<object>,
 *   resolveForks: (decisions: object[]) => Promise<object>,
 *   push: (opts?: object) => Promise<object>,
 * }} deps.engine - Current sync engine.
 * @param {(forks: string[]) => Promise<object[]>} deps.buildConflicts - Read fork/local previews for the dialog.
 * @param {(id: string) => Promise<object[]>} deps.waitForDecisions - Resolve when the browser posts choices.
 * @param {{info?: Function, warn?: Function}} [deps.logger] - Optional logger.
 * @returns {Promise<{ok: boolean, error?: string, conflicts?: object[], pushed?: boolean}>} Settlement.
 */
export async function runManualSync(deps) {
  const { id, report, engine, buildConflicts, waitForDecisions, logger } = deps
  const emit = async (phase, message, extra = {}) => {
    await report({ id, phase, message, updatedAt: Date.now(), ...extra })
  }

  try {
    await emit('diffing', '比较本地工作树与会话差异…')
    const diff = await engine.status()
    await emit('diffing', diff.ok === false ? '当前状态不可用，继续拉取。' : '差异比对完成。', {
      diff: {
        ok: diff.ok,
        branch: diff.branch,
        remote: diff.remote,
        head: diff.head,
        remoteHead: diff.remoteHead,
        ahead: diff.ahead,
        behind: diff.behind,
        dirty: diff.dirty,
        diffStat: diff.diffStat,
        lastCommits: diff.lastCommits,
        mergeInProgress: diff.mergeInProgress,
      },
    })

    await emit('pulling', '拉取远端并按 append-only 语义合并…')
    const pulled = await engine.pull({ suppressForks: true })
    if (pulled.ok !== true) throw new Error(pulled.error ?? 'pull failed')
    const forks = Array.isArray(pulled.forks) ? pulled.forks : []
    let conflicts = []
    if (forks.length > 0) {
      conflicts = await buildConflicts(forks)
      await emit('conflicts', `发现 ${conflicts.length} 个冲突文件，请选择保留哪一侧。`, {
        diff: diffSnapshot(diff),
        pull: pullSnapshot(pulled),
        conflicts,
      })
      const decisions = await waitForDecisions(id)
      await emit('resolving', '应用冲突选择…', { total: conflicts.length })
      const resolved = await engine.resolveForks(decisions)
      if (resolved.ok !== true) throw new Error(resolved.error ?? 'conflict resolution failed')
    }

    await emit('pushing', '提交并推送同步结果…', {
      diff: diffSnapshot(diff),
      pull: pullSnapshot(pulled),
      ...(conflicts.length === 0 ? {} : { conflicts }),
    })
    const pushed = await engine.push()
    if (pushed.ok !== true) throw new Error(pushed.error ?? 'push failed')
    await emit('done', '手动同步完成。', {
      diff: diffSnapshot(diff),
      pull: pullSnapshot(pulled),
      pushed: true,
      head: pushed.head,
      remote: pushed.remote,
      ...(conflicts.length === 0 ? {} : { conflicts }),
    })
    return { ok: true, conflicts, pushed: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger?.warn?.(`manual sync failed: ${message}`)
    await emit('error', message, { error: message })
    return { ok: false, error: message }
  }
}

/** Compact status fields sent to the browser (no raw credentials). */
function diffSnapshot(diff) {
  if (diff === null || typeof diff !== 'object') return undefined
  return {
    ok: diff.ok,
    branch: diff.branch,
    remote: diff.remote,
    head: diff.head,
    remoteHead: diff.remoteHead,
    ahead: diff.ahead,
    behind: diff.behind,
    dirty: diff.dirty,
    diffStat: diff.diffStat,
    lastCommits: diff.lastCommits,
    mergeInProgress: diff.mergeInProgress,
  }
}

/** Pull counters safe to display; fork paths are already repository-relative. */
function pullSnapshot(pulled) {
  return {
    ok: pulled.ok,
    pulled: pulled.pulled,
    merged: pulled.merged,
    adopted: pulled.adopted,
    appended: pulled.appended,
    diverged: pulled.diverged,
    forks: pulled.forks,
    restored: pulled.restored,
  }
}
