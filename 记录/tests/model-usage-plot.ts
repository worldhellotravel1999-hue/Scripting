import { Script } from "scripting"
import { identifyModelBrand } from "../ui/brands"
import type { RequestRecord } from "../local/store"
import { compactUsage, emptyAggregate, type UsageArchive } from "../local/usageArchive"
import { chinaDate, chinaDayStart, dailyModelMetrics, dailyUsage, dayMillis, recentModels, relationPosition, reportRequests, summarizeModels } from "../ui/modelUsageVisuals"
import { demoReport } from "../ui/demoData"

function check(condition: boolean, message: string) {
  if (!condition) throw new Error(message)
}

const demo = demoReport(1_000_000_000)
check(demo.entries.length >= 6 && demo.catalog.length === 3, "演示数据应包含可展示的请求和模型")
check(demo.entries.every(entry => entry.at <= 1_000_000_000), "演示记录不得晚于当前时间")
check(summarizeModels(demo.entries, demo.catalog, demo.items).every(row => row.credits !== null && row.balance !== null), "演示应提供积分与余额")

const entries: RequestRecord[] = [
  { at: 30, model: "cn:deepseek-v4", ok: true, tokens: 100, durationMs: 200, creditsSpent: 0.5, cacheHitTokens: 30, cacheMissTokens: 70 },
  { at: 10, model: "cn:deepseek-v4", ok: false, tokens: 200, durationMs: 400, creditsSpent: 1, cacheHitTokens: 50, cacheMissTokens: 50 },
  { at: 10, model: "missing" },
]
const catalog = [{ id: "deepseek-v4", name: "DeepSeek V4", realm: "cn" as const, uids: ["a", "b"] }]
const items = [
  { uid: "a", nickname: "A", site: "cn" as const, enterpriseId: "", credits: 10 },
  { uid: "b", nickname: "B", site: "cn" as const, enterpriseId: "", credits: 20 },
]
const zero = relationPosition({ requests: 2, credits: 0 }, 4, 10)
const point = relationPosition({ requests: 3, credits: 2.5 }, 4, 10)
const missing = relationPosition({ requests: 2, credits: null }, 4, 10)
check(zero.x === 0.5 && zero.y === 0, "零积分必须位于零轴")
check(point.x === 0.75 && point.y === 0.25, "节点应按请求次数和积分的真实比例定位")
check(missing.x === 0.5 && missing.y === null, "缺失积分不能当作零绘制")
check(relationPosition({ requests: 1, credits: 0 }, 1, 0).y === 0, "全零积分仍在零轴")
const rows = summarizeModels(entries, catalog, items)
check(rows.map(row => row.name).join(",") === "DeepSeek V4,missing", "模型应按请求次数、名称排序")
check(rows[0].requests === 2 && rows[0].id === "deepseek-v4", "带区域前缀的模型按目录显示")
check(recentModels([{ at: 5, model: "cn:deepseek-v4" }, { at: 40, model: "missing" }, { at: 30, model: "cn:deepseek-v4" }], catalog, rows).map(row => row.name).join(",") === "missing,DeepSeek V4", "最近模型应按实际时间去重排序，不按请求次数排序")
check(recentModels(entries, catalog, rows, 1).length === 1 && recentModels([], catalog, rows).length === 0, "最近模型应遵守数量限制和空记录")
check(rows[0].credits === 1.5 && rows[0].tokens === 300 && rows[0].latency === 200, "应汇总真实用量")
check(rows[0].success === 0.5 && rows[0].cache === 0.4 && rows[0].balance === 30, "成功率、缓存命中与账号余额应正确")
check(rows[1].credits === null && rows[1].tokens === null && rows[1].success === null && rows[1].cache === null && rows[1].latency === null && rows[1].balance === null, "旧记录的未知指标不得显示为零")
const partial = summarizeModels([...entries, { at: 1, model: "cn:deepseek-v4" }], catalog, items)[0]
check(partial.credits === 1.5 && partial.missingCredits === 1, "部分回传显示已知积分及缺报次数")
check(summarizeModels(entries, catalog, items.slice(0, 1))[0].balance === 10, "过时目录中已删除的账号不得清空当前余额")
check(summarizeModels(entries, catalog, [items[0], { ...items[1], credits: undefined }])[0].balance === null, "当前账号缺少余额时应保留未知状态")
check(summarizeModels(entries, catalog, [items[0], { ...items[1], credits: -1 }])[0].unlimited, "不限量账号应显示不限量")
for (const [id, file] of [["cn:deepseek-v4.1-flash", "deepseek"], ["gemini-pro", "google-color"], ["global:kimi-k3", "kimi"], ["cn:claude-sonnet-4-6", "claude"], ["global:grok-4", "grok"], ["mimo-v2.6", "mimo"], ["ibm/granite-4.1-8b", "ibm"]]) {
  check(identifyModelBrand(id, id).logo === `assets/logos/${file}.png`, `模型标志不匹配 ${id}`)
}
const midnight = Date.parse("2026-12-02T16:00:00Z")
const now = midnight + 60_000
check(chinaDayStart(now) === midnight && chinaDate(midnight - 1) === "2026-12-02", "日界线应使用北京时间")
const globalModel = { ...catalog[0], realm: "global" as const, name: "DeepSeek V4 Global", uids: ["a", "c", "c"] }
const internationalAccount = { ...items[0], uid: "c", site: "intl" as const, credits: 5 }
const activity = dailyUsage([
  { at: midnight - 7 * dayMillis, model: "cn:deepseek-v4" },
  { at: midnight - 1, model: "deepseek-v4" },
  { at: midnight, model: "cn:deepseek-v4" },
  { at: now, model: "global:deepseek-v4" },
  { at: now + 1, model: "cn:deepseek-v4" },
], [...catalog, globalModel], -Infinity, now)
check(activity.days.length === 7 && activity.days[6] === midnight, "热力图最多显示七个自然日")
check(activity.counts.size === 1 && activity.counts.get("deepseek-v4")?.join(",") === "0,0,0,0,0,1,2", "同模型的旧记录、国内和国际记录应合并到同一组")
check(activity.totals.join(",") === "0,0,0,0,0,1,2" && activity.maxCount === 2, "合并后每日合计与热力图仍应共享有效计数")
const mixedEntries = [...entries, { at: 10, model: "deepseek-v4", creditsSpent: 4 },
  { at: 20, model: "global:deepseek-v4", creditsSpent: 0.5, ok: true, durationMs: 400 },
  { at: 5, model: "global:deepseek-v4.1", creditsSpent: 2 }]
