// Run: node tests/ui-callbacks.cjs (requires the TypeScript npm package).
// No real Scripting modules, storage, network, timers or gateway are loaded.
const assert = require('assert').strict
const fs = require('fs')
const path = require('path')
const vm = require('vm')
const ts = require('typescript')
const root = path.resolve(__dirname, '..')
const addAccountTitle = '𝙰𝚍𝚍 𝙰𝚌𝚌𝚝'
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
function deferred() {
  let resolve, reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

// Only the hooks used by the tested components are simulated; no effect is run.
function hooks() {
  let slots = [], cursor = 0
  return {
    render(fn) { cursor = 0; return fn() },
    useState(initial) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
    },
    useRef(value) { const i = cursor++; return slots[i] ||= { current: value } },
    useEffect() {},
  }
}
function element(type, props, ...children) { return { type, props: { ...props, children } } }
function flat(node) {
  if (Array.isArray(node)) return node.flatMap(flat)
  if (!node || typeof node !== 'object') return []
  return [node, ...flat(node.props?.children), ...flat(node.props?.trailing)]
}
function only(tree, predicate, label) {
  const found = flat(tree).filter(predicate)
  assert.equal(found.length, 1, `${label}: expected one element, found ${found.length}`)
  return found[0]
}
const component = name => name
const theme = {
  accents: new Proxy({}, { get: () => ({ ink: 'ink', solid: 'solid' }) }),
  palette: new Proxy({}, { get: (_, key) => String(key) }), layout: { hitTarget: 44 },
  AccentGlyph: component('AccentGlyph'), ActionLabel: component('ActionLabel'), Outline: component('Outline'), Band: component('Band'),
  Hairline: component('Hairline'), Surface: component('Surface'),
  ReportHeader: ({ title, trailing }) => element('HStack', {}, element('Text', {}, title), trailing),
}
function load(file, replacements, h = hooks(), alerts = [], globals = {}) {
  const scripting = new Proxy({ ...h, Script: { supportsMinimization: () => false, ...h.Script },
    gradient: (_type, value) => value, jsx: element, jsxs: element, Fragment: 'Fragment' },
    { get: (obj, key) => key in obj ? obj[key] : component(String(key)) })
  const sandbox = {
    exports: {}, console, Promise, Map, Date, Error,
    Dialog: { alert: async value => { alerts.push(value.message) }, confirm: async () => false },
    Animation: { easeIn: () => ({}), easeOut: duration => ({ duration, delay: seconds => ({ duration, delay: seconds }) }), spring: () => ({}), linear: () => ({ repeatForever: () => ({}) }) },
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
    Transition: {
      opacity: () => ({ combined(other) {
        return { kind: 'combined', children: [this, other], animation(value) { return { kind: 'animated', transition: this, value } } }
      } }),
      move: edge => ({ kind: 'move', edge }),
    }, withAnimation: async (_animation, body) => body(),
    ItemProvider: { fromText: text => ({ loadText: async () => text }) }, ...globals,
    require(name) {
      if (name === 'scripting' || name === 'scripting/jsx-runtime') return scripting
      if (Object.hasOwn(replacements, name)) return replacements[name]
      throw new Error(`Unmocked import ${name} in ${file}`)
    },
  }
  const source = fs.readFileSync(path.join(root, file), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020,
    jsx: ts.JsxEmit.React, jsxFactory: 'createElement', jsxFragmentFactory: 'Fragment',
  } }).outputText
  sandbox.createElement = element
  sandbox.Fragment = 'Fragment'
  vm.runInNewContext(js, sandbox, { filename: file })
  return sandbox.exports
}
function eq(actual, expected, label) { assert.equal(actual, expected, label) }

// Render local function components independently, including their hook state. Native and
// mocked components stay as elements; effects and native presentation are not simulated.
function componentRenderer(scrollProxy = { scrollTo() {} }) {
  const instances = new Map()
  let current, effects = []
  const h = {
    useState(initial) { return current.useState(initial) },
    useRef(value) { return current.useRef(value) },
    useMemo(fn) { return fn() },
    ScrollViewReader({ children }) { return children[0](scrollProxy) },
    useEffect(effect, deps) {
      const slot = current.useRef({ deps: undefined, cleanup: undefined })
      if (!slot.current.deps || !deps || deps.some((value, index) => !Object.is(value, slot.current.deps[index]))) {
        effects.push(() => { slot.current.cleanup?.(); slot.current.cleanup = effect(); slot.current.deps = deps })
      }
    },
  }
  function expand(node, address = 'root') {
    if (Array.isArray(node)) return node.map((child, i) => expand(child, `${address}/${child?.props?.key ?? i}`))
    if (!node || typeof node !== 'object') return node
    if (typeof node.type === 'function') {
      const id = `${address}:${node.type.name}`
      if (!instances.has(id)) instances.set(id, hooks())
      const instance = instances.get(id), previous = current
      current = instance
      let result
      try { result = instance.render(() => node.type(node.props)) } finally { current = previous }
      return expand(result, `${id}/output`)
    }
    return { ...node, props: { ...node.props, children: expand(node.props?.children, `${address}/children`) } }
  }
  return { h, render(type, props) {
    let tree = expand(element(type, props))
    if (effects.length) { const queued = effects; effects = []; queued.forEach(effect => effect()); tree = expand(element(type, props)) }
    return tree
  }, expand }
}

