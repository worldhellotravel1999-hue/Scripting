// Run with Node and the TypeScript npm package. All account and network calls are mocked.
const assert = require('assert').strict
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')
const tick = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

function hooks() {
  const slots = []
  let cursor = 0
  return {
    render(component, props) { cursor = 0; return component(props) },
    unmount() { for (const slot of slots) slot?.cleanup?.(); slots.length = 0 },
    useState(initial) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
    },
    useRef(initial) {
      const i = cursor++
      return slots[i] ??= { current: initial }
    },
    useEffect(effect, deps) {
      const i = cursor++
      const previous = slots[i]
      if (previous && deps.every((value, j) => Object.is(value, previous.deps[j]))) return
      previous?.cleanup?.()
      slots[i] = { deps, cleanup: effect() }
    },
  }
}

const element = (type, props, ...children) => ({ type, props: { ...props, children } })
const flat = node => Array.isArray(node) ? node.flatMap(flat) : node && typeof node === 'object' ? [node, ...flat(node.props?.children), ...flat(node.props?.trailing)] : []
const reports = (tree, text) => flat(tree).some(node => node.props?.children?.some(child => typeof child === 'string' && child.includes(text)))
function load(file, replacements, h = hooks(), globals = {}) {
  const scripting = new Proxy(h, { get: (obj, key) => key in obj ? obj[key] : String(key) })
  const sandbox = { exports: {}, console, URL, Date, Error, Promise, Animation: { easeOut: () => ({}) }, crypto: require('crypto').webcrypto, createElement: element, Fragment: 'Fragment',
    setInterval() {}, clearInterval() {}, ...globals, require(name) {
      if (name === 'scripting') return replacements.scripting ?? scripting
      if (Object.hasOwn(replacements, name)) return replacements[name]
      throw new Error(`Unmocked import ${name} in ${file}`)
    },
  }
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.React, jsxFactory: 'createElement', jsxFragmentFactory: 'Fragment',
  } }).outputText
  vm.runInNewContext(js, sandbox, { filename: file })
  return sandbox.exports
}

