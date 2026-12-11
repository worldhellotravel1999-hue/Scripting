import type { Account, ModelEntry, RequestRecord } from "../local/store"
import { chinaDate, dayMillis } from "./modelUsageVisuals"

export type DemoReport = { entries: RequestRecord[]; catalog: ModelEntry[]; items: Account[] }

/** Local-only data for previewing the usage surface before requests exist. */
export function demoReport(now: number): DemoReport {
  const models = ["cn:glm-5.2", "cn:deepseek-v4.1", "global:kimi-k3"]
  const uids = ["demo-cn-01", "demo-cn-02", "demo-global-01"]
  const counts = [[1, 0, 2], [4, 1, 1], [1, 0, 0], [3, 5, 1], [6, 2, 0], [4, 4, 2], [7, 3, 2]]
  return {
    items: [
      { uid: uids[0], nickname: "演示账号 A", site: "cn", enterpriseId: "", credits: 8420,
        updatedAt: now, balanceHistory: Array.from({ length: 7 }, (_, index) => ({
          day: chinaDate(now - (6 - index) * dayMillis), at: now - (6 - index) * dayMillis,
          credits: [10420, 10180, 9840, 9560, 9140, 8820, 8420][index],
        })) },
      { uid: uids[1], nickname: "演示账号 B", site: "cn", enterpriseId: "", credits: 3210 },
      { uid: uids[2], nickname: "演示账号 C", site: "intl", enterpriseId: "", credits: 5400 },
    ],
    catalog: [
      { id: "glm-5.2", name: "GLM-5.2", realm: "cn", uids: [uids[0]] },
      { id: "deepseek-v4.1", name: "DeepSeek V4.1", realm: "cn", uids: [uids[1]] },
      { id: "kimi-k3", name: "Kimi K3", realm: "global", uids: [uids[2]] },
    ],
    entries: counts.flatMap((day, offset) => day.flatMap((count, model) => Array.from({ length: count }, (_, index) => ({
      at: now - (counts.length - 1 - offset) * dayMillis, model: models[model],
      ok: model !== 1 || index % 4 !== 2, tokens: 1200 + index * 210, durationMs: 760 + index * 120,
      creditsSpent: [0.18, 0.76, 0.45][model] + index * 0.015, cacheHitTokens: 300 + index * 30, cacheMissTokens: 600 + index * 45,
    })))),
  }
}