function usageDemoEntry() {
  const renderer = componentRenderer()
  const now = 10 * 86400000
  const demoEntries = [
    { at: now - 1, model: 'cn:glm-5.2', creditsSpent: 0.125, ok: true, tokens: 10, durationMs: 120 },
    { at: now - 86400000, model: 'other', creditsSpent: 0 },
  ]
  const catalog = [{ id: 'glm-5.2', name: 'GLM-5.2', realm: 'cn', uids: ['a'] }]
  const items = [{ uid: 'a', site: 'cn', credits: 21 }]
  const archive = load('local/usageArchive.ts', {})
  const visuals = load('ui/modelUsageVisuals.ts', { './brands': { identifyModelBrand: () => ({}) }, '../local/usageArchive': archive })
  const charts = load('ui/UsageCharts.tsx', { './DashboardTheme': theme, './modelUsageVisuals': visuals }, renderer.h)
  const ui = load('ui/Data.tsx', {
    './demoData': { demoReport: () => ({ entries: demoEntries, catalog, items }) },
    './DashboardTheme': theme, './ActionControls': { ActionButton: 'ActionButton' },
    './modelUsageVisuals': visuals, './UsageCharts': charts,
    '../local/uiPreferences': { uiPreferences: () => ({ usageRange: 'all', serviceSettingsExpanded: false }), saveUiPreferences() {} },
  }, renderer.h)
  const props = { entries: [], catalog, now, items: [{ uid: 'a', site: 'cn', credits: 81 }] }
  const render = () => renderer.render(ui.UsageBands, props)
  const rangeMenu = () => only(render(), n => n.type === 'Menu' && n.props.accessibilityLabel === '统计时段', 'time range')
  const findAction = title => only(render(), n => n.type === 'ActionButton' && n.props.title === title, title)
  const hasText = text => flat(render()).some(n => n.type === 'Text' && (n.props.children || []).includes(text))
  const model = () => only(render(), n => n.type === 'Button' && n.props.accessibilityLabel?.includes('名，GLM-5.2，'), 'combined model row')
  const metrics = ['回传积分', '剩余积分', '成功率', '缓存命中率', 'Token 总量', '平均生成耗时']

  const relationCard = () => only(render(), n => n.type === 'VStack' && n.props.children[0]?.type === 'HStack' &&
    n.props.children[0].props.children.some(child => child?.type === 'Text' && child.props.children.includes('请求与积分')), 'request and credits card')
  const isChartControl = n => n.type === 'Button' && n.props.accessibilityLabel?.startsWith('请求与积分图表，')
  const chartControl = () => only(relationCard(), isChartControl, 'interactive request and credits chart')
  const chartNumbers = () => flat(chartControl()).filter(n => n.type === 'Text' && n.props.contentTransition === 'numericText')
  const expandedCounts = (requests, models) => {
    assert.deepEqual(chartNumbers().map(n => n.props.children[0]), [String(requests), String(models)], 'chart reveals request and model totals in place')
  }
  assert.ok(hasText('还没有请求记录'), 'initial state is empty')
  assert.ok(!flat(relationCard()).some(isChartControl), 'an empty report has no chart control')
  assert.ok(!hasText('请求分布') && !hasText('使用模型'), 'an empty report does not draw blank summaries')
  findAction('查看演示').props.action()
  assert.equal(chartControl().props.accessibilityValue, '图表模式', 'details start hidden')
  assert.ok(hasText('请求分布') && hasText('使用模型'), 'visual summaries are integrated into the chart')
  assert.ok(hasText('本地演示数据'), 'sample is clearly labeled')
  const appearances = flat(render()).filter(n => typeof n.props.onAppear === 'function')
  assert.equal(appearances.length, 1, 'the chart has a single entrance animation')
  appearances.forEach(n => n.props.onAppear())
  assert.equal(chartNumbers().length, 0, 'exact counters remain hidden in the demo until the chart is tapped')
  assert.ok(flat(render()).some(n => n.type === 'RoundedRectangle' && n.props.scaleEffect?.anchor === 'bottom' && n.props.scaleEffect.y === 1), 'daily bars reach their measured height')
  const shareTrack = only(chartControl(), n => n.type === 'VStack' && n.props.frame?.height === 7, 'request share track')
  const shareReader = only(shareTrack, n => n.type === 'GeometryReader', 'request share geometry')
  const shareBar = shareReader.props.children[0]({ size: { width: 101, height: 7 } })
  assert.equal(shareBar.props.scaleEffect.x, 1, 'request share animation reaches its full extent')
  assert.deepEqual(flat(shareBar).filter(n => n.type === 'RoundedRectangle').map(n => n.props.frame.width), [50, 50], 'equal model shares receive equal widths')
  assert.ok(hasText('用量概览') && hasText('模型排行'), 'summary and ranking are integrated')
  assert.ok(!hasText('按请求次数排序') && !hasText('点图表查看数据'), 'the chart omits redundant tips')
  only(chartControl(), n => n.type === 'Image' && n.props.systemName === 'chevron.down', 'chart stats affordance')
  const chart = chartControl()
  assert.ok(chart.props.accessibilityLabel.includes('2 次请求') && chart.props.accessibilityLabel.includes('2 个模型'), 'chart accessibility reports the filtered totals')
  chart.props.action()
  expandedCounts(2, 2)
  assert.ok(flat(relationCard()).some(n => n.type === 'Text' && n.props.contentTransition === 'numericText' && n.props.animation?.value === 2), 'tapped chart counts animate into view')
  assert.equal(chartControl().props.accessibilityValue, '已显示具体统计', 'tap reveals the chart totals')
  chartControl().props.action()
  assert.equal(chartNumbers().length, 0, 'a second tap hides both totals')
  assert.ok(hasText('请求与积分') && hasText('每日请求柱状图'), 'both charts appear in the combined report')
  assert.ok(!flat(render()).some(n => n.type === 'Button' && n.props.accessibilityLabel === '请求与积分'), 'relation has no separate report section')
  assert.ok(!flat(render()).some(n => n.type === 'Picker' || n.type === 'Toggle'), 'no segmented control or switch')
  const cellLabels = flat(render()).map(n => n.props.accessibilityLabel).filter(Boolean)
  assert.ok(cellLabels.some(label => label.startsWith('GLM-5.2，') && label.endsWith('，1 次')))
  assert.ok(cellLabels.some(label => label.startsWith('GLM-5.2，') && label.endsWith('，0 次')))
  assert.ok(cellLabels.some(label => label.startsWith('第 1 名，') && label.includes('所选时段')), 'ranking and heatmap appear together')
  assert.ok(!flat(render()).some(n => n.type === 'Button' && n.props.accessibilityLabel === '模型明细'), 'no duplicate details section')
  assert.ok(metrics.every(label => !hasText(label)), 'metrics remain hidden until a model is expanded')
  model().props.action()
  assert.ok(metrics.every(hasText), 'model metrics expand inside the ranking')
  assert.ok(hasText('模型指标矩阵'), 'expanded model includes a metric matrix')
  const matrix = only(render(), n => n.type === 'VStack' && n.props.children[0]?.type === 'HStack' &&
    n.props.children[0].props.children.some(child => child?.type === 'Text' && child.props.children.includes('模型指标矩阵')), 'expanded model matrix')
  const matrixCells = flat(matrix).filter(n => n.type === 'VStack' && n.props.accessibilityLabel?.startsWith('GLM-5.2，'))
  assert.equal(matrixCells.length, 6, 'matrix keeps its original six-cell layout')
  assert.deepEqual(matrixCells.map(n => n.props.animation?.animation?.delay), [0, 0.44, 0.88, 1.32, 1.76, 2.2], 'matrix cells reveal one by one in row-major order')
  assert.ok(flat(matrixCells[1]).some(n => n.type === 'RoundedRectangle' && n.props.stroke?.strokeStyle?.dash), 'remaining balance uses the same current-day outlined bar chart')
  only(render(), n => n.type === 'VStack' && n.props.accessibilityLabel === 'GLM-5.2，回传积分，0.125', 'measured credits cell')
  assert.ok(!flat(render()).some(n => n.props.accessibilityLabel?.startsWith('other，成功率，')), 'other model metrics are not included')
  assert.ok(!hasText('每日请求对比'), 'the separate daily comparison is removed')
  assert.ok(hasText('21') && !hasText('81'), 'sample uses its own balance snapshot')
  model().props.action()
  assert.ok(metrics.every(label => !hasText(label)), 'model metrics collapse again')
  only(render(), n => n.type === 'Button' && n.props.accessibilityLabel?.includes('名，other，'), 'other model row').props.action()
  only(render(), n => n.type === 'VStack' && n.props.accessibilityLabel === 'other，成功率，—', 'other model missing metric')
  assert.ok(!flat(render()).some(n => n.props.accessibilityLabel?.startsWith('GLM-5.2，回传积分，')), 'previous model metrics are not included')

  const relation = only(render(), n => n.type === 'VStack' && n.props.children[0]?.type === 'HStack' &&
    n.props.children[0].props.children.some(child => child?.type === 'Text' && child.props.children.includes('请求与积分')), 'relation summary')
  const chartButton = only(relation, n => n.type === 'Button' && n.props.accessibilityLabel?.startsWith('请求与积分图表，'), 'accessible request and credits chart')
  assert.ok(chartButton.props.accessibilityLabel.includes('other，1 次请求，回传积分 0'), 'zero credits remain in the plot')
  const canvasHost = only(chartButton, n => n.type === 'VStack' && n.props.frame?.height === 65, 'coordinate plot container')
  const plot = only(canvasHost, n => n.type === 'GeometryReader', 'coordinate plot')
  const canvas = renderer.expand(plot.props.children[0]({ size: { width: 256, height: 65 } }), 'plot')
  const markers = flat(canvas).filter(n => n.type === 'ZStack' && n.props.position && n.props.frame?.width === 18)
  assert.equal(markers.length, 2, 'both known models have markers')
  assert.ok(markers.some(n => n.props.position.y === 50), 'zero credits align with the baseline')
  assert.ok(!flat(canvas).some(n => n.type === 'Button'), 'the small chart shows icons without a record list')
  assert.ok(flat(render()).some(n => n.props.accessibilityLabel === '1970-01-10，1 次请求'), 'daily bar reports its actual count')

  findAction('退出演示').props.action()
  assert.ok(hasText('还没有请求记录'), 'exit restores the empty state')
  findAction('查看演示').props.action()
  props.entries = [{ at: 1, model: 'cn:glm-5.2' }]
  assert.ok(!hasText('本地演示数据'), 'first real request supersedes sample')
  if (model().props.accessibilityValue === '已收起') model().props.action()
  assert.ok(hasText('81') && hasText('—'), 'historical records preserve balance and show unknown fields')
  only(rangeMenu(), n => n.type === 'Button' && n.props.title === '近 24 小时', '24h range').props.action()
  assert.ok(hasText('这段时间没有请求'), 'time range can exclude historical records')
  assert.ok(!flat(relationCard()).some(isChartControl), 'the empty range has no chart control')
  findAction('查看全部记录').props.action()
  eq(rangeMenu().props.accessibilityValue, '全部记录', 'range reset recovers retained records')
  eq(rangeMenu().props.label.type, 'HStack', 'range selector is integrated into the overview')
  assert.ok(hasText('暂无积分数据'), 'missing credits have an explicit state')
  props.entries = [...props.entries, { at: now - 1, model: 'cn:glm-5.2', creditsSpent: 0.125 }]
  assert.ok(chartControl(), 'chart remains visible when the selected model has unknown credits')
  props.entries = [...props.entries, { at: now - 2, model: 'other', creditsSpent: 0 }]
  const mixedChart = chartControl()
  assert.ok(mixedChart.props.accessibilityLabel.includes('3 次请求') && mixedChart.props.accessibilityLabel.includes('2 个模型'), 'counts include models without complete credit data')
  if (mixedChart.props.accessibilityValue === '图表模式') mixedChart.props.action()
  expandedCounts(3, 2)
  const partialPlot = chartControl()
  assert.ok(partialPlot.props.accessibilityLabel.includes('other，1 次请求，回传积分 0'))
  assert.ok(hasText('部分请求未回传积分'))
  assert.ok(partialPlot.props.accessibilityLabel.includes('GLM-5.2，2 次请求，回传积分 0.125，1 次未回传'))
  assert.ok(hasText('含每日图时段以外的请求'))
  props.entries = [{ at: now - 1, model: 'one', creditsSpent: 0 }, { at: now - 2, model: 'two', creditsSpent: 0 }]
  assert.ok(hasText('散点数字表示该位置的模型数'))
  const overlappingPlot = only(chartControl(), n => n.type === 'VStack' && n.props.frame?.height === 65, 'overlapping plot')
  const overlapReader = only(overlappingPlot, n => n.type === 'GeometryReader', 'overlap geometry')
  const overlapCanvas = renderer.expand(overlapReader.props.children[0]({ size: { width: 256, height: 65 } }), 'overlap')
  const overlappingMarker = only(overlapCanvas, n => n.type === 'ZStack' && n.props.position && n.props.frame?.width === 18, 'combined marker')
  only(overlappingMarker, n => n.type === 'Text' && n.props.children.includes(2), 'overlap count badge')
  props.entries = [
    { at: now - 1, requestId: 'rotated', model: 'cn:glm-5.2', ok: false, rejected: true, accountUid: 'a' },
    { at: now - 1, requestId: 'rotated', model: 'cn:glm-5.2', ok: true, creditsSpent: 0.125, durationMs: 120, accountUid: 'b' },
  ]
  assert.match(chartControl().props.accessibilityLabel, /1 次请求，1 个模型.*回传积分 0\.125/)
  assert.match(model().props.accessibilityLabel, /所选时段 1 次请求/)
  const dayLabels = flat(render()).filter(n => n.props.accessibilityLabel === `${visuals.chinaDate(now - 1)}，1 次请求`)
  eq(dayLabels.length, 2, 'daily totals and bars show the same deduplicated count')
  props.catalog = [...catalog, { ...catalog[0], realm: 'global' }]
  props.entries = [...props.entries,
    { at: now - 2, model: 'glm-5.2', creditsSpent: 0.25 },
    { at: now - 3, model: 'global:glm-5.2', creditsSpent: 0.5 },
  ]
  assert.match(chartControl().props.accessibilityLabel, /3 次请求，1 个模型.*回传积分 0\.875/)
  eq(flat(render()).filter(n => n.type === 'Button' && n.props.accessibilityLabel?.includes('名，')).length, 1, 'one ranking row for all regional routes and historical records')
  assert.match(model().props.accessibilityLabel, /所选时段 3 次请求/)
  assert.ok(!hasText('GLM-5.2 · 区域未知'))
  if (model().props.accessibilityValue === '已收起') model().props.action()
  only(render(), n => n.props.accessibilityLabel === 'GLM-5.2，回传积分，0.875', 'the single matrix includes all records')
}