for (const directory of [catalog, [globalModel, ...catalog], [...catalog, globalModel], []]) {
  const report = summarizeModels(mixedEntries, directory, [...items, internationalAccount])
  const model = report[0]
  check(model.key === "deepseek-v4" && model.requests === 4 && model.credits === 6 && model.latency === 300,
    "同模型的用量应合并，且不受目录刷新或顺序影响")
  check(model.name === (directory.length ? "DeepSeek V4" : "deepseek-v4"), "同模型使用一个目录名称")
  check(report.find(row => row.key === "deepseek-v4.1")?.credits === 2, "不同版本仍应各自统计")
  check(recentModels(mixedEntries, directory, report).filter(row => row.key === model.key).length === 1, "最近使用也只显示一次")
  if (directory.includes(globalModel)) {
    check(model.balance === 35 && dailyUsage(mixedEntries, directory, -Infinity, now, [...items, internationalAccount])
      .balanceByModel.get(model.key)?.at(-1) === 35, "两个站点的余额只计入各账号一次")
  }
}
const outside = dailyUsage([{ at: midnight - 8 * dayMillis, model: "cn:deepseek-v4" }], catalog, -Infinity, now)
check(outside.maxCount === 0 && outside.totals.every(count => count === 0), "七天内无记录时热力图不得显示虚构的最高值")
const filtered = dailyUsage([{ at: midnight, model: "deepseek-v4" }, { at: now, model: "deepseek-v4" }], catalog, now - 1, now)
check(filtered.days.length === 1 && filtered.counts.get("deepseek-v4")?.[0] === 1, "首日只计入所选时段内的记录")
const chartNow = Date.parse("2026-12-05T12:00:00Z")
const chartCatalog = [
  { id: "deepseek-v4", name: "DeepSeek V4", realm: "cn" as const, uids: ["a", "b"] },
  { id: "glm-5.2", name: "GLM-5.2", realm: "cn" as const, uids: ["solo"] },
]
const chartYesterday = chinaDate(chartNow - dayMillis)
const snapshotItems = [
  { uid: "a", nickname: "A", enterpriseId: "", site: "cn" as const, credits: 90, updatedAt: chartNow, balanceHistory: [{ day: chartYesterday, at: chartNow - dayMillis, credits: 80 }] },
  { uid: "b", nickname: "B", enterpriseId: "", site: "cn" as const, credits: 30, updatedAt: chartNow, balanceHistory: [{ day: chartYesterday, at: chartNow - dayMillis, credits: 20 }] },
  { uid: "solo", nickname: "Solo", enterpriseId: "", site: "cn" as const, credits: 0, updatedAt: chartNow },
]
const balanceActivity = dailyUsage([], chartCatalog, -Infinity, chartNow, snapshotItems)
const balanceMetrics = dailyModelMetrics(balanceActivity, "deepseek-v4")
check(balanceActivity.balanceByModel.get("deepseek-v4")?.[5] === 100
  && balanceActivity.balanceByModel.get("deepseek-v4")?.[6] === 120, "账号日余额应按刷新时的北京时间合并模型的所有账号")
