// Run with Node and TypeScript installed. All storage, credentials and network are synthetic.
const assert = require('assert').strict
const fs = require('fs'), path = require('path'), vm = require('vm'), ts = require('typescript')
const root = path.resolve(__dirname, '..')
function load(file, globals = {}, imports = {}) {
  const sandbox = { exports: {}, console, URL, Date, Map, Set, Promise, Error, TypeError, TextEncoder, Uint8Array, setTimeout, clearTimeout, setInterval, clearInterval, crypto: require('crypto').webcrypto,
    require(name) { if (Object.hasOwn(imports, name)) return imports[name]; throw Error(`unexpected import ${name}`) }, ...globals }
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, sandbox, { filename: file })
  return sandbox.exports
}
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
function syntheticStore() {
  const data = new Map(), secrets = [new Map(), new Map()]
  let failKey = ''
  const Storage = {
    get: key => data.get(key), set(key, value) { if (key === failKey) { failKey = ''; return false } data.set(key, structuredClone(value)); return true },
    remove(key) { data.delete(key); return true },
  }
  const mode = options => options?.synchronizable ? 1 : 0
  const Keychain = {
    get: (key, options) => secrets[mode(options)].get(key) ?? null,
    set(key, value, options) { secrets[mode(options)].set(key, value); return true },
    remove(key, options) { secrets[mode(options)].delete(key); return true },
    contains: (key, options) => secrets[mode(options)].has(key),
    keys: options => [...secrets[mode(options)].keys()],
  }
  const archive = load('local/usageArchive.ts', {})
  const store = load('local/store.ts', { Storage, Keychain }, { './usageArchive': archive })
  return { store, data, secrets, fail: key => { failKey = key } }
}
const cred = (uid, extra = {}) => ({ uid, nickname: uid, site: 'cn', domain: '', enterpriseId: '', accessToken: 'old', refreshToken: 'refresh', expiresAt: 0, ...extra })
async function main() {
  const { store, data, secrets, fail } = syntheticStore()
  store.saveCredential(cred('a')); store.saveCredential(cred('b'))
  store.updateAccount('a', { enabled: false, credits: 10 })
  store.saveCredential(cred('a', { accessToken: 'new' }))
  assert.equal(store.accounts().map(a => a.uid).join(','), 'a,b', 'refresh preserves account order')
  assert.equal(store.accounts()[0].enabled, false); assert.equal(store.accounts()[0].credits, 10)
  assert.throws(() => store.reorderAccounts(['a', 'a']), /账号列表已变化/)
  store.reorderAccounts(['b', 'a'])
  assert.equal(store.accounts().map(a => a.uid).join(','), 'b,a')
  assert.equal(store.accounts()[1].credits, 10)
  store.setAccountHttpEnabled('a', true)
  assert.equal(store.accounts()[1].enabled, true)
  assert.throws(() => store.setAccountHttpEnabled('missing', true), /账号已移除/)
  store.setAllAccountsEnabled(false)
  store.saveCredential(cred('c'))
  assert.equal(store.accounts()[2].enabled, false, 'new account inherits global choice')
  fail('wb2api.local.accounts')
  assert.throws(() => store.setAllAccountsEnabled(true), /账号授权保存失败/)
  assert.equal(store.globalAccountEnabled(), false, 'failed bulk write restores default')
  assert.ok(store.accounts().every(a => a.enabled === false))
  store.setAllAccountsEnabled(true)
  assert.ok(store.accounts().every(a => a.enabled === true))
  const version = store.accountCredentialVersion('a')
  store.removeAccount('a'); store.saveCredential(cred('a', { accessToken: 'replacement' }))
  assert.throws(() => store.saveCredentialIfCurrent(cred('a'), version), /已移除或凭据已更新/)
  assert.equal(store.credential('a').accessToken, 'replacement')
  // Simulate a newly discovered iCloud account without touching any actual keychain.
  store.setAllAccountsEnabled(false)
  data.set('wb2api.local.credential-sync', true)
  secrets[1].set('wb2api.sync.account.cloud · cloud', JSON.stringify(cred('cloud')))
  assert.equal(store.restoreSyncedAccounts(), 1)
  assert.equal(store.accounts().find(a => a.uid === 'cloud').enabled, false)

  const wait = deferred()
  let requests = 0
  const upstream = load('local/upstream.ts', {}, { './store': store, scripting: { fetch: async () => { requests++; return wait.promise } } })
  const refreshing = upstream.freshCredential('b')
  store.removeAccount('b')
  wait.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: { accessToken: 'stale', expiresIn: 3600 } }) })
  await assert.rejects(refreshing, /已移除或凭据已更新/)
  assert.equal(store.accounts().some(a => a.uid === 'b'), false)
  assert.equal(requests, 1)

  const refreshCalls = []
  const renewing = load('local/upstream.ts', {}, { './store': store, scripting: { fetch: async (url, options) => {
    refreshCalls.push({ url, options })
    return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: {
      accessToken: 'fresh-access', refreshToken: 'fresh-refresh', domain: 'www.codebuddy.cn',
      expiresAt: Math.floor(Date.now() / 1000) + 7200,
    } }) }
  } } })
  store.saveCredential(cred('cn-domain', { domain: 'www.codebuddy.cn', expiresAt: 0, refreshToken: 'old-refresh' }))
  const renewed = await renewing.freshCredential('cn-domain')
  assert.equal(renewed.expiresAt > Date.now() + 7_000_000, true, 'absolute expiresAt is honored')
  assert.equal(store.credential('cn-domain').refreshToken, 'fresh-refresh', 'rotated refresh token is saved')
  const refreshRequest = refreshCalls.at(-1)
  assert.equal(refreshRequest.url, 'https://copilot.tencent.com/v2/plugin/auth/token/refresh', 'refresh uses the auth host')
  assert.equal(refreshRequest.options.headers['X-Domain'], 'www.codebuddy.cn', 'refresh keeps the credential domain')
  assert.equal(refreshRequest.options.headers['X-Refresh-Token'], 'old-refresh')
  assert.equal(refreshRequest.options.headers.Authorization, 'Bearer old')
  const sessionSource = load('local/upstream.ts', {}, { './store': store, scripting: { fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: { state: 's', authUrl: 'https://example.com' } }) }) } })
  const session = await sessionSource.beginLogin('cn')
  store.removeAccount('c'); store.saveCredential(cred('c', { accessToken: 'replacement' }))
  await assert.rejects(sessionSource.pollLogin(session, 'c'), /已移除或凭据已更新/)
  const token = deferred(), account = deferred(); let count = 0
  const login = load('local/upstream.ts', {}, { './store': store, scripting: { fetch: async () => (++count === 1 ? token.promise : account.promise) } })
  const pending = login.pollLogin({ site: 'cn', state: 's', url: 'https://example.com', startedAt: Date.now() }, 'c')
  token.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: { accessToken: 'stale' } }) })
  await new Promise(resolve => setTimeout(resolve, 0))
  store.removeAccount('c'); store.saveCredential(cred('c', { accessToken: 'replacement' }))
  account.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: { uid: 'c' } }) })
  await assert.rejects(pending, /已移除或凭据已更新/)
  assert.equal(store.credential('c').accessToken, 'replacement')

  const avatarResponse = data => ({ ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data }) })
  const avatarUrl = 'https://images.example.invalid/avatar.png'
  const updatedAvatar = 'https://images.example.invalid/avatar-new.png'
  const avatarSession = { site: 'intl', state: 's', url: 'https://example.invalid', startedAt: Date.now() }
  const profileRequests = []
  let profile = { uid: 'portrait', enterpriseId: 'company', avatar_url: updatedAvatar }, profiles = []
  const avatarUpstream = load('local/upstream.ts', {}, { './store': store, scripting: {
    fetch: async (url, options) => {
      const address = new URL(url)
      switch (address.pathname) {
        case '/v2/plugin/auth/token': return avatarResponse({ accessToken: 'example-token', expiresIn: 3600 })
        case '/v2/plugin/login/account': return avatarResponse({ uid: 'portrait', enterpriseId: 'company', avatarUrl, avatar_url: updatedAvatar })
        case '/v2/plugin/account':
        case '/v2/plugin/accounts':
          assert.equal(address.hostname, 'www.codebuddy.ai')
          assert.equal(options.headers.Authorization, 'Bearer example-token')
          profileRequests.push(address.pathname)
          return avatarResponse(address.pathname.endsWith('/accounts') ? { accounts: profiles } : await profile)
        default: throw Error('Unexpected request')
      }
    },
  } })
  const portrait = () => store.accounts().find(item => item.uid === 'portrait')
  await avatarUpstream.pollLogin(avatarSession)
  assert.equal(portrait().avatarUrl, avatarUrl, 'login stores the primary avatar field')
  store.updateAccount('portrait', { credits: 21 })
  await avatarUpstream.refreshAccountAvatar('portrait')
  assert.equal(portrait().avatarUrl, updatedAvatar, 'profile refresh reads the alternate avatar field')
  assert.equal(portrait().credits, 21, 'profile refresh leaves balances in place')
  assert.deepEqual(profileRequests, ['/v2/plugin/account'])
  profile = { uid: 'other', enterpriseId: 'company', avatarUrl }
  profiles = [{ uid: 'portrait', enterpriseId: 'wrong', avatarUrl }, { uid: 'portrait', enterpriseId: 'company', avatarUrl: 'file:///local.png' }]
  await avatarUpstream.refreshAccountAvatar('portrait')
  assert.equal(portrait().avatarUrl, updatedAvatar, 'other accounts and unusable URLs cannot replace the last valid photo')
  profiles[1].avatarUrl = avatarUrl
  await avatarUpstream.refreshAccountAvatar('portrait')
  assert.equal(portrait().avatarUrl, avatarUrl, 'account list can supply a missing profile photo')
  const profileWait = deferred()
  profile = profileWait.promise
  const race = avatarUpstream.refreshAccountAvatar('portrait')
  await new Promise(resolve => setTimeout(resolve, 0))
  store.saveCredential({ ...store.credential('portrait'), accessToken: 'replacement' })
  profileWait.resolve({ uid: 'portrait', enterpriseId: 'company', avatarUrl: updatedAvatar })
  await race
  assert.equal(portrait().avatarUrl, avatarUrl, 'a late profile cannot replace the avatar from a newer credential')
  assert.equal(avatarUpstream.parseKeychainWorkBuddy(JSON.stringify({ provider: 'workBuddy',
    auth: { accessToken: 'synthetic-access-token' }, account: { uid: 'portrait', avatar_url: avatarUrl } }), 'cn').avatarUrl,
  avatarUrl, 'a saved WorkBuddy session can supply the avatar immediately')

  // Incomplete billing must preserve the last valid snapshot, including explicit zero on a valid response.
  const billingAccount = cred('billing', { expiresAt: Date.now() + 600_000 })
  store.saveCredential(billingAccount)
  store.updateAccount('billing', { credits: 42, total: 100 })
  let bill = { CapacitySize: 100, CapacityRemain: false }
  const billingResponse = () => ({ ok: true, status: 200, text: async () => JSON.stringify({ code: 0, data: { Response: { Data: { Accounts: [bill] } } } }) })
  const billing = load('local/upstream.ts', {}, { './store': store, scripting: { fetch: async () => billingResponse() } })
  await assert.rejects(billing.refreshBalance('billing'), /缺少有效剩余额度/)
  assert.equal(store.accounts().find(a => a.uid === 'billing').credits, 42)
  bill = { CapacitySize: 100, CapacityUsed: '100' }
  assert.equal((await billing.refreshBalance('billing')).credits, 0)
  const pendingBill = deferred()
  const delayedBilling = load('local/upstream.ts', {}, { './store': store, scripting: { fetch: async () => pendingBill.promise } })
  const staleBalance = delayedBilling.refreshBalance('billing')
  await new Promise(resolve => setTimeout(resolve, 0))
  store.saveCredential({ ...billingAccount, site: 'intl' })
  store.updateAccount('billing', { credits: 17 })
  pendingBill.resolve(billingResponse())
  await assert.rejects(staleBalance, /已移除或凭据已更新/)
  assert.equal(store.accounts().find(a => a.uid === 'billing').credits, 17)

  const modelsStore = syntheticStore().store
  for (const uid of ['old', 'ready']) modelsStore.saveCredential(cred(uid, { expiresAt: Date.now() + 600_000 }))
  modelsStore.saveModelCatalog([{ id: 'existing', name: 'Existing', realm: 'cn', uids: ['old'] }])
  const catalogRefresh = load('local/upstream.ts', {}, { './store': modelsStore, scripting: {
    fetch: async (_url, { headers }) => ({ ok: true, status: 200, text: async () => JSON.stringify(headers['X-User-Id'] === 'old'
      ? { code: 1, msg: 'temporary error' } : { code: 0, data: { models: [{ id: 'new', name: 'New' }] } } ) }),
  } })
  await catalogRefresh.refreshModelCatalog()
  assert.equal(modelsStore.modelIds('old').join(','), 'cn:existing')
  assert.equal(modelsStore.modelIds('ready').join(','), 'cn:new')
  assert.equal(modelsStore.modelCatalogNeedsRefresh(), true)

  // Exercise the real chat paths with synthetic upstream responses and an in-memory counter.
  const records = [], encoder = new TextEncoder()
  const sse = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":2,"completion_tokens":1,"credit":"0.125","prompt_cache_hit_tokens":1}}\n\ndata: [DONE]\n\n'
  let rejectUpstream = false, credentialUnavailable = false, rotate = false, interrupt = false
  let fakeTime = 100_000, requestSequence = 0
  const requested = []
  class ChatTime extends Date { static now() { return fakeTime } }
  const chatStore = { accounts: () => (rotate ? ['first', 'second'] : ['synthetic']).map(uid => ({ uid, site: 'cn', enabled: true, credits: 10 })),
    accountRotationEnabled: () => true, modelCatalog: () => [], modelLocks: () => [], recordRequest: value => records.push(value), setModelLock() {} }
  const chatErrors = load('local/chatErrors.ts')
  const usage = load('local/usage.ts')
  const chat = load('local/chat.ts', { Buffer, Date: ChatTime }, {
    scripting: { AbortController, fetch: async (_url, options) => {
      const uid = options.headers.uid
      requested.push(uid)
      if (rejectUpstream || uid === 'first') return { ok: false, status: rejectUpstream ? 403 : 429, text: async () => 'denied' }
      const frames = interrupt ? ['data: {"choices":[{"delta":{"content":"partial"}}],"usage":{"credit":"0.0625"}}\n\n']
        : ['data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', sse.slice(0, sse.indexOf('\n\n') + 2), sse.slice(sse.indexOf('\n\n') + 2)]
      return { ok: true, status: 200, dataStream: { getReader() {
        let reads = 0
        return { async read() {
          fakeTime += reads < 2 ? 60 : 3000
          if (interrupt && reads === 1) throw Object.assign(Error('reset'), { code: 'ECONNRESET' })
          const frame = frames[reads++]
          return frame === undefined ? { done: true } : { done: false, value: { toUint8Array: () => encoder.encode(frame) } }
        }, releaseLock() {} }
      } } }
    } },
    'node:string_decoder': require('node:string_decoder'), './store': chatStore,
    './upstream': { accountBase: () => 'https://example.invalid', chatHeaders: credential => ({ uid: credential.uid }), freshCredential: async uid => {
      if (credentialUnavailable) throw Error('凭据不可用')
      return { uid, site: 'cn' }
    }, timeOrderedId: () => `id-${++requestSequence}` },
    './reasoning': { prepareReasoning: value => value },
    './chatRouting': { chatSession: async () => ({}), boundAccount: () => '', bindAccount() {}, unbindAccount() {} },
    './chatErrors': chatErrors, './usage': usage,
  })
  const chatInput = { model: 'cn:test', messages: [{ role: 'user', content: 'hi' }] }
  const realSignal = new AbortController().signal
  const complete = await chat.completeChat(chatInput, undefined, 'main', realSignal)
  assert.equal(complete.usage.total_tokens, 3)
  const streamed = await chat.streamChat({ ...chatInput, model: 'test' }, async () => { fakeTime += 800 }, realSignal)
  assert.equal(streamed.usage.total_tokens, 3)
  rejectUpstream = true
  await assert.rejects(chat.completeChat(chatInput, undefined, 'main', realSignal), /上游 HTTP 403/)
  assert.equal(records.length, 3)
  assert.ok(records.every(record => record.model === 'cn:test' && record.accountUid === 'synthetic'))
  for (const record of records.slice(0, 2)) {
    assert.equal(record.ok, true)
    assert.equal(record.durationMs, 120, 'generation time excludes the slow usage trailer and client writes before completion')
    assert.equal(record.tokens, 3)
    assert.equal(record.creditsSpent, 0.125)
    assert.equal(record.cacheHitTokens, 1)
    assert.equal(record.cacheMissTokens, 1)
  }
  assert.equal(records[2].ok, false)
  assert.equal(records[2].creditsSpent, undefined)
  credentialUnavailable = true
  await assert.rejects(chat.completeChat(chatInput, undefined, 'main', realSignal), /凭据不可用/)
  assert.equal(records.length, 3, 'a preflight failure did not send a generation request')
  assert.equal(records[2].durationMs, undefined, 'an early failure is not a generation sample')
  credentialUnavailable = false; rejectUpstream = false; rotate = true
  await chat.completeChat(chatInput, undefined, 'main', realSignal)
  assert.deepEqual(requested.slice(-2), ['first', 'second'], 'HTTP 429 switches to the second account')
  assert.equal(records[3].rejected, true)
  assert.equal(records[3].requestId, records[4].requestId)
  assert.equal(records[3].at, records[4].at)
  assert.equal(records[4].accountUid, 'second')
  assert.equal(records[4].creditsSpent, 0.125)
  interrupt = true
  await assert.rejects(chat.completeChat(chatInput, undefined, 'main', realSignal), /网络连接中断/)
  assert.equal(records.at(-1).ok, false)
  assert.equal(records.at(-1).creditsSpent, 0.0625, 'already reported credits survive an interrupted stream')

  let enabled = false, choices = [], instances = [], failBulk = false
  class Server { constructor(handler) { this.handler = handler; this.running = false; this.port = 8787; instances.push(this) } async start() { this.running = true } async stop() { this.running = false } }
  const gatewayStore = { setAllAccountsEnabled(value) { choices.push(value); if (failBulk) throw Error('bulk failed') },
    setServiceEnabled(value) { enabled = value }, serviceEnabled: () => enabled, listenPort: () => 8787,
    accounts: () => [], modelIds: () => ['cn:test'], accountRotationEnabled: () => true }
  const gw = load('local/gateway.ts', { Storage: { get: () => false }, BackgroundKeeper: { keepAlive: async () => false, getState: async () => ({}), stopKeepAlive: async () => {} } }, {
    './store': gatewayStore, './rawHttp': { RawHttpServer: Server }, './upstream': { timeOrderedId: () => 'run' },
    './serviceActivity': { showServiceActivity: async () => false, endServiceActivity: async () => true },
    './serviceControl': { pendingStopId: () => null },
    './chat': { ChatUpstreamError: class extends Error {}, completeChat: async (payload, uid, agent, signal) => {
      assert.equal(agent, 'main'); assert.equal(signal.aborted, false)
      if (payload.model === 'bad') throw Error('没有可用账号')
      return { model: payload.model, usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } }
    }, streamChat: async (payload, sink, signal) => {
      assert.equal(signal.aborted, false); await sink({ choices: [{ delta: { content: 'ok' } }] })
      return { usage: { total_tokens: 3 } }
    } },
    './responses': { previousMessages: () => [], toChatRequest: payload => ({ chat: payload, historyMessages: [] }),
      responsesFromChat: result => ({ id: 'resp_test', usage: result.usage }), rememberResponse() {}, storeResponse() {}, storedResponse: () => null },
    './usage': { chatUsageChunk: (result, include) => include ? { choices: [], usage: result.usage } : undefined }, 
  })
  await gw.setGlobalServiceEnabled(true)
  assert.equal(gw.gatewayState().running, true)
  async function request(method, path, body = '') {
    const reply = { signal: { aborted: false }, headersSent: false, events: [],
      async json(status, value) { this.status = status; this.body = value },
      async startEvents() { this.headersSent = true }, async event(value) { this.events.push(value) },
      async endEvents(doneMarker = true) { this.doneMarker = doneMarker }, async comment() {} }
    await instances.at(-1).handler({ method, path, body }, reply)
    return reply
  }
  const models = await request('GET', '//v1/v1/models/')
  assert.equal(models.status, 200); assert.equal(models.body.data[0].id, 'cn:test')
  assert.equal((await request('POST', '/models')).status, 405)
  assert.equal((await request('POST', '/v1/chat/completions', '{')).status, 400)
  assert.equal((await request('GET', '/missing')).status, 404)
  const input = JSON.stringify({ model: 'test', messages: [{ role: 'user', content: 'hi' }] })
  const chatReply = await request('POST', '/chat/completions', input)
  assert.equal(chatReply.status, 200); assert.equal(chatReply.body.usage.total_tokens, 3)
  const response = await request('POST', '/responses', input)
  assert.equal(response.status, 200); assert.equal(response.body.usage.total_tokens, 3)
  const unavailable = await request('POST', '/chat/completions', JSON.stringify({ model: 'bad' }))
  assert.equal(unavailable.status, 503); assert.equal(unavailable.body.error.type, 'api_error')
  const streaming = await request('POST', '/v1/chat/completions', JSON.stringify({ model: 'test', stream: true, stream_options: { include_usage: true } }))
  assert.equal(streaming.events[0].usage, null); assert.equal(streaming.events[1].usage.total_tokens, 3); assert.equal(streaming.doneMarker, true)
  await gw.stopGateway(); assert.deepEqual(choices, [true], 'internal stop does not alter authorization')
  await gw.startGateway(); assert.deepEqual(choices, [true], 'internal start does not alter authorization')
  failBulk = true
  await assert.rejects(gw.setGlobalServiceEnabled(false), /bulk failed/)
  assert.equal(gw.gatewayState().running, false, 'stop is attempted after authorization failure')
  failBulk = false
  await Promise.all([gw.setGlobalServiceEnabled(true), gw.setGlobalServiceEnabled(false)])
  assert.equal(gw.gatewayState().running, false); assert.deepEqual(choices, [true, false, true, false])
  console.log('通过：账号与凭据竞态、全局和内部网关启停、路由归一化、错误响应及流式/非流式用量。')
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1) })