async function syncButtons() {
  const renderer = componentRenderer()
  const day = '2026-11-21'
  const items = [{ uid: 'a', nickname: '甲', enabled: false }, { uid: 'b', nickname: '乙', enabled: true }]
    .map(item => ({ ...item, site: 'cn', checkedIn: day }))
  let cloud = false, rotation = true, fixed = '', changes = 0, calls = 0
  let gate = deferred(), fail = false
  const feedbackTimers = new Set()
  const store = {
    accountRotationEnabled: () => rotation, fixedAccountUid: () => fixed, credentialSyncEnabled: () => cloud, accounts: () => items,
    setFixedAccountUid: uid => { fixed = uid }, setAccountRotationEnabled: value => { rotation = value },
    async setCredentialSyncEnabled(value, progress) {
      calls++; progress(1, 3, '正在同步'); await gate.promise
      if (fail) throw new Error('同步失败')
      cloud = value
    },
  }
  const controls = load('ui/ActionControls.tsx', { './DashboardTheme': theme }, { ...renderer.h, Script: { directory: root } }, [], {
    UIImage: { fromFile: file => fs.existsSync(file) ? { file } : null },
  })
  const ui = load('ui/Sync.tsx', { '../local/store': store, './DashboardTheme': theme, './ActionControls': controls,
    './Shared': { alertError: async error => { throw error } } }, renderer.h, [], {
    setTimeout(callback, delay) {
      eq(delay, 1000, 'calendar feedback starts fading after one second')
      feedbackTimers.add(callback)
      return callback
    },
    clearTimeout(callback) { feedbackTimers.delete(callback) },
  })
  let gridWidth = 244
  const { CheckinCard } = load('ui/Checkin.tsx', {
    '../local/store': { ...store, accountCredentialVersion: () => 0, todayInChina: () => day }, '../local/upstream': { fetchCheckinCalendar: async () => ({ heatmap: [] }) },
    './balanceRefresh': {}, './DashboardTheme': theme, './ActionControls': controls, './Shared': { Busy: 'Busy' },
  }, { ...renderer.h, GeometryReader: ({ children }) => children[0]({ size: { width: gridWidth } }) })
  const props = { items, renderCalendar: (shortcuts, details, notice) =>
    element(CheckinCard, { items: props.items, shortcuts, details, notice, operation: { completedRuns: 0 } }) }
  function SyncFixture() {
    return element(ui.SyncSettings, { ...props, operation: ui.useSyncOperation(() => changes++) })
  }
  const render = () => renderer.render(SyncFixture)
  const button = label => only(render(), n => n.type === 'Button' && n.props.accessibilityLabel === label, label)
  const menu = () => only(render(), n => n.type === 'Menu' && n.props.accessibilityLabel === '固定账号', 'fixed account menu')
  function visibleText(node, text) {
    if (Array.isArray(node)) return node.some(child => visibleText(child, text))
    if (!node?.props || node.props.accessibilityHidden || node.props.opacity === 0) return false
    return (node.type === 'Text' && node.props.children.includes(text)) || visibleText(node.props.children, text)
  }
  const hasText = text => visibleText(render(), text)
  const legend = '绿色：活动 · 灰色：未知 · 北京时间'
  const showFeedback = () => assert.ok(!hasText(legend), 'feedback temporarily replaces the legend')
  const dismissFeedback = () => {
    eq(feedbackTimers.size, 1, 'one dismiss timer is active')
    for (const dismiss of [...feedbackTimers]) dismiss()
    assert.ok(hasText(legend), 'the legend returns in the same row after one second')
  }
  assert.ok(hasText(legend), 'the legend is visible initially')
  assert.ok(!hasText('iCloud 备份'), 'no backup feedback is visible before a tap')
  eq(button('iCloud 同步').props.accessibilityValue, '已关闭', 'cloud starts disabled')
  eq(button('账号轮询').props.accessibilityValue, '已开启 · 1 个已授权', 'rotation shows how many accounts can participate')
  const glyph = label => {
    const tile = button(label)
    eq(flat(tile).filter(n => n.type === 'Text').length, 0, `${label} is icon-only`)
    return only(tile, n => n.type === 'Image', `${label} glyph`).props
  }
  const icon = label => path.basename(glyph(label).image.file)
  eq(icon('今日已签到'), 'calendar-checkin.png', 'check-in uses the light bulb')
  eq(icon('iCloud 同步'), 'calendar-sync.png', 'sync uses the cloud')
  eq(icon('账号轮询'), 'calendar-rotation.png', 'rotation uses the snow globe')
  assert.ok(glyph('iCloud 同步').opacity < 1, 'inactive sync is dimmed')
  for (const width of [244, 320, 480]) {
    gridWidth = width
    const tree = render()
    const lastDate = only(tree, n => n.props.accessibilityLabel?.startsWith('2026-11-30，'), 'last date cell')
    const row = only(tree, n => n.type === 'HStack' && n.props.children.flat().includes(lastDate), 'last calendar week')
    const slots = row.props.children.flat()
    eq(slots.length, 7, 'dates and actions use the same seven columns')
    eq(slots[0], lastDate, 'November 30 falls on Monday')
    const dateFrame = lastDate.props.frame
    let previousRight = dateFrame.width
    for (const [i, label] of ['今日已签到', 'iCloud 同步', '账号轮询'].entries()) {
      const column = i + 1
      const tile = slots[column]
      eq(tile.type, 'Button', `${label} is a native button in column ${column + 1}`)
      eq(tile.props.accessibilityLabel, label, 'month-end button order')
      const target = only(tile, n => n.props.contentShape === 'rect', `${label} hit target`)
      const face = only(tile, n => n.props.background && n.props.accessibilityHidden, `${label} visible face`)
      eq(target, face, 'the visible face defines the hit rectangle')
      eq(face.props.background.style, lastDate.props.background.style, 'shortcut color matches a regular date')
      eq(face.props.background.shape.type, lastDate.props.background.shape.type, 'shortcut shape matches a regular date')
      eq(face.props.background.shape.cornerRadius, lastDate.props.background.shape.cornerRadius, 'shortcut corners match a regular date')
      eq(face.props.overlay, undefined, 'shortcut has the same borderless face as a date')
      eq(target.props.frame.width, dateFrame.width, 'hit width matches a date')
      eq(target.props.frame.height, dateFrame.height, 'hit height matches a date')
      const left = column * (dateFrame.width + row.props.spacing)
      const right = left + target.props.frame.width
      assert.ok(left >= previousRight && right <= width + 1e-6, `adjacent hit rectangles fit at ${width} pt`)
      previousRight = right
    }
  }
  const initialRotation = glyph('账号轮询').rotationEffect
  await button('账号轮询').props.action()
  eq(glyph('账号轮询').rotationEffect, initialRotation + 360, 'tapping rotates the snow globe')
  eq(icon('账号轮询'), 'calendar-rotation.png', 'fixed account mode keeps the snow globe')
  assert.ok(glyph('账号轮询').opacity < 1, 'fixed account mode dims the snow globe')
  eq(fixed, 'b', 'disabling rotation selects the first enabled account')
  eq(menu().props.accessibilityValue, '乙', 'fixed account selector is visible')
  showFeedback()
  assert.ok(hasText('已关闭，使用固定账号'), 'rotation shows its new status')
  dismissFeedback()
  assert.ok(!hasText('已关闭，使用固定账号'), 'only the rotation feedback expires')
  eq(menu().props.accessibilityValue, '乙', 'the fixed account selector stays visible')
  only(menu(), n => n.type === 'Button' && n.props.title === '甲', 'choose account').props.action()
  eq(fixed, 'a', 'fixed account selection is persisted')
  await button('账号轮询').props.action()
  showFeedback()
  assert.ok(hasText('已开启 · 1 个已授权'), 'enabling rotation reports its new state')
  const [olderDismiss] = feedbackTimers
  await button('账号轮询').props.action()
  showFeedback()
  assert.ok(hasText('已关闭，使用固定账号'), 'a new result replaces the previous result in the same row')
  olderDismiss()
  assert.ok(hasText('已关闭，使用固定账号'), 'the previous timeout cannot clear the new result')
  dismissFeedback()
  const syncAction = button('iCloud 同步').props.action
  const request = syncAction()
  await syncAction()
  eq(calls, 1, 'sync lock prevents duplicate requests')
  assert.ok(button('iCloud 同步').props.disabled && button('账号轮询').props.disabled && menu().props.disabled, 'controls disabled while syncing')
  const busyTile = button('iCloud 同步')
  only(busyTile, n => n.type === 'ProgressView', 'spinner inside the busy sync tile')
  eq(flat(busyTile).filter(n => n.type === 'Text').length, 0, 'busy tile stays icon-only')
  assert.ok(flat(render()).some(n => n.type === 'ProgressView' && n.props.total === 3), 'sync progress remains visible')
  assert.ok(hasText('正在开启 iCloud 备份…'), 'progress explains the target state')
  gate.resolve(); await request; await tick()
  eq(changes, 1, 'successful sync refreshes the snapshot')
  eq(button('iCloud 同步').props.accessibilityValue, '已开启', 'cloud state reflects stored result')
  eq(icon('iCloud 同步'), 'calendar-sync.png', 'active sync keeps the cloud')
  eq(glyph('iCloud 同步').opacity, 1, 'active sync restores full color')
  showFeedback()
  assert.ok(hasText('iCloud 备份') && hasText('已开启'), 'successful enable shows the stored state')
  dismissFeedback()
  assert.ok(!hasText('iCloud 备份'), 'successful feedback hides after its timer')
  gate = deferred(); fail = true
  const failed = button('iCloud 同步').props.action()
  assert.ok(hasText('正在关闭 iCloud 备份…'), 'disable labels the opposite direction')
  gate.resolve(); await failed; await tick()
  showFeedback()
  assert.ok(hasText('操作失败'), 'the toast identifies a sync failure')
  assert.ok(hasText('备份操作遇到问题：同步失败'), 'sync errors are surfaced inline')
  eq(button('iCloud 同步').props.accessibilityValue, '已开启', 'failed sync retains actual state')
  dismissFeedback()
  assert.ok(!hasText('备份操作遇到问题：同步失败'), 'failure feedback hides after its timer')
  assert.ok(!button('iCloud 同步').props.disabled, 'lock is released after failure')
  props.items = []
  assert.ok(button('账号轮询').props.disabled, 'rotation disabled without accounts')
}

function loadLoginControls(h, globals = {}, { store = {}, upstream = {} } = {}) {
  return load('ui/LoginPanel.tsx', {
    '../local/store': store, '../local/upstream': upstream, './DashboardTheme': theme,
    './balanceRefresh': { refreshBalanceAfterMutation: async () => {} },
    './ActionControls': { ActionButton: 'ActionButton', IconAction: 'IconAction' },
    './Shared': { Hint: 'Hint', Failure: 'Failure' },
  }, h, [], {
    UIImage: { fromFile: file => ({ file }) },
    Animation: { easeOut: duration => ({ delay: delay => ({ duration, delay }) }) },
    ...globals,
  })
}