check(balanceMetrics.yesterday?.balance === 100 && balanceMetrics.daily[6]?.balance === 120, "余额趋势应提供昨天与当天的真实快照")
check(balanceMetrics.yesterday?.credits === null && balanceMetrics.yesterday?.tokens === null && balanceMetrics.yesterday?.success === null,
  "只有余额快照时不能推断同期请求指标")
check(balanceActivity.balanceByModel.get("glm-5.2")?.[6] === 0, "余额为零时应保留可绘制的真实零值")
const noHistoryActivity = dailyUsage([], chartCatalog, -Infinity, chartNow, [
  { ...snapshotItems[0], balanceHistory: [] }, { ...snapshotItems[1], balanceHistory: [] }, snapshotItems[2],
])
const noHistoryBalance = noHistoryActivity.balanceByModel.get("deepseek-v4")
check(noHistoryBalance?.slice(0, -1).every(value => value === null) === true && noHistoryBalance?.[6] === 120
  && noHistoryActivity.balanceByModel.get("glm-5.2")?.[6] === 0, "没有每日历史的账号只显示今天的最新余额")

const chartEntries: RequestRecord[] = [
  { ...entries[0], at: now - dayMillis },
  { ...entries[1], at: now - dayMillis + 1 },
  { ...entries[0], at: now, creditsSpent: 0 },
  { at: now, model: "missing" },
]
const chartActivity = dailyUsage(chartEntries, catalog, -Infinity, now)
const chart = dailyModelMetrics(chartActivity, "deepseek-v4")
check(chart.daily[4] === null && chart.daily[5]?.credits === 1.5 && chart.daily[6]?.credits === 0, "趋势应区分空白日期和已知零值")
check(chart.daily[5]?.success === 0.5 && chart.daily[5]?.cache === 0.4 && chart.daily[5]?.latency === 200, "趋势应重用各项指标的聚合口径")
check(chart.yesterday?.credits === 0.5 && chart.yesterday?.success === 1, "同期比较应排除昨天同一时间之后的请求")
check(dailyModelMetrics(dailyUsage(chartEntries, catalog, now - dayMillis, now), "deepseek-v4").yesterday === null, "昨天的起始时段未选中时不得给出同期比较")
check(dailyModelMetrics(chartActivity, "missing").daily[6]?.tokens === null, "旧记录未提供的指标不得画成零值")
const retried = reportRequests([
  { at: midnight - 1, requestId: "same", accountUid: "a", model: "cn:deepseek-v4", ok: false, rejected: true },
  { at: midnight, model: "global:deepseek-v4" },
  { at: midnight - 1, requestId: "same", accountUid: "b", model: "cn:deepseek-v4", ok: true, creditsSpent: 0.0125, durationMs: 480 },
])
check(retried.length === 2 && retried.some(item => item.accountUid === "b"), "同请求换号只统计最终一次，旧记录保留")
const retryRows = summarizeModels(retried, [...catalog, globalModel], items)
const retryDaily = dailyUsage(retried, [...catalog, globalModel], -Infinity, now)
check(retryRows.reduce((sum, item) => sum + item.requests, 0) === retryDaily.totals.reduce((sum, count) => sum + count, 0)
  && retryDaily.totals[5] === 1 && retryDaily.totals[6] === 1, "排行、热力图和每日合计共享同一份请求")
check(retryRows.length === 1 && retryRows[0].requests === 2 && retryRows[0].credits === 0.0125, "合并地区后仍应保留最终账号回传的积分，并且不重复计入换号请求")

const many = Array.from({ length: 1006 }, (_, index): RequestRecord => ({
  at: index + 1, model: index % 2 ? "cn:test" : "global:test", requestId: `request-${index}`, creditsSpent: 0,
}))
const compacted = compactUsage(many, { throughAt: 0, days: {} }, 1000, 7)
check(compacted.kept.length === 1000 && compacted.kept[0].at === 7, "超过明细上限时只保留最新 1000 条")
check(compacted.archive.throughAt === 7 && compacted.archive.days["1970-01-01"]?.test.requests === 6,
  "滚出明细的记录应按模型进入归档，而不是丢弃")
