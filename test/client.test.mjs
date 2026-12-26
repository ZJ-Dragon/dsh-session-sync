// test/client.test.mjs — the browser half's registration seam without a browser.
//
// client.js is plain ESM loaded by the DSH Client Module Loader. This test runs
// its factory with a React stub, then exercises apply(): the settings read must
// be deferred until the Plugins page declares plugins.bundle.config, and the
// registration must use the bundle package name as its key.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

function loadClient() {
  const React = {
    createElement: () => null,
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
  }
  const state = { spec: undefined }
  const window = {
    __ModuleLoader__: {
      load(spec) { state.spec = spec },
    },
  }
  runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), {
    window,
    console,
  })
  assert.ok(state.spec, 'client.js must call window.__ModuleLoader__.load')
  return { spec: state.spec, React }
}

test('client.js registers the Settings section and Plugins config page, deferring config reads', () => {
  const { spec, React } = loadClient()
  assert.equal(spec.id, '@zenux/dsh-session-sync')
  const plugin = spec.factory((name) => {
    assert.equal(name, 'react')
    return React
  })
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'configForms', 'locale'])

  const calls = { inject: [], register: [], get: 0, locale: 0 }
  const injectCallbacks = []
  const ctx = {
    effect(fn) {
      const disposer = fn()
      return disposer
    },
    locale: {
      register(ns, dict) {
        calls.locale += 1
        assert.equal(ns, 'dsh-session-sync')
        assert.equal(typeof dict.zh, 'object')
        assert.equal(typeof dict.en, 'object')
        return () => {}
      },
      bind(ns) {
        assert.equal(ns, 'dsh-session-sync')
        return (key) => key
      },
    },
    configForms: {
      get(id) {
        calls.get += 1
        assert.equal(id, 'session-sync')
        return { getSnapshot: () => ({}), subscribe: () => () => {}, mutate: async () => true }
      },
    },
    slots: {
      inject(key, callback) {
        calls.inject.push(key)
        injectCallbacks.push(callback)
        return () => {}
      },
      register(options, component) {
        calls.register.push({ options, component })
        return () => {}
      },
    },
  }

  plugin.apply(ctx)
  assert.deepEqual(Array.from(calls.inject), ['settings.section', 'settings.section.icon', 'plugins.bundle.config'])
  assert.equal(calls.get, 0, 'the config form must not be read before the slots exist')
  assert.equal(calls.locale, 1)

  for (const callback of injectCallbacks) {
    assert.equal(typeof callback, 'function')
    const disposer = callback()
    assert.equal(typeof disposer, 'function')
  }
  assert.equal(calls.get, 2)
  assert.equal(calls.register.length, 3)
  const section = calls.register.find(entry => entry.options.name === 'settings.section')
  const icon = calls.register.find(entry => entry.options.name === 'settings.section.icon')
  const bundle = calls.register.find(entry => entry.options.name === 'plugins.bundle.config')
  assert.equal(section.options.id, 'session-sync')
  assert.equal(typeof section.options.label(), 'string')
  assert.equal(icon.options.id, 'session-sync')
  assert.equal(bundle.options.key, '@zenux/dsh-session-sync')
  assert.equal(bundle.options.locale, 'dsh-session-sync')
  assert.equal(typeof section.component, 'function')
  assert.equal(typeof icon.component, 'function')
  assert.equal(typeof bundle.component, 'function')
})