function homeLayout() {
  const scrolls = []
  const renderer = componentRenderer({ scrollTo: (id, anchor) => scrolls.push([id, anchor]) })
  const reveals = []
  const items = [{ uid: 'a', nickname: 'Alpha', site: 'intl', credits: 12 }]
  const home = load('ui/Dashboard.tsx', {
    '../local/store': { accounts: () => items, globalAccountEnabled: () => true, modelCatalog: () => [], records: () => [],
      usageArchive: () => ({ throughAt: 0, days: {} }), subscribeStore: () => () => {} },
    './Accounts': { AccountsPanel: 'AccountsPanel' }, './Data': { UsageBands: 'UsageBands' }, './Checkin': { CheckinCard: 'CheckinCard', useCheckinOperation: () => ({}) },
    './ReportControls': { useServiceControl: () => ({}), ServiceControl: ({ accountsLink }) => element('ServiceControl', {}, accountsLink) },
    './Sync': { SyncSettings: 'SyncSettings', useSyncOperation: () => ({}) }, './ActionControls': { ActionButton: 'ActionButton' },
    './DashboardTheme': theme, './LoginPanel': loadLoginControls(renderer.h, { setTimeout: callback => reveals.push(callback) }),
  }, renderer.h, [], {
    Animation: { easeOut: () => ({}), smooth: () => ({ repeatForever: autoreverses => ({ delay: seconds => ({ autoreverses, seconds }) }) }) },
  })
  const onRefresh = async () => {}
  let changes = 0
  const render = () => renderer.render(home.DashboardPage, { revision: 2, onChanged() { changes++ }, refreshing: true, onRefresh })
  const tree = render()
  eq(tree.type, 'ScrollView', 'home uses one scroll view')
  eq(tree.props.refreshable, onRefresh, 'pull to refresh is connected')
  const sections = ['ServiceControl', 'UsageBands', 'AccountsPanel']
  eq(flat(tree).filter(node => sections.includes(node.type)).map(node => node.type).join(','), 'ServiceControl,UsageBands', 'home shows service above usage')
  eq(tree.props.scrollDismissesKeyboard, 'interactively', 'home supports dismissing the connection keyboard')
  const usagePanel = only(tree, node => node.type === 'UsageBands', 'usage overview')
  assert.ok(!Object.hasOwn(usagePanel.props, 'checkin'), 'usage no longer receives the account calendar')
  eq(usagePanel.props.items, items, 'usage still receives real account snapshots')
  const accountsEntry = () => only(render(), node => node.type === 'NavigationLink' && node.props.accessibilityLabel === '全部账户', 'account navigation')
  only(accountsEntry(), n => n.type === 'Text' && n.props.children.includes('全部账户'), 'visible account entry')
  const entryIcons = flat(accountsEntry()).filter(n => n.type === 'Image')
  assert.deepEqual(entryIcons.map(n => n.props.systemName), ['chevron.right'], 'the entry keeps only the navigation chevron')
  const renderAccounts = () => renderer.expand(accountsEntry().props.destination, 'accounts')
  const accountPage = renderAccounts()
  eq(accountPage.props.navigationTitle, '𝙰𝚌𝚌𝚘𝚞𝚗𝚝', 'the account list is a native destination')
  const renderTitle = () => renderer.expand(renderAccounts().props.toolbar.principal, 'account-title')
  const letters = () => flat(renderTitle()).filter(n => n.type === 'Text')
  eq(renderTitle().props.accessibilityLabel, 'Account', 'VoiceOver reads the account title as a word')
  assert.deepEqual(letters().map(n => n.props.children[0]), Array.from('𝙰𝚌𝚌𝚘𝚞𝚗𝚝'), 'each account letter animates as a complete character')
  assert.deepEqual(letters().map(n => n.props.animation.animation.seconds), letters().map((_, index) => index * 0.13), 'account letters slide in sequence')
  assert.ok(letters().every(n => n.props.animation.animation.autoreverses), 'the wave moves in both directions')
  renderTitle().props.onAppear()
  assert.ok(letters().every(n => n.props.offset.y === 1 && n.props.animation.value), 'the wave starts when the account title appears')
  eq(accountPage.props.navigationBarBackButtonHidden, undefined, 'the native back button is available')
  eq(accountPage.props.refreshable, onRefresh, 'accounts support pull to refresh')
  assert.ok(!flat(accountPage).some(n => ['ServiceControl', 'UsageBands'].includes(n.type)), 'service and charts stay on the home page')
  const sync = only(accountPage, n => n.type === 'SyncSettings', 'sync and rotation on the account page')
  eq(sync.props.items, items, 'sync uses the home account snapshot')
  assert.deepEqual(flat(accountPage).filter(n => ['ActionButton', 'SyncSettings', 'AccountsPanel'].includes(n.type)).map(n => n.type),
    ['ActionButton', 'SyncSettings', 'AccountsPanel'], 'the account list follows the calendar and the add action')
  const shortcuts = [{ title: 'iCloud 同步' }, { title: '账号轮询' }]
  const details = element('VStack', {})
  const checkinPanel = sync.props.renderCalendar(shortcuts, details)
  eq(checkinPanel.type, 'CheckinCard', 'the account extras render the check-in calendar')
  eq(checkinPanel.props.items, items, 'calendar uses the same home account snapshot')
  eq(checkinPanel.props.summary, undefined, 'calendar does not receive usage counters')
  eq(checkinPanel.props.shortcuts, shortcuts, 'sync and rotation reach the calendar slots')
  eq(checkinPanel.props.details, details, 'calendar receives fixed-account and progress details')
  assert.ok(!flat(tree).some(node => node.props.sheet), 'home does not host the add account sheet')
  const accountsTree = () => renderer.render(() => renderAccounts(), {})
  const action = title => only(accountsTree(), n => ['ActionButton', 'IconAction'].includes(n.type) && n.props.title === title, title)
  const row = () => only(accountsTree(), n => n.type === 'HStack' && n.props.frame?.minHeight === 44, 'inline animated row')
  const buttons = () => flat(row()).filter(n => n.type === 'ActionButton').map(n => n.props.title)
  const animatedItems = () => flat(row()).filter(n => n.type === 'VStack' && n.props.animation?.value !== undefined)
  const opacities = () => animatedItems().map(n => n.props.opacity)
  const methods = ['𝙱𝚊𝚌𝚔', '𝚂𝚊𝚏𝚊𝚛𝚒', '𝙺𝚎𝚢𝚌𝚑𝚊𝚒𝚗']
  eq(accountsTree().props.sheet, undefined, 'the account page has no add sheet')
  action(addAccountTitle).props.action()
  assert.deepEqual(buttons(), methods, 'English method labels share one row')
  eq(action('𝚂𝚊𝚏𝚊𝚛𝚒').props.glyph.props.image.file.endsWith('/assets/add-browser.webp'), true, 'uses the uploaded browser icon')
  eq(action('𝙺𝚎𝚢𝚌𝚑𝚊𝚒𝚗').props.glyph.props.image.file.endsWith('/assets/add-keychain.jpeg'), true, 'uses the uploaded key icon')
  assert.deepEqual(opacities(), [0, 0, 0], 'all button slots start transparent')
  eq(reveals.length, 3, 'each button is scheduled to appear separately')
  reveals.shift()()
  assert.deepEqual(opacities(), [1, 0, 0], 'Back appears first')
  reveals.shift()()
  assert.deepEqual(opacities(), [1, 1, 0], 'Safari appears next')
  reveals.shift()()
  assert.deepEqual(opacities(), [1, 1, 1], 'Keychain appears last')
  assert.ok(animatedItems().every(n => n.props.offset.x === 0 && n.props.allowsHitTesting), 'all buttons settle and become tappable')
  action('𝚂𝚊𝚏𝚊𝚛𝚒').props.action()
  assert.deepEqual(buttons(), ['𝙱𝚊𝚌𝚔', '𝙲𝙽', '𝙸𝚗𝚝𝚕', '𝙻𝚎𝚐𝚊𝚌𝚢'], 'site choices replace the method row')
  assert.deepEqual(opacities(), [0, 0, 0, 0], 'site choices start a separate reveal')
  eq(action('𝙸𝚗𝚝𝚕').props.accessibilityLabel, 'International', 'VoiceOver receives the full site label')
  for (const [title, asset] of [['𝙲𝙽', 'site-cn.png'], ['𝙸𝚗𝚝𝚕', 'site-intl.png'], ['𝙻𝚎𝚐𝚊𝚌𝚢', 'site-workbuddy.png']]) {
    assert.ok(action(title).props.glyph.props.image.file.endsWith(`/assets/${asset}`), `${title} uses its assigned icon`)
    assert.ok(fs.existsSync(path.join(root, 'assets', asset)), `${asset} is bundled with the project`)
  }
  action('𝙱𝚊𝚌𝚔').props.action()
  assert.deepEqual(buttons(), methods, 'Back returns to the method row')
  action('𝙱𝚊𝚌𝚔').props.action()
  action(addAccountTitle)
  eq(changes, 0, 'navigating the add controls does not trigger a refresh')
  const accountList = only(renderAccounts(), n => n.type === 'AccountsPanel', 'account list')
  eq(accountList.props.refreshing, true, 'the account list reflects automatic refresh')
  accountList.props.authorize(items[0])
  assert.deepEqual(buttons(), methods, 'reauthorization expands the same inline buttons')
  only(accountsTree(), n => n.type === 'Hint' && n.props.children.includes('重新授权 · Alpha'), 'the selected account is shown')
  const anchor = only(accountsTree(), n => n.props.key === scrolls[0]?.[0], 'scroll target')
  only(anchor, n => n.props.title === '𝚂𝚊𝚏𝚊𝚛𝚒', 'Safari is inside the scroll target')
  only(anchor, n => n.type === 'SyncSettings', 'the login row stays above the calendar')
  eq(scrolls[0][1], 'top', 'reauthorization scrolls to the top of the login area')
  assert.ok(!flat(accountsTree()).some(n => n.props.sheet), 'reauthorization has no sheet')
  action('𝙱𝚊𝚌𝚔').props.action()
  action(addAccountTitle)
}

