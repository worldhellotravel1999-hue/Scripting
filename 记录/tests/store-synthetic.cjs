// Run: node tests/store-synthetic.cjs (requires the TypeScript npm package).
// Storage and both Keychain scopes are in-memory fakes; no real account data is accessed.
const assert = require('assert').strict
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')

function loadArchive() {
  const source = fs.readFileSync(path.join(__dirname, '../local/usageArchive.ts'), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const sandbox = { exports: {}, console }
  vm.runInNewContext(js, sandbox, { filename: 'local/usageArchive.ts' })
  return sandbox.exports
}

function fixture() {
  const storage = new Map(), keys = [new Map(), new Map()]
  let failStorage = '', failRemove = '', failKeychain = false
  const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
  const Storage = {
    get: key => clone(storage.get(key)),
    set(key, value) { if (`throw:${key}` === failStorage) throw Error('storage unavailable'); if (key === failStorage) return false; storage.set(key, clone(value)); return true },
    remove(key) { if (key === failRemove) return false; storage.delete(key); return true },
  }
  const scope = options => keys[options?.synchronizable ? 1 : 0]
  const Keychain = {
    get: (key, options) => scope(options).get(key) ?? null,
    set(key, value, options) { if (failKeychain && options?.synchronizable) return false; scope(options).set(key, value); return true },
    remove: (key, options) => scope(options).delete(key),
    contains: (key, options) => scope(options).has(key),
    keys: options => [...scope(options).keys()],
  }
  function reload() {
    const source = fs.readFileSync(path.join(__dirname, '../local/store.ts'), 'utf8')
    const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
    const sandbox = { exports: {}, Storage, Keychain, console, setTimeout,
      require(name) { if (name === './usageArchive') return loadArchive(); throw new Error(`Unmocked import ${name}`) } }
    vm.runInNewContext(js, sandbox, { filename: 'local/store.ts' })
    return sandbox.exports
  }
  return { store: reload(), reload, storage, keys, failStorage: key => { failStorage = key }, failRemove: key => { failRemove = key }, failKeychain: value => { failKeychain = value } }
}
const value = uid => ({ uid, nickname: uid.toUpperCase(), site: 'cn', domain: 'example.invalid', enterpriseId: '', accessToken: `token-${uid}`, refreshToken: `refresh-${uid}`, expiresAt: 4000000000000 })
const plain = value => JSON.parse(JSON.stringify(value))
const uids = store => plain(store.accounts()).map(item => item.uid)

async function credentialOrder() {
  const { store } = fixture()
  for (const uid of ['a', 'b', 'c']) store.saveCredential(value(uid))
  store.saveCredential({ ...value('b'), accessToken: 'refreshed' })
  assert.deepEqual(uids(store), ['a', 'b', 'c'], 'refreshing an existing credential must preserve account order')
  assert.equal(store.credential('b').accessToken, 'refreshed')
}

async function balanceSnapshots() {
  const f = fixture(), { store } = f
  store.saveCredential(value('balance'))
  const firstAt = Date.parse('2026-11-21T15:30:00Z')
  const laterAt = firstAt + 60_000
  store.updateAccount('balance', { credits: 17, updatedAt: firstAt })
  store.updateAccount('balance', { credits: 19, updatedAt: laterAt })
  store.updateAccount('balance', { credits: 18, updatedAt: firstAt })
  const nextDayAt = Date.parse('2026-11-22T15:30:00Z')
  store.updateAccount('balance', { credits: 15, updatedAt: nextDayAt })
  const expected = [
    { day: '2026-11-21', at: laterAt, credits: 19 },
    { day: '2026-11-22', at: nextDayAt, credits: 15 },
  ]
  assert.deepEqual(plain(store.accounts()[0].balanceHistory), expected, 'daily snapshots preserve the latest successful refresh in Beijing time')
  assert.deepEqual(plain(f.reload().accounts()[0].balanceHistory), expected, 'balance history survives a fresh store load')
}

async function balanceSnapshots() {
  const f = fixture(), { store } = f
  store.saveCredential(value('balance'))
  const firstAt = Date.parse('2026-11-21T15:30:00Z')
  const laterAt = firstAt + 60_000
  store.updateAccount('balance', { credits: 17, updatedAt: firstAt })
  store.updateAccount('balance', { credits: 19, updatedAt: laterAt })
  store.updateAccount('balance', { credits: 18, updatedAt: firstAt })
  const nextDayAt = Date.parse('2026-11-22T15:30:00Z')
  store.updateAccount('balance', { credits: 15, updatedAt: nextDayAt })
  const expected = [
    { day: '2026-11-21', at: laterAt, credits: 19 },
    { day: '2026-11-22', at: nextDayAt, credits: 15 },
  ]
  assert.deepEqual(plain(store.accounts()[0].balanceHistory), expected, 'daily snapshots preserve the latest successful refresh in Beijing time')
  assert.deepEqual(plain(f.reload().accounts()[0].balanceHistory), expected, 'balance history survives a fresh store load')
}

async function incompleteAccountAndCredential() {
  const f = fixture(), { store } = f
  f.storage.set('wb2api.local.accounts', [{ uid: 'old', site: 'intl', credits: 12 }])
  f.keys[0].set('wb2api.local.account.old', JSON.stringify({ uid: 'old', site: 'intl', accessToken: 'token-old' }))
  assert.deepEqual(plain(store.accounts()), [{ uid: 'old', site: 'intl', credits: 12, nickname: 'old', enterpriseId: '' }])
  assert.deepEqual(plain(store.credential('old')), { uid: 'old', site: 'intl', accessToken: 'token-old', nickname: 'old', domain: '', enterpriseId: '', refreshToken: '', expiresAt: 0 })
  assert.deepEqual(f.storage.get('wb2api.local.accounts'), [{ uid: 'old', site: 'intl', credits: 12 }], 'reading never rewrites stored data')
  f.keys[0].set('wb2api.local.account.old · newer', JSON.stringify({ ...value('old'), expiresAt: 4000000000000 }))
  assert.equal(store.credential('old').refreshToken, 'refresh-old', 'complete newer credential wins over one without expiry')
  f.storage.set('wb2api.local.accounts', [null, { uid: 'bad' }])
  assert.throws(() => store.setAllAccountsEnabled(false), /账号列表缺少/)
  assert.deepEqual(f.storage.get('wb2api.local.accounts'), [null, { uid: 'bad' }], 'invalid records are preserved')
}

async function globalSettingsAndInheritance() {
  const f = fixture(); let store = f.store
  assert.equal(store.globalAccountEnabled(), undefined)
  store.saveCredential(value('a'))
  assert.notEqual(store.accounts()[0].enabled, false, 'legacy default permits new accounts')
  store.saveCredential(value('b'))
  store.updateAccount('a', { credits: 17, checkedIn: '2026-11-21' })
  store.setAllAccountsEnabled(false)
  store = f.reload()
  assert.equal(store.globalAccountEnabled(), false)
  assert.deepEqual(plain(store.accounts()).map(a => a.enabled), [false, false])
  assert.equal(store.accounts()[0].credits, 17)
  store.saveCredential(value('c'))
  assert.equal(store.accounts().find(a => a.uid === 'c').enabled, false, 'new account inherits disabled global default')
  store.updateAccount('a', { enabled: true })
  store.saveCredential({ ...value('a'), accessToken: 'updated' })
  assert.equal(store.accounts().find(a => a.uid === 'a').enabled, true, 'existing account keeps its individual choice')
  store.setAllAccountsEnabled(true)
  store = f.reload()
  assert.equal(store.globalAccountEnabled(), true)
  assert.deepEqual(plain(store.accounts()).map(a => a.enabled), [true, true, true])
  store.saveCredential(value('d'))
  assert.equal(f.reload().accounts().find(a => a.uid === 'd').enabled, true, 'new account inherits enabled global default')
}

async function restoredAccountInheritsGlobalSetting() {
  const f = fixture(); let store = f.store
  store.setAllAccountsEnabled(false)
  // Simulate a cloud credential arriving from another device.
  f.storage.set('wb2api.local.credential-sync', true)
  f.keys[1].set('wb2api.sync.account.cloud · CLOUD', JSON.stringify(value('cloud')))
  assert.equal(store.restoreSyncedAccounts(), 1)
  store = f.reload()
  assert.equal(store.accounts().find(a => a.uid === 'cloud').enabled, false)
  assert.equal(store.credential('cloud').uid, 'cloud')
  assert.equal(store.restoreSyncedAccounts(), 0)
}

async function globalWriteFailures() {
  const globalKey = 'wb2api.local.global-account-enabled', accountsKey = 'wb2api.local.accounts'
  for (const initial of [undefined, false, true]) {
    const f = fixture(); let store = f.store
    store.saveCredential(value('a'))
    store.saveCredential(value('b'))
    store.updateAccount('a', { enabled: false, credits: 11 })
    if (initial !== undefined) f.storage.set(globalKey, initial)
    const before = plain(store.accounts())
    f.failStorage(globalKey)
    assert.throws(() => store.setAllAccountsEnabled(initial !== true), /全局账号授权设置保存失败/)
    store = f.reload()
    assert.equal(store.globalAccountEnabled(), initial)
    assert.deepEqual(plain(store.accounts()), before)
    f.failStorage(accountsKey)
    assert.throws(() => store.setAllAccountsEnabled(initial !== true), /账号授权保存失败/)
    store = f.reload()
    assert.equal(store.globalAccountEnabled(), initial, 'global default rolls back after account write failure')
    assert.deepEqual(plain(store.accounts()), before)
    f.failStorage(`throw:${accountsKey}`)
    assert.throws(() => store.setAllAccountsEnabled(initial !== true), /storage unavailable/)
    assert.equal(f.reload().globalAccountEnabled(), initial, 'native exception also rolls back default')
  }
  const f = fixture(); f.store.saveCredential(value('a'))
  f.failStorage(accountsKey); f.failRemove(globalKey)
  assert.throws(() => f.store.setAllAccountsEnabled(false), /全局默认设置回滚失败/)
  assert.equal(f.reload().globalAccountEnabled(), false, 'failed rollback is reported and remains observable')
  assert.notEqual(f.reload().accounts()[0].enabled, false)
}

async function reorderFailures() {
  const f = fixture(), store = f.store
  for (const uid of ['a', 'b', 'c']) store.saveCredential(value(uid))
  for (const order of [['a', 'b'], ['a', 'b', 'missing'], ['a', 'a', 'c'], ['a', 'b', 'c', 'd']]) {
    assert.throws(() => store.reorderAccounts(order), /账号列表已变化/)
    assert.deepEqual(uids(f.reload()), ['a', 'b', 'c'])
  }
  f.failStorage('wb2api.local.accounts')
  assert.throws(() => store.reorderAccounts(['c', 'a', 'b']), /账号顺序保存失败/)
  assert.deepEqual(uids(f.reload()), ['a', 'b', 'c'])
}

async function associatedDataAndDelete() {
  const f = fixture(); let store = f.store
  for (const uid of ['a', 'b', 'c']) store.saveCredential(value(uid))
  store.setFixedAccountUid('b')
  store.setAccountRotationEnabled(false)
  store.updateAccount('b', { checkedIn: store.todayInChina(), credits: 42 })
  const history = [{ at: 1, model: 'cn:model' }, { at: 2, model: 'cn:model', ok: true, tokens: 10, creditsSpent: 0 }]
  for (const entry of history) store.recordRequest(entry)
  store.saveModelCatalog([{ id: 'model', name: 'Model', realm: 'cn', uids: ['a', 'b', 'c'] }])
  store.setModelLock('b', 'model', Date.now() + 60000, 'limit', false)
  store.reorderAccounts(['c', 'a', 'b'])
  store = f.reload()
  assert.deepEqual(uids(store), ['c', 'a', 'b'], 'drag order survives a fresh module load')
  store.saveCredential({ ...value('a'), accessToken: 'refreshed' })
  store = f.reload()
  assert.deepEqual(uids(store), ['c', 'a', 'b'], 'saving credentials preserves the reordered position')
  assert.equal(store.credential('a').accessToken, 'refreshed')
  assert.equal(store.fixedAccountUid(), 'b')
  assert.equal(store.accountRotationEnabled(), false)
  assert.equal(store.accounts().find(item => item.uid === 'b').credits, 42)
  assert.equal(store.accounts().find(item => item.uid === 'b').checkedIn, store.todayInChina())
  assert.deepEqual(plain(store.records()), history)
  assert.deepEqual(plain(store.modelIds('b')), ['cn:model'])
  assert.equal(store.modelCatalogNeedsRefresh(), false)
  assert.equal(store.modelLocks().length, 1)
  store.removeAccount('b')
  store = f.reload()
  assert.deepEqual(uids(store), ['c', 'a'], 'deletion preserves the remaining reordered accounts')
  assert.equal(store.credential('b'), null)
  assert.equal(store.credential('a').uid, 'a')
  assert.equal(store.credential('c').uid, 'c')
  assert.equal(store.modelLocks().length, 0)
}

async function failedDeleteRollsBack() {
  const f = fixture(), { store } = f
  store.saveCredential(value('a'))
  store.saveCredential(value('b'))
  for (const [failure, message] of [['wb2api.local.accounts', /账号列表保存失败/], ['throw:wb2api.local.accounts', /storage unavailable/]]) {
    f.failStorage(failure)
    assert.throws(() => store.removeAccount('a'), message)
    assert.deepEqual(uids(store), ['a', 'b'])
    assert.equal(store.credential('a').uid, 'a')
    assert.equal(store.credential('b').uid, 'b')
    assert.throws(() => store.saveCredential({ ...value('a'), accessToken: 'replacement' }), message)
    assert.equal(store.credential('a').accessToken, 'token-a')
  }
}

async function oldCredentialKeys() {
  const { store, keys, storage } = fixture()
  const old = 'wb2api.local.account.'
  keys[0].set(old + 'a', JSON.stringify({ ...value('a'), nickname: 'Old', expiresAt: 1 }))
  keys[0].set(old + 'a · A', JSON.stringify(value('a')))
  assert.equal(store.migrateCredentialKeys().failed, 0)
  assert.equal(store.credential('a').nickname, 'A')
  assert.deepEqual([...keys[0].keys()], [old + 'a · A'])
  storage.set('wb2api.local.credential-sync', true)
  keys[1].set(old + 'b', JSON.stringify(value('b')))
  assert.equal(store.restoreSyncedAccounts(), 1)
  assert.equal(store.credential('b').uid, 'b')
}

async function malformedAnalyticsAndFailedWrites() {
  const f = fixture(), { store, storage } = f
  const key = 'wb2api.local.requests'
  const legacy = { at: 1, model: 'test' }
  storage.set(key, [null, legacy, { at: 2, model: 3 }, { at: '9', model: 'test' }])
  assert.deepEqual(plain(store.records()), [legacy])
  let notified = 0
  store.subscribeStore(() => notified++)
  f.failStorage(`throw:${key}`)
  store.recordRequest({ at: 2, model: 'cn:test' })
  assert.deepEqual(plain(store.records()), [legacy])
  assert.equal(notified, 0)
  f.failStorage('')
  const malformed = { unexpected: 'history' }
  storage.set(key, malformed)
  store.recordRequest({ at: 2, model: 'test' })
  assert.equal(storage.get(key), malformed)
  assert.equal(store.records().length, 0)
  storage.set(key, Array.from({ length: 1005 }, (_, index) => ({ at: index + 1, model: index % 2 ? 'cn:test' : 'global:test' })))
  store.recordRequest({ at: 1006, model: 'cn:test', creditsSpent: 0 })
  assert.equal(notified, 1)
  assert.equal(store.records().length, 1000)
  assert.equal(store.records()[0].at, 7)
  assert.equal(store.records().at(-1).creditsSpent, 0)
  assert.equal(store.usageArchive().throughAt, 7)
  assert.equal(store.usageArchive().days['1970-01-01'].test.requests, 6, 'older details are archived instead of discarded')
  assert.equal(Object.keys(store.usageArchive().days['1970-01-01']).join(','), 'test', 'regional prefixes merge into one model key')
  const reloaded = f.reload()
  assert.equal(reloaded.records().length, 1000, 'detail limit survives a fresh module load')
  assert.equal(reloaded.usageArchive().days['1970-01-01'].test.requests, 6, 'archive survives a fresh module load')
  storage.set('wb2api.local.catalog', [null, { id: 2, realm: 'cn', uids: [] }, { id: 'test', realm: 'cn', name: 7, uids: ['a', null] }])
  assert.deepEqual(plain(store.modelCatalog()), [{ id: 'test', realm: 'cn', name: 'test', uids: ['a'] }])
}

async function replacementKeepsNewCredential() {
  const { store, reload, keys } = fixture()
  store.saveCredential(value('a'))
  await store.setCredentialSyncEnabled(true)
  store.saveCredential({ ...value('a'), nickname: 'New A', accessToken: 'replacement', expiresAt: 12345 })
  assert.equal(reload().credential('a').accessToken, 'replacement')
  assert.throws(() => store.saveCredential({ ...value('a'), accessToken: { invalid: true } }), /登录凭据格式异常/)
  assert.equal(reload().credential('a').accessToken, 'replacement')
  await store.setCredentialSyncEnabled(false)
  store.saveCredential({ ...value('a'), nickname: 'Local A', accessToken: 'local', expiresAt: 100 })
  assert.equal(reload().credential('a').accessToken, 'local')
  assert.ok([...keys[1].values()].some(raw => raw.includes('replacement')))
  await store.setCredentialSyncEnabled(true)
  assert.equal(reload().credential('a').accessToken, 'local')
}

async function failedSyncRollsBack() {
  const f = fixture(), { store } = f
  store.saveCredential(value('a'))
  f.failKeychain(true)
  await assert.rejects(store.setCredentialSyncEnabled(true), /写入失败/)
  assert.equal(store.credentialSyncEnabled(), false)
  assert.equal(store.credential('a').uid, 'a')
  assert.equal(f.keys[1].size, 0)
}

;(async () => {
  let failures = 0
  for (const test of [credentialOrder, balanceSnapshots, incompleteAccountAndCredential, globalSettingsAndInheritance, restoredAccountInheritsGlobalSetting, globalWriteFailures, reorderFailures, associatedDataAndDelete, failedDeleteRollsBack, oldCredentialKeys, malformedAnalyticsAndFailedWrites, replacementKeepsNewCredential, failedSyncRollsBack]) {
    try { await test(); console.log(`PASS ${test.name}`) }
    catch (error) { failures++; console.error(`FAIL ${test.name}: ${error.stack || error}`) }
  }
  process.exit(failures ? 1 : 0)
})().catch(error => { console.error(error); process.exit(1) })