check(Object.keys(compacted.archive.days["1970-01-01"] ?? {}).join(",") === "test", "归档按模型 ID 合并区域前缀")
const oldStart = chinaDayStart(Date.parse("2026-12-11T04:00:00+08:00")) - 10 * dayMillis
const oldDay = chinaDate(oldStart + 1000)
const retryArchive = compactUsage([
  { at: oldStart + 1000, model: "cn:glm-5.2", requestId: "retry", rejected: true, ok: false, creditsSpent: 1 },
  { at: oldStart + 1000, model: "global:glm-5.2", requestId: "retry", ok: true, creditsSpent: 0.5, durationMs: 400 },
  { at: oldStart + 2000, model: "cn:deepseek-v4", creditsSpent: 0.2 },
  { at: Date.parse("2026-12-11T04:00:00+08:00"), model: "cn:glm-5.2", creditsSpent: 0.1, ok: true },
], { throughAt: 0, days: {} }, 1000, 7)
check(retryArchive.kept.length === 1 && retryArchive.archive.days[oldDay]?.["glm-5.2"]?.requests === 1
  && retryArchive.archive.days[oldDay]?.["glm-5.2"]?.credits === 0.5, "同请求换号只归档最终一次并保留最终积分")
check(retryArchive.archive.days[oldDay]?.["deepseek-v4"]?.requests === 1, "旧的自然日整体滚入归档")
const repeatedCompaction = compactUsage([
  { at: oldStart + 1000, model: "cn:glm-5.2", requestId: "retry", rejected: true, ok: false, creditsSpent: 1 },
  { at: oldStart + 1000, model: "global:glm-5.2", requestId: "retry", ok: true, creditsSpent: 0.5, durationMs: 400 },
  { at: oldStart + 2000, model: "cn:deepseek-v4", creditsSpent: 0.2 },
  { at: Date.parse("2026-12-11T04:00:00+08:00"), model: "cn:glm-5.2", creditsSpent: 0.1, ok: true },
], retryArchive.archive, 1000, 7)
check(!repeatedCompaction.changed && repeatedCompaction.archive.days[oldDay]?.["glm-5.2"]?.requests === 1,
  "重复压缩不得重复累加归档")

const archivedNow = Date.parse("2026-12-11T04:00:00+08:00")
const archivedDayStart = chinaDayStart(archivedNow - 2 * dayMillis)
const archivedDay = chinaDate(archivedDayStart)
const archivedGlm = { ...emptyAggregate(), requests: 3, credits: 1.5, creditSamples: 3, tokens: 300,
  tokenSamples: 3, success: 2, outcomes: 3, cacheHit: 30, cacheMiss: 70, cacheSamples: 3,
  latency: 600, latencySamples: 3 }
const archive: UsageArchive = {
  throughAt: archivedNow - dayMillis,
  days: { [archivedDay]: { "glm-5.2": archivedGlm, "deepseek-v4": { ...emptyAggregate(), requests: 1 } } },
}
const archivedRows = summarizeModels([], chartCatalog, [], archive, -Infinity, archivedNow)
const archivedGlmRow = archivedRows.find(row => row.id === "glm-5.2")
check(!!archivedGlmRow && archivedGlmRow.requests === 3 && archivedGlmRow.credits === 1.5
  && archivedGlmRow.tokens === 300 && archivedGlmRow.success === 2 / 3 && archivedGlmRow.cache === 0.3
  && archivedGlmRow.latency === 200, "归档模型应保留请求、积分、Token、成功率、缓存和耗时")
const mergedGlm = summarizeModels([{ at: archivedNow, model: "cn:glm-5.2", creditsSpent: 0.5, ok: true, tokens: 100 }],
  chartCatalog, [], archive, -Infinity, archivedNow).find(row => row.id === "glm-5.2")!
check(mergedGlm.requests === 4 && mergedGlm.credits === 2 && mergedGlm.tokens === 400, "归档与最近明细应按模型合计")
check(summarizeModels([], chartCatalog, [], archive, archivedNow - dayMillis, archivedNow).length === 0,
  "时段筛选应排除归档中的旧自然日")
const archivedActivity = dailyUsage([], chartCatalog, -Infinity, archivedNow, [], archive)
check(archivedActivity.counts.get("glm-5.2")?.[4] === 3 && archivedActivity.totals[4] === 4,
  "每日图应计入归档中的自然日计数")
const archivedMetrics = dailyModelMetrics(archivedActivity, "glm-5.2")
check(archivedMetrics.daily[4]?.credits === 1.5 && archivedMetrics.daily[4]?.success === 2 / 3,
  "矩阵趋势应直接复用归档指标")
const archivedPlusRaw = dailyUsage([{ at: archivedDayStart + 3_600_000, model: "glm-5.2", creditsSpent: 0.5 }],
  chartCatalog, -Infinity, archivedNow, [], archive)
check(archivedPlusRaw.counts.get("glm-5.2")?.[4] === 4 && dailyModelMetrics(archivedPlusRaw, "glm-5.2").daily[4]?.credits === 2,
  "同一天的归档与明细应合并，不覆盖也不重复")
Script.exit("通过：模型分组、缺失值、余额快照、品牌图标、分日用量、归档合并、压缩去重和矩阵趋势。")