async function inlineCredentials() {
  const renderer = componentRenderer()
  const sites = [], opened = [], polled = [], saved = []
  const resumed = deferred()
  let result = null, selected = null, refreshed = 0
  const expectedUids = [], fallbackSites = [], replacements = [], avatarRefreshes = []
  let repeatPoll
  const ui = loadLoginControls(renderer.h, {
    Safari: { present(url) { opened.push(url); return resumed.promise } },
    Keychain: { pick: async () => selected },
    Dialog: { confirm: async () => true },
    setInterval(callback) { repeatPoll = callback; return 1 },
    setTimeout(callback, ms) { if (ms !== 35) callback(); return 1 },
  }, {
    upstream: {
      async beginLogin(site) { sites.push(site); return { site, url: `https://${site}.example`, state: site } },
      async refreshAccountAvatar(uid) { avatarRefreshes.push(uid); throw Error('profile offline') },
      async pollLogin(session, expectedUid) {
        polled.push(session.site); expectedUids.push(expectedUid)
        if (result && expectedUid && result.uid !== expectedUid) throw Error('授权账号 UID 不匹配')
        return result
      },
      parseKeychainWorkBuddy(raw, fallback) {
        fallbackSites.push(fallback)
        return { uid: raw === 'valid' ? 'key' : raw, nickname: 'Key' }
      },
    },
    store: { accountCredentialVersion: uid => uid === 'existing' ? 3 : null,
      saveCredential: item => saved.push(item.uid), saveCredentialIfCurrent: (item, version) => replacements.push([item.uid, version]) },
  })
  let login
  function Controls() {
    login = ui.useAccountLogin(() => refreshed++)
    return element(ui.AddAccountControls, { authorization: '0/0', primary: true, login })
  }
  const render = () => renderer.render(Controls, {})
  const button = title => only(render(), n => ['ActionButton', 'IconAction'].includes(n.type) && n.props.title === title, title)
  button(addAccountTitle).props.action()
  button('𝚂𝚊𝚏𝚊𝚛𝚒').props.action()
  const start = button('𝙻𝚎𝚐𝚊𝚌𝚢').props.action
  const pending = start()
  await start()
  await tick()
  assert.deepEqual(sites, ['workbuddy'], 'fast taps only create one selected-site session')
  assert.deepEqual(opened, ['https://workbuddy.example'], 'the selected site opens in Safari')
  resumed.resolve(); await pending
  assert.deepEqual(polled, ['workbuddy'], 'returning from Safari immediately checks the same site')
  await button('𝚁𝚎𝚜𝚞𝚖𝚎').props.action()
  eq(sites.length, 1, 'continue uses the same session')
  eq(opened.length, 2, 'continue reopens Safari')
  button('𝙱𝚊𝚌𝚔').props.action()
  button('𝙲𝙽')
  repeatPoll()
  eq(polled.length, 2, 'cancelling prevents a previously scheduled check')
  result = { uid: 'new', nickname: 'New' }
  await button('𝙸𝚗𝚝𝚕').props.action()
  button(addAccountTitle)
  eq(refreshed, 1, 'Safari success collapses the controls and refreshes the account list')
  button(addAccountTitle).props.action()
  await button('𝙺𝚎𝚢𝚌𝚑𝚊𝚒𝚗').props.action()
  button('𝙺𝚎𝚢𝚌𝚑𝚊𝚒𝚗')
  eq(refreshed, 1, 'cancelling the system picker leaves the methods visible')
  selected = 'valid'
  await button('𝙺𝚎𝚢𝚌𝚑𝚊𝚒𝚗').props.action()
  assert.deepEqual(saved, ['key'], 'valid Keychain entries are imported directly')
  eq(refreshed, 2, 'Keychain success refreshes the account list')
  assert.deepEqual(fallbackSites, ['cn'], 'new accounts keep the existing Keychain fallback')
  button(addAccountTitle)

  const account = { uid: 'existing', nickname: 'Existing', site: 'workbuddy' }
  const failure = () => only(render(), n => n.type === 'Failure', 'inline authorization error').props.error
  login.show({ step: 'method', account })
  result = null
  await button('𝚂𝚊𝚏𝚊𝚛𝚒').props.action()
  eq(sites.at(-1), account.site, 'reauthorization goes directly to the existing account site')
  eq(expectedUids.at(-1), account.uid, 'Safari checks the selected UID')
  login.show({ step: 'method', account: { ...account, uid: 'other' } })
  render()
  eq(login.account.uid, account.uid, 'a pending Safari session keeps its account')
  result = { uid: 'other', nickname: 'Other' }
  await button('𝚁𝚎𝚜𝚞𝚖𝚎').props.action()
  assert.match(failure(), /UID 不匹配/)
  eq(refreshed, 2, 'an unrelated Safari account does not refresh the list')
  result = { uid: account.uid, nickname: account.nickname }
  await button('𝚂𝚊𝚏𝚊𝚛𝚒').props.action()
  button(addAccountTitle)
  eq(refreshed, 3, 'Safari reauthorization returns to the account overview')

  login.show({ step: 'method', account })
  selected = 'other'
  await button('𝙺𝚎𝚢𝚌𝚑𝚊𝚒𝚗').props.action()
  assert.match(failure(), /UID 不一致/)
  assert.deepEqual(replacements, [], 'a different Keychain UID does not replace the credential')
  selected = account.uid
  await button('𝙺𝚎𝚢𝚌𝚑𝚊𝚒𝚗').props.action()
  assert.deepEqual(fallbackSites.slice(1), [account.site, account.site], 'Keychain parses both selections with the account site fallback')
  assert.deepEqual(replacements, [[account.uid, 3]], 'Keychain replaces only the expected credential version')
  button(addAccountTitle)
  eq(refreshed, 4, 'Keychain reauthorization returns to the account overview')
  assert.deepEqual(avatarRefreshes, ['new', 'key', 'existing', 'existing'], 'successful sign-ins refresh the same account avatar even when the profile is unavailable')
}

async function buttonsAndSwitches() {
  const h = hooks(), alerts = []
  const ui = load('ui/ActionControls.tsx', { './DashboardTheme': theme }, h, alerts)
  const wait = deferred(); let calls = 0
  const props = { title: 'test', action: () => { calls++; return wait.promise }, children: 'test' }
  const render = () => h.render(() => ui.PressButton(props))
  let button = render(); button.props.action(); button.props.action()
  eq(calls, 1, 'pending button prevents repeat')
  eq(render().props.scaleEffect, 0.975, 'pressed state')
  wait.reject(new Error('synthetic failure')); await tick()
  eq(alerts[0], 'synthetic failure', 'button reports failure')
  button.props.action(); await tick(); eq(calls, 2, 'button unlocks after failure')
  const disabled = h.render(() => ui.PressButton({ ...props, disabled: true }))
  disabled.props.action(); eq(calls, 2, 'disabled button ignores callback')
  let values = []
  let toggle = ui.SettingSwitch({ title: 'switch', value: false, onChanged: value => values.push(value) })
  toggle.props.onChanged(false); toggle.props.onChanged(true)
  eq(values.join(','), 'true', 'switch emits changed value only')
  toggle = ui.SettingSwitch({ title: 'switch', value: false, disabled: true, onChanged: value => values.push(value) })
  toggle.props.onChanged(true); eq(values.length, 1, 'disabled switch ignores callback')
  const completed = ui.ActionButton({ title: 'done', icon: 'x', action() {}, completed: true })
  eq(flat(completed).filter(node => node.type === ui.PressButton).length, 0, 'completed action has no button')
}

async function sharedBalance() {
  const calls = [], waits = []
  const shared = load('ui/sharedRefresh.ts', {})
  const { refreshBalance, refreshBalanceAfterMutation } = load('ui/balanceRefresh.ts', { './sharedRefresh': shared, '../local/upstream': { refreshBalance(uid) {
    calls.push(uid); const wait = deferred(); waits.push(wait); return wait.promise
  } } })
  const a = refreshBalance('a'), same = refreshBalance('a'), b = refreshBalance('b')
  eq(a, same, 'same uid shares pending request'); await tick(); eq(calls.join(','), 'a,b', 'other uid is independent')
  waits[0].reject(new Error('offline')); await assert.rejects(a, /offline/)
  const retry = refreshBalance('a'); await tick(); eq(calls.join(','), 'a,b,a', 'failure permits retry')
  waits[1].resolve({ credits: 3 }); waits[2].resolve({ credits: 5 }); await Promise.all([b, retry])
  const again = refreshBalance('a'); await tick(); eq(calls.length, 4, 'success does not cache')
  const after = refreshBalanceAfterMutation('a'); await tick()
  eq(calls.length, 4, 'post-mutation waits for prior read')
  waits[3].resolve({ credits: 6 }); await again; await tick()
  eq(calls.length, 5, 'post-mutation starts fresh read')
  waits[4].resolve({ credits: 7 }); await after
  const old = refreshBalance('a'); await tick()
  const afterFailure = refreshBalanceAfterMutation('a')
  waits[5].reject(new Error('old read failed')); await assert.rejects(old, /old read failed/); await tick()
  eq(calls.length, 7, 'post-mutation retries even if old read fails')
  waits[6].resolve({ credits: 8 }); await afterFailure
}

async function accountAvatars() {
  const renderer = componentRenderer()
  const url = 'https://images.example.invalid/photo.png'
  const item = { uid: 'portrait', nickname: 'Portrait', site: 'cn', enterpriseId: '', avatarUrl: url, avatarCheckedAt: 1 }
  const requests = []
  const ui = load('ui/Accounts.tsx', {
    '../local/store': {}, '../local/demo': {}, './DashboardTheme': theme,
    './ActionControls': { PressButton: 'PressButton' },
  }, { ...renderer.h, fetch: (url, options) => {
    const reply = deferred(); requests.push({ url, options, reply }); return reply.promise
  } }, [], { UIImage: { fromData: data => ({ frame: data.frame }) } })
  const render = () => renderer.render(ui.AccountList, { items: [item], refreshingAll: false, authorize() {}, requestRemove() {}, move() {} })
  const photo = () => flat(render()).find(n => n.type === 'Image' && n.props.frame?.width === 34)
  const replyWithImage = (index, frame) => requests[index].reply.resolve({ ok: true, headers: { get: () => null }, data: async () => ({ size: 10, frame }) })
  eq(photo().props.systemName, 'person.crop.circle', 'a photo has a placeholder while loading')
  eq(requests[0].url, url, 'fetch uses the avatar address')
  eq(requests[0].options.headers.Authorization, undefined, 'the image request does not send an account token')
  replyWithImage(0, 'old'); await tick()
  eq(photo().props.image?.frame, 'old', 'a decoded photo replaces the placeholder')
  item.avatarCheckedAt = 2
  eq(photo().props.image?.frame, 'old', 'the last photo stays visible while reloading')
  eq(requests[1].options.headers['Cache-Control'], 'no-cache', 'refresh revalidates the same image address')
  replyWithImage(1, 'new'); await tick()
  eq(photo().props.image?.frame, 'new', 'a new photo can arrive at the same address')
  item.avatarUrl = `${url}?updated=1`
  eq(photo().props.systemName, 'person.crop.circle', 'a different URL has a placeholder')
  requests[2].reply.reject(Error('offline')); await tick()
  eq(photo().props.systemName, 'person.crop.circle', 'a failed image still has a visible placeholder')
  item.avatarUrl = undefined
  item.enterpriseId = 'company'
  eq(photo().props.systemName, 'building.2', 'an old enterprise account keeps its default icon')
  eq(requests.length, 3, 'an account without an avatar address needs no image request')
}