async function homeCheckin() {
  let day = '2026-11-21'
  const items = [
    { uid: 'a', nickname: 'A', site: 'cn', enterpriseId: '', checkedIn: day },
    { uid: 'b', nickname: 'B', site: 'cn', enterpriseId: '', enabled: false },
    { uid: 'c', nickname: 'C', site: 'cn', enterpriseId: '' },
    { uid: 'i', nickname: 'I', site: 'intl', enterpriseId: '' },
    { uid: 'e', nickname: 'E', site: 'cn', enterpriseId: 'corp' },
  ]
  const calls = []
  let finishB
  const firstB = new Promise((_, reject) => { finishB = reject })
  let bAttempts = 0, reads = 0, credentialVersion = 0
  const app = hooks(), h = hooks()
  const theme = Object.fromEntries(['Band', 'Hairline', 'Surface'].map(name => [name, name]))
  theme.palette = new Proxy({}, { get: (_, key) => String(key) })
  theme.layout = { gutter: 16, radius: 8, smallRadius: 5, reportRadius: 18, hitTarget: 44 }
  const controls = load('ui/ActionControls.tsx', { './DashboardTheme': theme })
  const mocks = {
    '../local/store': { accounts: () => items.map(item => ({ ...item })), todayInChina: () => day, accountCredentialVersion: () => credentialVersion },
    '../local/upstream': {
      async checkin(uid) {
        calls.push(`check:${uid}`)
        if (uid === 'b' && ++bAttempts === 1) await firstB
        items.find(item => item.uid === uid).checkedIn = day
      },
      async fetchCheckinCalendar(uid) {
        calls.push(`calendar:${uid}`)
        if (++reads === 1) throw new Error('暂不可用')
        return { heatmap: [{ date: '2026-11-20', score: 2 }] }
      },
    },
    './balanceRefresh': { async refreshBalanceAfterMutation(uid) {
      calls.push(`balance:${uid}`)
      if (uid === 'c') throw new Error('余额超时')
    } },
    './DashboardTheme': theme, './ActionControls': controls,
    './Shared': { Hint: 'Hint', Failure: 'Failure', Busy: 'Busy' },
  }
  const { CheckinCard, calendarCells } = load('ui/Checkin.tsx', mocks, h)
  const shortcuts = [
    { title: 'iCloud 同步', icon: 'icloud.slash', status: '已关闭', effect: 'pulse', action() {} },
    { title: '账号轮询', icon: 'arrow.triangle.2.circlepath', status: '已开启', effect: 'rotate', action() {} },
  ]
  const feedbackTimers = new Set()
  const { useCheckinOperation: appOperation } = load('ui/Checkin.tsx', mocks, app, {
    setTimeout(callback, delay) {
      assert.equal(delay, 1000, 'check-in feedback starts fading after one second')
      feedbackTimers.add(callback)
      return callback
    },
    clearTimeout(callback) { feedbackTimers.delete(callback) },
  })
  const render = (shown = items, loadCalendar) => h.render(CheckinCard, { items: shown, shortcuts, operation: app.render(appOperation), loadCalendar })
  const calendarNode = (shown = items) => flat(render(shown)).find(node => node.type?.name === 'CalendarGrid')
  const button = (shown = items) => calendarNode(shown).props.actions[0]
  const status = () => flat(render()).find(node => node.type === controls.CalendarStatus)?.props.notice?.status
  assert.equal(button([]).disabled, true, 'check-in remains visible without accounts')
  assert.equal(button(items.slice(3)).disabled, true, 'international and enterprise accounts cannot check in')
  const initial = render()
  assert.ok(flat(initial).some(node => node.type === 'Busy'), 'calendar loads automatically')
  await tick()
  assert.deepEqual(calls, ['calendar:a', 'calendar:b', 'calendar:c'], 'calendar loads all supported accounts only')
  assert.ok(reports(render(), '部分日历读取失败'))
  assert.ok(reports(render(), 'A 日历读取失败：暂不可用'), 'account-specific failure is visible')
  assert.ok(calendarNode(), 'partial results still render')
  const before = calendarCells(day, items.slice(0, 3), [
    { uid: 'a', data: { heatmap: [{ date: '2026-11-20', score: 2 }] } },
    { uid: 'b', error: 'failed' },
    { uid: 'c', data: { heatmap: [{ date: '2026-11-20', score: 0 }] } },
  ])
  assert.ok(before.find(cell => cell.date === '2026-11-20').active, 'positive upstream activity is retained')
  assert.ok(before.find(cell => cell.date === '2026-11-20').unknown, 'missing account history is unknown')
  assert.equal(before.find(cell => cell.date === day).signed, 'some', 'partial check-in is identified explicitly')
  const incomplete = calendarCells(day, items.slice(0, 2), [
    { uid: 'a', data: {} }, { uid: 'b', data: { heatmap: [null, { date: '2026-11-20', score: 2 }] } },
  ])
  assert.ok(incomplete.find(cell => cell.date === '2026-11-20').active, 'valid data survives an incomplete account result')
  assert.ok(incomplete.find(cell => cell.date === '2026-11-20').unknown, 'missing heatmap remains unknown')
  assert.equal(before.length, 30, 'calendar displays the entire month')
  assert.ok(before.find(cell => cell.date === '2026-11-22').future, 'future dates are distinguished')
  assert.equal(calendarCells('2024-02-01', [], []).length, 29, 'leap February is complete')
  assert.equal(calendarCells('2025-02-28', [], []).length, 28, 'non-leap February is complete')
  assert.equal(calendarCells('2026-12-01', [], []).at(-1).date, '2026-12-31', 'December includes the final day')
  assert.ok(!flat(render()).some(node => node.type === controls.ActionButton && node.props.title === '重试'), 'calendar has no manual refresh button')
  credentialVersion++
  assert.ok(flat(render()).some(node => node.type === 'Busy'), 'updated credentials reload the calendar')
  await tick()
  assert.ok(!reports(render(), '部分日历读取失败'), 'successful reload clears the calendar error')
  assert.ok(reports(render(), '部分活动记录未知'), 'missing dates are reported as incomplete')
  assert.deepEqual(calls.slice(-3), ['calendar:a', 'calendar:b', 'calendar:c'])
  const brokenLoader = async uid => uid === 'a' ? {} : { heatmap: [{ date: '2026-11-20', score: 2 }] }
  render(items, brokenLoader)
  await tick()
  const broken = render(items, brokenLoader)
  assert.ok(reports(broken, 'A 日历读取失败：上游未返回签到日历数据'), 'missing heatmap is isolated and reported by account')
  render()
  await tick()
  calls.length = 0

  const action = button()
  assert.equal(action.title, '每日签到')
  assert.equal(status(), undefined, 'check-in feedback is hidden before a tap')
  assert.equal(action.icon, 'calendar', 'pending check-in uses the calendar symbol')
  const first = action.action()
  await action.action()
  assert.deepEqual(calls, ['check:b'], 'repeat tap is ignored while the first account is pending')
  h.unmount()
  const reopened = button()
  assert.equal(reopened.busy, true, 'returning to accounts restores the running check-in')
  assert.ok(reports(render(), '签到中… · 1/3'), 'running feedback remains visible until check-in completes')
  assert.equal(status(), undefined, 'only the completed result replaces the legend')
  await reopened.action()
  assert.equal(calls.filter(call => call.startsWith('check:')).length, 1, 'reopening cannot launch a duplicate batch')
  calls.splice(1)
  finishB(new Error('网络失败'))
  await first
  assert.deepEqual(calls, ['check:b', 'check:c', 'balance:c'])
  assert.equal(button().title, '重试签到')
  assert.equal(status(), '部分签到失败 · 2/3')
  assert.ok(reports(render(), '签到失败：网络失败'))
  assert.ok(reports(render(), '已签到，余额更新失败：余额超时'))
  await button().action()
  assert.deepEqual(calls.filter(call => call.startsWith('check:') || call.startsWith('balance:')), ['check:b', 'check:c', 'balance:c', 'check:b', 'balance:b'], 'retry only signs the remaining account')
  assert.equal(button().title, '今日已签到')
  assert.equal(button().icon, 'checkmark.circle', 'completed check-in changes the symbol')
  assert.equal(button().disabled, false, 'completed check-in can show the status again')
  assert.equal(status(), '全部已签到 · 3/3')
  assert.equal(feedbackTimers.size, 1, 'the current result has one dismiss timer')
  for (const dismiss of [...feedbackTimers]) dismiss()
  assert.equal(status(), undefined, 'check-in result hides after its timer')
  const submitted = calls.filter(call => call.startsWith('check:')).length
  await button().action()
  assert.equal(calls.filter(call => call.startsWith('check:')).length, submitted, 'showing the completed result never submits a check-in')
  assert.equal(status(), '全部已签到 · 3/3', 'tapping the bulb shows the result again')
  assert.ok(flat(render()).some(node => node.type === 'Busy'), 'successful check-in refreshes the home calendar')
  await tick()
  const calendar = calendarNode()
  const grid = calendar.type(calendar.props)
  const geometry = flat(grid).find(node => node.type === 'GeometryReader')
  const labels = flat(geometry.props.children[0]({ size: { width: 260 } })).map(node => node.props?.accessibilityLabel)
  assert.ok(labels.some(label => label?.startsWith(`${day}，今日全部已签到`)))
  assert.ok(labels.some(label => label?.startsWith('2026-11-20，有活动记录')))
  const actions = calendar.props.actions
  assert.equal(actions.map(a => a.title).join(','), '今日已签到,iCloud 同步,账号轮询')
  // October ends on Saturday: check-in lands on Sunday and sync wraps to Monday.
  // May ends on Sunday: all three actions begin on the next row.
  for (const [month, lead, days] of [['2026-12', 1, 31], ['2026-05', 4, 31], ['2026-11', 6, 30], ['2026-10', 3, 31]]) {
    const monthGrid = calendar.type({ ...calendar.props, cells: calendarCells(`${month}-01`, [], []) })
    const monthGeometry = flat(monthGrid).find(node => node.type === 'GeometryReader')
    const monthBody = monthGeometry.props.children[0]({ size: { width: 244 } })
    const [header, ...rows] = monthBody.props.children.flat()
    assert.equal(header.props.children.flat().map(n => n.props.children[0]).join(''), '一二三四五六日')
    const firstAction = lead + days
    assert.equal(rows.length, Math.ceil((firstAction + actions.length) / 7), `${month} includes exactly the weeks needed`)
    const slots = rows.flatMap((row, week) => {
      assert.equal(row.type, 'HStack')
      const cells = row.props.children.flat()
      assert.equal(cells.length, 7, `${month} week ${week + 1} has exactly seven slots`)
      return cells
    })
    slots.forEach(({ props }, index) => {
      if (index >= lead && index < firstAction) {
        const date = index - lead + 1
        const expected = `${month}-${String(date).padStart(2, '0')}`
        assert.ok(props.accessibilityLabel?.startsWith(`${expected}，`), `${expected} at slot ${index}`)
        assert.equal(props.children[0].props.children[0], String(date), 'visible day matches its label')
      } else if (index < lead || index >= firstAction + actions.length) {
        assert.ok(props.accessibilityHidden && !props.children.length, `unused slot ${index} stays empty`)
      }
    })
    actions.forEach((action, actionIndex) => {
      const index = firstAction + actionIndex
      const tile = slots[index]
      assert.equal(tile.type, controls.CalendarActionTile, `${month} ${action.title} occupies slot ${index}`)
      assert.equal(tile.props.title, action.title)
      assert.equal(tile.props.action, action.action, 'each slot receives its own callback')
    })
  }
  assert.equal(calls.at(-1), 'calendar:c')
  day = '2026-11-22'
  assert.equal(button().title, '每日签到')
  assert.equal(button().disabled, false)
}

