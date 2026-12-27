// test/session-fork.test.mjs — DSH 0.4 会话级 fork 数据路径（SessionData）回归。
//
// handleForks 的会话级 fork 从 `ctx.sessions.fork(session)` 迁到 0.4 的
// `readonlyView().fork` + `prepare/flush/enter/announce`。本套件用真实的
// SessionStore + SessionData provider 驱动 `forkLiveSession`，断言子会话
// 继承了父前缀、拿到了新 id、通知可以追加，并且旧宿主的同步 fork 仍可用。
// @module dsh-session-sync/test/session-fork

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjection from '@deepseek-ai/dsh-session-projection'
import { SessionId } from '@deepseek-ai/dsh-session'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { forkLiveSession, injectForkNotice } from '../index.mjs'

/** 用真实 0.4 SessionData 路径创建一个带首条消息的 live 会话。 */
async function createSession(ctx, id, withEvent) {
  const data = await ctx.sessionData.create(SessionId(id))
  const session = ctx.sessions.prepare(data, { mode: 'create' })
  await data.flush()
  ctx.sessions.enter(session)
  ctx.sessions.announce(session)
  if (withEvent) {
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'hello from parent' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
  }
  return session
}

/** 挂载真实 0.4 会话存储栈（内存数据，无持久化）。 */
async function mountHost() {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(PersistedSessionData)
  await ctx.plugin(SessionProjection)
  return ctx
}

test('0.4 fork inherits the parent prefix and publishes a live child', async (t) => {
  const ctx = await mountHost()
  t.after(() => ctx.fiber.dispose())
  const parent = await createSession(ctx, 'session-parent-fork', true)

  const child = await forkLiveSession(ctx, parent)
  assert.notEqual(child.id, parent.id)
  assert.equal(child.inheritedEventCount, 1, 'the child inherits the [0..at] parent prefix')
  assert.equal(ctx.sessions.get(child.id), child, 'the child is entered and announced')

  const childEvents = await child.readEvents()
  assert.equal(childEvents[0].type, 'user/message')
  assert.equal((await parent.readEvents()).length, 1, 'the parent log is unchanged')

  injectForkNotice(child, ['sessions/p/s1/s1.jsonl.remote-fork-20260101000000-aaaaaaaa'], parent.id)
  const events = await child.readEvents()
  const notice = events.at(-1)
  assert.ok(notice, 'the child must retain its notice')
  assert.equal(notice.type, 'user/message')
  assert.equal(/** @type {any} */ (notice.data).source.kind, 'dsh-session-sync')
})

test('a session with no stored event cannot be forked', async (t) => {
  const ctx = await mountHost()
  t.after(() => ctx.fiber.dispose())
  const parent = await createSession(ctx, 'session-empty-fork', false)
  await assert.rejects(forkLiveSession(ctx, parent), /no stored event to fork/u)
})

test('older hosts keep the synchronous SessionStore.fork path', async () => {
  const sentinel = { id: 'legacy-child' }
  const ctx = { sessions: { fork: (parent) => (parent.legacy === true ? sentinel : undefined) } }
  assert.equal(await forkLiveSession(ctx, { legacy: true }), sentinel)
})
