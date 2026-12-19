# 系统翻译首翻提速（2026-12-14）

## 用户报告
系统翻译（选中文字 → 系统翻译面板）**第一次**翻译非常慢，之后正常；主界面不慢。

## 根因
1. `installedOnly`（预热用的「只走已安装语言」标记）是假硬闸：`runSystemBatch` 只在首层判断，失败后一路回退 `translatePartWithFallback` → `translateWithRetry` → 宿主 `Translation.translate`。宿主在面板刚呈现、无 UI 的重叠期实测可挂 >20s，且独占 `HOST_REQUEST_SLOTS`（并发 1），把紧接着的卡片首翻一起堵住。
2. 面板默认 `sourceLanguage = "auto"`；`detectedAutoSourceLanguage` 门槛是置信度≥0.95 且领先≥0.20，短句/随机后缀常判不出 → 源语言仍是 `auto` → installed 快路径（要求明确源语言）被跳过 → 卡片落到宿主。
3. 第一次之后命中跨进程缓存（7 天），看起来「自己好了」。

## 改动（仅系统翻译扩展链路）
- `core/translate.ts`
  - 新增 `runInstalledOnlyEngine`：只 `translateInstalledBatch`，失败统一转 `InstalledTranslationUnavailableError` 立即抛，不重试/不分组回退/不触达宿主。
  - `runSystemEngine` 开头 `if (request.installedOnly) return runInstalledOnlyEngine(...)`。
  - `translateWithRetry`、`translatePartWithFallback` catch 里对 `installedOnly` 直接终止（第二道防线）。
  - `systemOnly = engineMode === "system" || installedOnly`（installedOnly 不参与谷歌竞速）。
  - `prewarmSystemTranslation` 返回 `Promise<SystemPrewarmResult{ok,durationMs,shortText,reason}>`，按卡片同一套口径解析 auto 源语言，支持注入 `translationHost`（测试用），永不抛错。
- `core/system-cache.ts`：`queueSystemTranslationCache`（下一轮宏任务落盘）+ `flushSystemTranslationCache`（`readSystemTranslationCache` 前、`finishTranslation` 时冲刷）。
- `core/diag.ts`（新增）：24 条环形缓冲写共享 Storage，延后落盘；事件 `provider.start / provider.prewarm / provider.presented / card.firstEngine / session.finish`，含 engine/engineMs/wallMs/长度。
- `translation_ui_provider.tsx`：预热在 `present` 前发车；面板保持静态导入（实测 73ms）。
- `core/session.ts`：`finishTranslation` 冲刷缓存与诊断。

## 实测
- `translateInstalledBatch`：en→zh 冷 3094ms / 热 581、430ms；zh→en 冷 286ms / 热 233ms。
- 面板模块 import 73ms（二次 1ms）。
- 引擎侧冷启动 ≈2.5s 是天花板；原来十几秒全在宿主挂起 + 排队。

## 回归
新增：`tests/system-prewarm-gate.ts`（gate-1..5）、`tests/system-cache-deferred.ts`、`tests/system-diag.ts`、`tests/probe-installed-cold.ts`。
复跑通过：`system-installed-engine`、`system-only-engine`、`long-translation`、`translation-snapshot`、`guarded-callbacks`、`appstore-long-race`、`screen-lines-completeness`、`screen-overlay-check`、`screen-lines-race`（冷却断言偶发抖动，复跑 7645ms 通过）。
全项目 TS 诊断 0 错误。

## 待验证（真机）
在系统翻译面板实际选中一段文字，读 `Storage.get("lingo_translation_diag_v1", { shared: true })`：
- `provider.prewarm.ok=true` 且 `ms` 与卡片首翻无叠加 → 达标；
- 若 `card.firstEngine.wallMs` 仍 >3s，看 `engine`：system 但慢 = 引擎侧；出现宿主耗时 = 仍有落地回退路径。