async function accounts() {
  const renderer = componentRenderer(), alerts = [], calls = [], pending = new Map()
  let items = [
    { uid: 'a', nickname: 'Alpha', email: 'alpha@example.com', site: 'cn', credits: 0, total: 100, updatedAt: 1 },
    { uid: 'b', nickname: 'Beta', site: 'intl', error: 'expired', credits: 20, total: 50, updatedAt: 2 },
    { uid: 'c', nickname: 'Gamma', site: 'cn' },
    { uid: 'd', nickname: 'Delta', site: 'cn', credits: -1, updatedAt: 3 },
  ]
  let saveFails = false, removeFails = false, notifications = 0
  const store = { accounts: () => items.map(item => ({ ...item })),
    setAccountHttpEnabled(uid, enabled) { calls.push(`toggle:${uid}:${enabled}`); items.find(x => x.uid === uid).enabled = enabled },
    reorderAccounts(order) { calls.push(`order:${order.join(',')}`); if (saveFails) throw Error('write failed'); items = order.map(uid => items.find(x => x.uid === uid)) },
    removeAccount(uid) { calls.push(`remove:${uid}`); if (removeFails) throw Error('remove failed'); items = items.filter(item => item.uid !== uid) },
  }
  const ui = load('ui/Accounts.tsx', {
    '../local/store': store, '../local/demo': { demoAccounts: () => [], demoRefreshBalance: async () => {}, demoReorderAccounts() {}, demoSetAccountHttpEnabled() {}, isDemoAccount: () => false, subscribeDemo: () => () => {} },
    './balanceRefresh': { refreshBalance(uid) { calls.push(`refresh:${uid}`); const wait = deferred(); pending.set(uid, wait); return wait.promise } },
    './ActionControls': { IconAction: 'IconAction', ActionButton: 'ActionButton', PressButton: 'PressButton', SettingSwitch: 'SettingSwitch' },
    './Shared': { alertError: async error => { alerts.push(error.message) }, Hint: 'Hint' }, './DashboardTheme': theme,
  }, renderer.h, alerts)
  let authorization
  const render = () => renderer.render(ui.AccountsPanel, { revision: 0, onChanged: () => notifications++, authorize: account => { authorization = account } })
  const order = () => items.map(x => x.uid).join('')
  const swipeRow = uid => only(render(), n => n.props.leadingSwipeActions && flat(n).some(child => child.type === 'PressButton' && child.props.title?.startsWith(`${items.find(item => item.uid === uid).nickname}，`)), `swipe row ${uid}`)
  const swipeAction = (uid, side, title) => only(swipeRow(uid).props[side].actions, n => n.type === 'Button' && n.props.title === title, `${uid} ${side} ${title}`)
  const action = (uid, title) => swipeAction(uid, ['上移', '重新授权'].includes(title) ? 'leadingSwipeActions' : 'trailingSwipeActions', title).props.action()
  const ids = () => flat(render()).filter(n => n.type === 'PressButton' && items.some(item => n.props.title?.startsWith(`${item.nickname}，`)))
    .map(node => items.find(item => node.props.title.startsWith(`${item.nickname}，`))?.uid).join('')
  const swipeIds = () => flat(render()).filter(n => n.props.leadingSwipeActions).map(n => items.find(item => flat(n).some(child =>
    child.type === 'PressButton' && child.props.title?.startsWith(`${item.nickname}，`)))?.uid).filter(Boolean).join('')
  const texts = (tree = render()) => flat(tree).flatMap(n => n.props.children || []).filter(x => typeof x === 'string' || typeof x === 'number').map(String)
  const statuses = (tree = render()) => flat(tree).filter(n => n.type === 'PressButton').map(n => n.props.title)

  eq(ids(), 'abcd', 'all cards are visible in persisted order')
  const bars = node => flat(node).filter(n => n.type === 'GeometryReader').map(n => {
    const chart = n.props.children[0]({ size: { width: 100, height: 22 } })
    return flat(chart).find(child => child.type === 'RoundedRectangle' && child.props.frame?.width !== undefined)?.props.frame.width ?? 0
  })
  const row = name => only(render(), n => n.type === 'PressButton' && n.props.title?.startsWith(`${name}，`), `${name} inline row`)
  const creditCells = name => flat(row(name)).filter(n => n.type === 'RoundedRectangle').map(n => n.props.fill)
  assert.deepEqual(creditCells('Alpha'), ['well', 'well', 'well', 'well', 'well'], 'zero balance draws an empty heat scale')
  assert.deepEqual(creditCells('Beta'), ['heat1', 'heat2', 'well', 'well', 'well'], 'finite credits fill the corresponding heat cells')
  assert.deepEqual(creditCells('Gamma'), [], 'missing values omit the heat scale')
  assert.deepEqual(creditCells('Delta'), [], 'unlimited accounts omit the heat scale')
  assert.deepEqual(bars(swipeRow('a')), [], 'the collapsed row keeps detailed bars hidden')
  row('Alpha').props.action()
  assert.deepEqual(bars(swipeRow('a')), [100, 0], 'expanded zero balance draws an empty remaining bar')
  row('Beta').props.action()
  eq(row('Alpha').props.value, '已折叠', 'opening another account collapses the first')
  assert.deepEqual(bars(swipeRow('b')), [100, 40], 'expanded quota and remaining bars share a scale')
  row('Gamma').props.action()
  assert.deepEqual(bars(swipeRow('c')), [], 'missing values do not draw detailed bars')
  row('Delta').props.action()
  assert.deepEqual(bars(swipeRow('d')), [], 'unlimited accounts do not draw a percentage')
  row('Alpha').props.action()
  items[0].credits = 200
  render().props.onAppear()
  assert.deepEqual(bars(swipeRow('a')), [50, 100], 'a higher balance scales both bars without clipping')
  assert.deepEqual(creditCells('Alpha'), ['heat1', 'heat2', 'heat3', 'heat4', 'heat5'], 'a balance above quota fills all heat cells')
  row('Alpha').props.action()
  items[0].credits = 0
  render().props.onAppear()
  assert.ok(!flat(render()).some(n => n.props.title === addAccountTitle), 'management does not duplicate the add action')
  assert.ok(!texts().some(text => ['账号总数', '剩余积分合计', '平均剩余积分'].includes(text)), 'duplicate account totals are removed')
  assert.ok(statuses().some(text => text.includes('Alpha，正常') && text.includes('剩余积分 0')))
  assert.ok(statuses().some(text => text.includes('Beta，异常') && text.includes('剩余积分 20')))
  assert.ok(statuses().some(text => text.includes('Gamma，待检测')))
  assert.ok(statuses().some(text => text.includes('Delta，正常') && text.includes('不限量')))
  assert.ok(!flat(render()).some(n => n.props.title === '搜索账号' || n.props.title === '账号状态'), 'the account list has no search or status filter')
  items.push({ uid: 'e', nickname: 'Epsilon', site: 'cn' })
  render().props.onAppear()
  eq(ids(), 'abcde', 'opening account management reloads accounts added from the service')
  action('b', '重新授权')
  eq(authorization.uid, 'b', 'swipe passes the selected UID to the account page')
  eq(authorization.site, 'intl', 'swipe passes the selected account site')
  eq(notifications, 0, 'choosing an authorization method does not update accounts')
  eq(order(), 'abcde', 'revealing authorization methods leaves account order unchanged')
  row('Alpha').props.action()
  eq(row('Alpha').props.value, '已展开', 'the account expands in its own row')
  assert.ok(texts(swipeRow('a')).includes('UID a') && texts(swipeRow('a')).includes('alpha@example.com'), 'expanded details retain account identity')
  assert.ok(!flat(render()).some(n => n.props.sheet), 'the account list has no authorization sheet')
  assert.ok(!flat(render()).some(n => n.type === 'SettingSwitch' && n.props.title === '允许 HTTP 调用'), 'account details omit the individual HTTP switch')
  assert.ok(!flat(render()).some(n => n.type === 'Menu'), 'account rows have no more menu')
  assert.ok(!flat(render()).some(n => n.type === 'SettingSwitch'), 'account rows have no individual HTTP permission switch')
  assert.ok(!flat(render()).some(n => n.type === 'IconAction' && ['刷新余额', '重新授权'].includes(n.props.title)), 'details have no redundant actions')
  eq(swipeAction('b', 'leadingSwipeActions', '重新授权').props.systemImage, 'key.fill', 'swipe exposes a clear reauthorization icon')

  eq(swipeAction('b', 'trailingSwipeActions', '删除').props.systemImage, 'trash', 'right swipe exposes delete')
  eq(swipeAction('b', 'trailingSwipeActions', '删除').props.role, 'destructive', 'delete is destructive')
  eq(swipeAction('b', 'leadingSwipeActions', '上移').props.systemImage, 'arrow.up', 'left to right exposes move up')
  eq(swipeAction('b', 'trailingSwipeActions', '下移').props.systemImage, 'arrow.down', 'right to left exposes move down')
  removeFails = true
  action('b', '删除'); await tick()
  eq(order(), 'abcde', 'failed direct deletion retains account'); assert.ok(texts().includes('remove failed'), 'direct deletion failure is reported')
  removeFails = false
  action('b', '删除'); await tick()
  eq(order(), 'acde', 'swipe deletion removes the selected UID immediately')
  assert.ok(!flat(render()).some(n => n.props.confirmationDialog), 'swipe deletion has no confirmation dialog')

  assert.ok(!flat(render()).some(n => n.props.title === '刷新全部余额' || n.props.title === '刷新余额'), 'the account list does not duplicate refresh controls')

  eq(swipeAction('a', 'leadingSwipeActions', '上移').props.disabled, true, 'first card cannot move up')
  eq(swipeAction('e', 'trailingSwipeActions', '下移').props.disabled, true, 'last card cannot move down')
  saveFails = true; action('c', '下移'); await tick()
  eq(order(), 'acde', 'failed sort preserves order'); assert.ok(texts().includes('write failed'), 'sort failure is reported')
  saveFails = false; action('c', '下移'); eq(order(), 'adce', 'move down persists order')
  action('c', '上移'); eq(order(), 'acde', 'move up persists order')

  // Remount to exercise the empty pool and non-finite snapshots independently.
  items = []
  const emptyRenderer = componentRenderer()
  const emptyUi = load('ui/Accounts.tsx', {
    '../local/store': store, '../local/demo': { demoAccounts: () => [], demoRefreshBalance: async () => {}, demoReorderAccounts() {}, demoSetAccountHttpEnabled() {}, isDemoAccount: () => false, subscribeDemo: () => () => {} },
    './balanceRefresh': { refreshBalance: async () => {} },
    './ActionControls': { IconAction: 'IconAction', ActionButton: 'ActionButton', PressButton: 'PressButton', SettingSwitch: 'SettingSwitch' },
    './DashboardTheme': theme,
  }, emptyRenderer.h)
  const emptyRender = () => emptyRenderer.render(emptyUi.AccountsPanel, { revision: 0, onChanged() {}, authorize() {} })
  assert.ok(!texts(emptyRender()).some(value => value.includes('点上方')), 'the empty list does not repeat the add account instructions')
  eq(flat(emptyRender()).filter(n => n.props.title === addAccountTitle).length, 0, 'the empty list does not duplicate the add action')
  assert.ok(!texts(emptyRender()).includes('剩余积分合计'), 'account metrics wait for an account to exist')
  items = [{ uid: 'n', nickname: 'Invalid', site: 'cn', credits: NaN }, { uid: 'i', nickname: 'Infinite', site: 'cn', credits: Infinity }]
  const invalidRenderer = componentRenderer()
  const invalidUi = load('ui/Accounts.tsx', {
    '../local/store': store, '../local/demo': { demoAccounts: () => [], demoRefreshBalance: async () => {}, demoReorderAccounts() {}, demoSetAccountHttpEnabled() {}, isDemoAccount: () => false, subscribeDemo: () => () => {} },
    './balanceRefresh': { refreshBalance: async () => {} },
    './ActionControls': { IconAction: 'IconAction', ActionButton: 'ActionButton', PressButton: 'PressButton', SettingSwitch: 'SettingSwitch' },
    './DashboardTheme': theme,
  }, invalidRenderer.h)
  const invalidTree = invalidRenderer.render(invalidUi.AccountsPanel, { revision: 0, onChanged() {}, authorize() {} })
  eq(statuses(invalidTree).filter(text => text.includes('待检测') && text.includes('剩余积分 暂无数据')).length, 2, 'non-finite balances remain undetected')
}