async function upstreamCheckin() {
  let day = '2026-11-21'
  let site = 'cn'
  let mode = 'ok'
  const calls = [], writes = []
  const { checkin, fetchCheckinCalendar } = load('local/upstream.ts', {
    './store': {
      accountCredentialVersion: () => 1, todayInChina: () => day,
      credential: uid => ({ uid, site, enterpriseId: '', domain: '', accessToken: 'synthetic', expiresAt: Date.now() + 600_000 }),
      updateAccount: (_uid, patch) => writes.push(patch.checkedIn),
    },
    scripting: { async fetch(url) {
      const route = new URL(url).pathname
      calls.push(route)
      let reply = { code: 0, data: {} }
      if (route.endsWith('/daily-checkin')) {
        if (mode === 'already') reply = { code: 1, msg: '今日已签到' }
        if (mode === 'midnight') day = '2026-11-22'
      } else if (route.endsWith('/checkin-activity-status')) reply.data = { today_checked_in: true }
      else if (route.endsWith('/heatmap')) reply.data = mode === 'missing' ? {} : { cells: [
        { day: '2026-11-21', score: '2' }, { date: '2026-11-22', score: '' }, { date: 'invalid' }, null,
        { date: '2026-02-30', score: 3 }, { date: '2026-11-19', score: -1 },
        { date: '2026-11-18', score: 1 }, { date: '2026-11-18', score: 0 }, { date: '2026-11-18', score: 1 },
        { date: '2026-11-17', score: 0 }, { date: '2026-11-17', score: 0 },
      ] }
      return { ok: true, status: 200, text: async () => JSON.stringify(reply) }
    } },
  })
  await checkin('a')
  assert.deepEqual(calls, ['/v2/billing/meter/daily-checkin'])
  assert.deepEqual(writes, ['2026-11-21'])
  mode = 'already'
  await checkin('a')
  mode = 'midnight'
  await checkin('a')
  assert.deepEqual(calls.slice(-2), ['/v2/billing/meter/daily-checkin', '/v2/billing/meter/checkin-activity-status'])
  assert.equal(writes.at(-1), '2026-11-22')
  const calendar = await fetchCheckinCalendar('a')
  assert.deepEqual(JSON.parse(JSON.stringify(calendar.heatmap)), [
    { date: '2026-11-21', score: 2 }, { date: '2026-11-22', score: null },
    { date: '2026-11-19', score: null }, { date: '2026-11-18', score: null }, { date: '2026-11-17', score: 0 },
  ])
  assert.equal(calendar.incomplete, true)
  assert.equal(calls.at(-1), '/activity/growth/heatmap')
  mode = 'missing'
  await assert.rejects(fetchCheckinCalendar('a'), /未返回签到日历数据/)
  const count = calls.length
  site = 'intl'
  await assert.rejects(checkin('a'), /不支持/)
  await assert.rejects(fetchCheckinCalendar('a'), /不支持/)
  assert.equal(calls.length, count)
}

Promise.resolve().then(homeCheckin).then(upstreamCheckin).then(() => {
  console.log('PASS home check-in and calendar, upstream check-in and midnight')
  process.exit(0)
}).catch(error => { console.error(String(error)); process.exit(1) })