async function demoRefreshDuringAdd() {
  const renderer = componentRenderer(), wait = deferred()
  let items = [], storeListener, demoReads = 0
  const demo = [
    { uid: 'demo-1', nickname: 'Sample', site: 'cn', credits: 1 },
    { uid: 'demo-2', nickname: 'Example', site: 'cn', credits: 2 },
    { uid: 'demo-3', nickname: 'Test', site: 'cn', credits: 3 },
  ]
  const ui = load('ui/Accounts.tsx', {
    '../local/store': { accounts: () => items.map(item => ({ ...item })),
      subscribeStore: listener => { storeListener = listener; return () => {} } },
    '../local/demo': { demoAccounts: () => { demoReads++; return demo.map(item => ({ ...item })) }, demoRefreshBalance: () => wait.promise,
      demoReorderAccounts(uid, direction) { const from = demo.findIndex(item => item.uid === uid); const to = from + direction
        if (from < 0 || to < 0 || to >= demo.length) return
        const [item] = demo.splice(from, 1); demo.splice(to, 0, item) },
      demoSetAccountHttpEnabled() {}, isDemoAccount: uid => uid.startsWith('demo-'), subscribeDemo: () => () => {} },
    './balanceRefresh': { refreshBalance: async () => {} },
    './ActionControls': { IconAction: 'IconAction', ActionButton: 'ActionButton', PressButton: 'PressButton', SettingSwitch: 'SettingSwitch' },
    './DashboardTheme': theme,
  }, renderer.h)
  let revision = 0
  const render = () => renderer.render(ui.AccountsPanel, { revision, onChanged() { revision++ }, authorize() {} })
  const action = title => only(render(), n => n.props.title === title, title)
  const swipeIds = () => flat(render()).filter(n => n.props.leadingSwipeActions).map(n => [...demo, ...items].find(item => flat(n).some(child =>
    child.type === 'PressButton' && child.props.title?.startsWith(`${item.nickname}，`)))?.uid).filter(Boolean).join(',')
  const isEmpty = () => !swipeIds() && flat(render()).some(n => n.type === 'ActionButton' && n.props.title === '查看演示')
  const isDemo = () => flat(render()).some(n => n.type === 'Text' && n.props.children.includes('演示账号'))
  const demoRow = name => only(render(), n => n.props.leadingSwipeActions && flat(n).some(child => child.type === 'PressButton' && child.props.title?.startsWith(`${name}，`)), name)
  const demoMoveDown = name => only(demoRow(name).props.trailingSwipeActions.actions,
    n => n.type === 'Button' && n.props.title === '下移', 'move demo account down')
  assert.ok(isEmpty(), 'initial empty pool shows real empty state')
  eq(demoReads, 0, 'demo data is not loaded before explicit entry')
  eq(swipeIds().length, 0, 'initial empty pool has no demo cards')
  action('查看演示').props.action()
  assert.ok(isDemo(), 'explicit demo is identified')
  eq(swipeIds(), 'demo-1,demo-2,demo-3', 'explicit entry shows three demo cards')
  demoMoveDown('Sample').props.action()
  eq(swipeIds(), 'demo-2,demo-1,demo-3', 'demo sort remains functional')
  action('退出演示').props.action()
  assert.ok(isEmpty(), 'exiting demo returns to real empty state')
  eq(swipeIds().length, 0, 'exit removes demo cards')
  action('查看演示').props.action()
  eq(swipeIds(), 'demo-2,demo-1,demo-3', 'reentry preserves demo order')
  items = [{ uid: 'cloud-synthetic', nickname: 'Restored', site: 'cn', credits: 4 }]
  storeListener()
  eq(swipeIds(), 'cloud-synthetic', 'cloud restore immediately replaces demo without parent revision')
  assert.ok(!isDemo(), 'cloud restore exits demo')
  items = []; storeListener()
  assert.ok(isEmpty(), 'empty store after restore remains real empty state')
  action('查看演示').props.action()
  assert.ok(!demoRow('Sample').props.leadingSwipeActions.actions.some(n => n.props.title === '重新授权'), 'demo accounts cannot be reauthorized')
  items = [{ uid: 'synthetic-real', nickname: 'Added', site: 'cn', credits: 2 }]
  storeListener()
  eq(swipeIds(), 'synthetic-real', 'adding first account immediately exits demo')
}

async function automaticBalances() {
  const h = hooks(), alerts = [], calls = [], profileCalls = [], catalogCalls = []
  let accountChange
  let startup, resume, cloudCheck, cleaned = false, cloudAdded = 0
  let ids = ['a', 'b']
  const requests = new Map(ids.map(uid => [uid, deferred()]))
  h.useEffect = effect => { startup ??= effect }
  h.Script = { onResume: handler => { resume = handler; return () => { resume = undefined } } }
  const app = load('ui/App.tsx', {
    '../local/store': { accounts: () => ids.map(uid => ({ uid })), credentialSyncEnabled: () => true,
      restoreSyncedAccounts: () => { const added = cloudAdded; cloudAdded = 0; return added },
      readableSyncedAccounts: () => ids.length, reconcileSyncedCredentials: () => ({ failed: 0, removed: 0 }),
      catalogAccountKey: () => ids.join(','), modelCatalogNeedsRefresh: () => false,
      subscribeStore: listener => { accountChange = listener; return () => { accountChange = undefined } } },
    '../local/gateway': { ensureModelCatalog: async () => { catalogCalls.push(ids.join(',')) } },
    './balanceRefresh': { refreshBalance: uid => { calls.push(uid); return requests.get(uid)?.promise } },
    '../local/upstream': { freshCredential: async () => {}, refreshAccountAvatar: async uid => { profileCalls.push(uid) } },
    './Dashboard': { DashboardPage: 'DashboardPage' },
  }, h, alerts, {
    setInterval: callback => { cloudCheck = callback; return 1 },
    clearInterval: () => { cleaned = true },
  })
  const dashboard = () => only(h.render(() => app.App()), n => n.type === 'DashboardPage', 'dashboard')
  eq(typeof dashboard().props.onRefresh, 'function', 'dashboard receives the pull-to-refresh callback')
  const cleanup = startup()
  resume()
  eq(calls.join(','), 'a,b', 'resume does not duplicate a pending startup refresh')
  eq(dashboard().props.refreshing, true, 'auto refresh busy')
  requests.get('a').resolve({ credits: 2 }); requests.get('b').reject(new Error('offline')); await tick()
  eq(alerts.length, 0, 'auto refresh has no manual alert')
  eq(dashboard().props.refreshing, false, 'auto refresh unlocks after partial failure')
  eq(dashboard().props.revision, 2, 'completed refresh updates report after resume')
  requests.clear()
  resume(); await tick()
  eq(calls.join(','), 'a,b,a,b', 'resume retries balance reads')
  ids.push('c'); cloudAdded = 1; cloudCheck(); await tick()
  eq(calls.join(','), 'a,b,a,b,a,b,c', 'synced account triggers another refresh')
  await dashboard().props.onRefresh()
  eq(calls.join(','), 'a,b,a,b,a,b,c,a,b,c', 'pull-to-refresh refreshes all current accounts')
  assert.deepEqual(profileCalls, calls, 'start, resume, cloud restore and pull-to-refresh also refresh avatars')
  accountChange(); accountChange(); await tick()
  assert.deepEqual(catalogCalls, ['a,b,c'], 'the model directory refreshes on a changed account pool')
  cleanup()
  eq(cleaned, true, 'cloud check is removed on unmount')
  eq(resume, undefined, 'resume handler is removed on unmount')
}

async function globalServiceActions() {
  const renderer = componentRenderer(), errors = [], calls = []
  let running = false
  let pending = deferred(), notifications = 0
  let host = '', port = 8787, lan = false
  const saved = []
  const gateway = { gatewayState: () => ({ running, lan, port, keptAlive: running, activityActive: false }),
    serviceAddress: () => `http://${host || '127.0.0.1'}:${port}`, serviceDefaultHost: () => '127.0.0.1',
    setGlobalServiceEnabled: value => { calls.push(value); return pending.promise },
    stopGateway: async () => { running = false; saved.push('stop') },
    startGateway: async () => { if (port === 9999) throw new Error('address in use'); running = true; saved.push('start') },
    setLanEnabled: value => { lan = value; saved.push('lan') },
    subscribeGateway: () => () => {},
  }
  const ui = load('ui/ReportControls.tsx', { '../local/gateway': gateway,
    '../local/store': { addressHost: () => host, listenPort: () => port,
      setAddressHost: value => { host = value; saved.push('host') }, setListenPort: value => { port = value; saved.push('port') } },
    './ActionControls': { SettingSwitch: 'SettingSwitch', ActionButton: 'ActionButton', PressButton: 'PressButton' },
    '../local/uiPreferences': { uiPreferences: () => ({ serviceSettingsExpanded: false }), saveUiPreferences() {} },
    './DashboardTheme': { ...theme, ReportHeader: 'ReportHeader' }, './Shared': { alertError: async e => { errors.push(e.message) } } }, renderer.h)
  const accountsLink = element('NavigationLink', { accessibilityLabel: '全部账户' })
  function ServiceFixture() {
    return element(ui.ServiceControl, { control: ui.useServiceControl(() => notifications++), accountsLink })
  }
  const render = () => renderer.render(ServiceFixture, {})
  const isStartStop = n => n?.type === 'ActionButton' && ['启动服务', '停止服务'].includes(n.props.title)
  const text = tree => flat(tree).filter(n => n.type === 'Text').flatMap(n => n.props.children).join(' ')
  const initial = render()
  const tintedCard = only(initial, n => n.type === 'VStack' && n.props.background?.style === 'greenWash', 'tinted service card')
  const header = only(tintedCard, n => n.type === 'HStack' && n.props.children.some(isStartStop), 'service header')
  assert.match(text(header), /HTTP API 服务/)
  assert.ok(!flat(tintedCard).includes(accountsLink), 'the account entry is outside the HTTP status card')
  const overview = only(initial, n => n.type === 'ReportHeader', 'service overview title')
  eq(overview.props.title, '服务概览', 'the account entry shares a row with the section title')
  eq(overview.props.trailing, accountsLink, 'the overview has one account entry')
  const isSettingsButton = n => n?.type === 'PressButton' && n.props.title === '连接设置'
  const settingsArea = only(tintedCard, isSettingsButton, 'full Base URL control')
  assert.match(text(settingsArea), /^未监听 仅本机访问 Base URL http:/, 'the entire status and address area is interactive')
  only(settingsArea, n => n.props.contentShape === 'rect' && n.props.frame?.maxWidth === 'infinity', 'full-width hit area')
  assert.ok(!flat(settingsArea).some(n => n.type === 'ActionLabel'), 'the folded area has no arrow')
  const menu = only(tintedCard, n => n.props.contextMenu, 'long-press menu')
  only(menu.props.contextMenu.menuItems, n => n.type === 'Button' && n.props.title === '复制 Base URL', 'copy remains available on long press')
  assert.ok(!flat(tintedCard).some(n => n.type === 'Hairline'), 'the collapsed card has no divider under listener status')
  assert.doesNotMatch(text(tintedCard), /展开连接设置/)
  assert.doesNotMatch(text(initial), /已授权/, 'authorization summary is absent from the service card')
  const action = () => only(render(), isStartStop, 'single start/stop action')
  const status = () => text(render())
  const settings = () => only(render(), isSettingsButton, 'inline connection settings')
  eq(action().props.title, '启动服务', 'a stopped listener offers start')
  eq(action().props.iconOnly, true, 'start and stop keep their accessibility label without visible button text')
  assert.match(status(), /仅本机访问/)
  assert.doesNotMatch(status(), /明文 HTTP/)
  const opening = action().props.action()
  await action().props.action()
  eq(calls.join(','), 'true', 'single flight')
  eq(action().props.busy, true, 'action reflects pending operation')
  eq(settings().props.disabled, true, 'settings are locked while the service is changing')
  running = true
  pending.reject(new Error('partial failure')); await opening
  eq(errors[0], 'partial failure', 'failure reported')
  eq(notifications, 1, 'failure notifies account views')
  eq(action().props.title, '停止服务', 'action follows actual listener with mixed authorization')
  assert.match(status(), /监听中/, 'the actual listener state is displayed')
  pending = deferred()
  const closing = action().props.action()
  await action().props.action()
  eq(calls.join(','), 'true,false', 'action can close a listener with mixed authorization')
  running = false; pending.resolve(); await closing
  eq(notifications, 2, 'success notifies account views')
  eq(action().props.title, '启动服务', 'closed state read back')
  pending = deferred(); const retry = action().props.action()
  running = true
  pending.resolve(); await retry
  eq(action().props.title, '停止服务', 'action reflects active listener after retry')
  assert.ok(!flat(render()).some(n => n.type === 'SettingSwitch'), 'global service switch is removed')
  const address = () => only(settings(), n => n.type === 'Text' && n.props.children.some(value => typeof value === 'string' && value.startsWith('http')), 'displayed Base URL')
  const settingsState = () => settings().props.value.split('，')[0]
  eq(text(address()), 'http://127.0.0.1:8787/v1', 'Base URL includes the API path')
  eq(address().props.fontDesign, 'monospaced', 'the address uses a code font')
  eq(settingsState(), '已折叠', 'settings start collapsed')
  const isLanAction = n => n.type === 'PressButton' && n.props.title === '允许局域网访问'
  const lanAction = () => only(render(), isLanAction, 'numeric LAN control')
  const field = title => only(render(), n => n.type === 'TextField' && n.props.title === title, title)
  const submit = title => field(title).props.onSubmit()
  assert.ok(!flat(render()).some(isLanAction), 'form is absent when collapsed')
  settings().props.action()
  eq(settingsState(), '已展开', 'tapping the area expands settings')
  assert.ok(!flat(settings()).some(n => n.type === 'ActionLabel'), 'the expanded area also hides the arrow')
  settings().props.action()
  eq(settingsState(), '已折叠', 'tapping the area again collapses settings')
  assert.ok(!flat(render()).some(isLanAction), 'the second tap hides the form')
  settings().props.action()
  assert.ok(!flat(render()).some(n => n.props.icon === 'checkmark'), 'the separate save button is gone')
  eq(field('监听端口').props.keyboardType, 'numbersAndPunctuation', 'the port keyboard has a return key')
  for (const title of ['主机名或 IP', '监听端口']) eq(field(title).props.submitLabel, 'done', `${title} offers Done`)
  eq(text(lanAction()), '允许局域网访问 0 # 0 关闭 · 1 开启', 'LAN displays 0 with an inline hint')
  eq(saved.length, 0, 'opening the form writes nothing')
  lanAction().props.action(); await tick()
  eq(text(lanAction()), '允许局域网访问 1 # 0 关闭 · 1 开启', 'tapping LAN applies immediately')
  eq(lan, true, 'the listener scope is saved without a separate confirm')
  eq(saved.join(','), 'stop,lan,start', 'a running listener restarts with the new scope')
  assert.match(status(), /明文 HTTP/, 'enabling LAN shows the warning')
  settings().props.action()
  eq(settingsState(), '已折叠', 'the settings can be folded after switching LAN')
  settings().props.action()
  eq(settingsState(), '已展开', 'folding and unfolding reopens the form')
  eq(text(lanAction()), '允许局域网访问 1 # 0 关闭 · 1 开启', 'the applied LAN state survives folding and unfolding')
  lanAction().props.action(); await tick()
  eq(text(lanAction()), '允许局域网访问 0 # 0 关闭 · 1 开启', 'a second tap switches LAN back off')
  eq(saved.join(','), 'stop,lan,start,stop,lan,start', 'each tap restarts the listener with the new scope')
  await submit('主机名或 IP')
  eq(settingsState(), '已折叠', 'submitting an unchanged form collapses it')
  eq(saved.length, 6, 'unchanged settings do not restart the listener')
  settings().props.action()
  field('监听端口').props.onChanged('70000')
  await submit('监听端口')
  eq(settingsState(), '已展开', 'invalid ports leave the form open')
  eq(saved.length, 6, 'invalid port leaves the service untouched')
  field('主机名或 IP').props.onChanged('dev.local')
  field('监听端口').props.onChanged('8989')
  await submit('主机名或 IP')
  eq(settingsState(), '已折叠', 'submitting valid settings collapses the form')
  eq(saved.join(','), 'stop,lan,start,stop,lan,start,host,port,stop,start', 'service restarts with its saved listener settings')
  eq(text(address()), 'http://dev.local:8989/v1', 'Base URL follows the saved settings')
  eq(calls.join(','), 'true,false,true', 'connection changes do not override account authorization')
  settings().props.action()
  field('监听端口').props.onChanged('9999')
  field('主机名或 IP').props.onChanged('failed.local')
  await submit('监听端口')
  eq(errors.at(-1), 'address in use', 'failed restart reports the original error')
  eq(settingsState(), '已展开', 'failed save leaves settings open')
  eq(text(address()), 'http://dev.local:8989/v1', 'failed restart restores the original address')
  assert.ok(running && !lan, 'failed restart restores the original listener')
  field('主机名或 IP').props.onChanged('draft.local')
  settings().props.action()
  eq(settingsState(), '已折叠', 'folding keeps the unsaved draft instead of discarding it')
  settings().props.action()
  eq(settingsState(), '已展开', 'the form folds and unfolds again')
  eq(text(field('主机名或 IP').props.value), 'draft.local', 'an unsaved text draft survives folding')
  eq(text(lanAction()), '允许局域网访问 0 # 0 关闭 · 1 开启', 'the LAN switch keeps its applied value across folds')
}

function globalServiceStates() {
  const h = hooks()
  let running = false, items = [{ enabled: true }], defaultEnabled = false
  const ui = load('ui/ReportControls.tsx', { '../local/gateway': {
    gatewayState: () => ({ running, port: 8787, lan: false }),
    serviceAddress: () => 'http://127.0.0.1:8787', serviceDefaultHost: () => '127.0.0.1' },
    '../local/store': { accounts: () => items, globalAccountEnabled: () => defaultEnabled, addressHost: () => '', listenPort: () => 8787 },
    './ActionControls': { SettingSwitch: 'SettingSwitch', ActionButton: 'ActionButton', PressButton: 'PressButton' },
    '../local/uiPreferences': { uiPreferences: () => ({ serviceSettingsExpanded: false }), saveUiPreferences() {} },
    './DashboardTheme': theme, './Shared': { alertError: async () => {} } }, h)
  const render = () => h.render(() => ui.ServiceControl({ control: ui.useServiceControl(() => {}), accountsLink: null }))
  const accountRenderer = componentRenderer()
  const { AccountsPage } = load('ui/Dashboard.tsx', {
    '../local/store': {}, './Accounts': {}, './Data': {}, './Checkin': {}, './ReportControls': {}, './Sync': {},
    './DashboardTheme': theme, './ActionControls': { ActionButton: 'ActionButton' }, './LoginPanel': loadLoginControls(accountRenderer.h),
  }, accountRenderer.h)
  const renderAccounts = () => accountRenderer.render(AccountsPage, { items, defaultEnabled, onChanged() {} })
  const accountStatus = () => flat(renderAccounts()).filter(n => n.type === 'Text').flatMap(n => n.props.children).join(' ')
  const action = () => only(render(), n => n.type === 'ActionButton' && n.props.iconOnly, 'start/stop action')
  const add = () => only(renderAccounts(), n => n.type === 'ActionButton' && n.props.title === addAccountTitle, 'add account action')
  eq(add().props.kind, 'secondary', 'account onboarding is secondary once accounts exist')
  const status = () => flat(render()).filter(n => n.type === 'Text').flatMap(n => n.props.children).join(' ')
  eq(action().props.title, '启动服务', 'authorized account does not turn on a stopped listener')
  running = true; items = [{ enabled: false }]
  eq(action().props.title, '停止服务', 'listener can be stopped even with all accounts disabled')
  assert.match(accountStatus(), /0\/1 已授权/, 'account summary uses the actual authorization count')
  items = []
  eq(action().props.title, '停止服务', 'empty pool still reflects listener')
  assert.match(status(), /监听中/, 'service still shows the listener state')
  assert.match(accountStatus(), /暂无账号.*默认停用/, 'empty pool explains the configured default')
  eq(add().props.kind, 'primary', 'account onboarding is prominent for an empty pool')
  running = false; defaultEnabled = true
  eq(action().props.title, '启动服务', 'empty pool with stopped listener offers start')
  assert.match(status(), /未监听/, 'service shows the stopped listener state')
  assert.match(accountStatus(), /暂无账号.*默认启用/, 'account default is independent of the listener state')
}

;(async () => {
  const selected = new Set(process.argv.slice(2))
  for (const [name, test] of Object.entries({ homeLayout, inlineCredentials, usageDemoEntry, syncButtons, buttonsAndSwitches, sharedBalance, accounts, accountAvatars, demoRefreshDuringAdd, automaticBalances, globalServiceActions, globalServiceStates })) {
    if (selected.size && !selected.has(name)) continue
    await test(); console.log(`PASS ${name}`)
  }
  process.exit(0)
})().catch(error => { console.error(String(error), error?.stack || ''); process.exit(1) })
