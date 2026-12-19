import {
  Button,
  Circle,
  HStack,
  Image,
  ProgressView,
  Rectangle,
  RoundedRectangle,
  Spacer,
  Text,
  VStack,
  ZStack,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "scripting"
import { translateText } from "../core/translate"
import { recordDiag } from "../core/diag"
import { detectedAutoSourceLanguage } from "../core/source-language"
import type { TTSState } from "../core/tts"
import { subscribeSpeaking, toggleSpeak, restartSpeak, stopSpeaking, speakingSnapshot } from "../core/tts"
import { safeTimeout } from "../core/guarded"
import { SystemTranslationWaitError } from "../core/system_engine"
import { finishTranslation } from "../core/session"
import { CopyButton, languageShortLabel } from "./common"
import { FontText } from "./font-text"
import { AnimText } from "./anim-text"

const LOADING_PHRASES = ["正在连接翻译引擎…", "正在理解原文语境…", "正在组织译文表达…"]
// A long page may contain many native requests. Do not leave the card's UI
// spinning forever when one native promise stalls; the late promise is still
// ignored by requestId and the user gets an explicit retry state.
const TRANSLATION_RUN_TIMEOUT_MS = 3 * 60 * 1000

function LoadingCaption(props: { active: boolean }) {
  const [index, setIndex] = useState(0)
  const timerRef = useRef<any>(null)
  useEffect(() => {
    if (!props.active) return
    const schedule = () => {
      timerRef.current = safeTimeout(() => {
        setIndex((current) => (current + 1) % LOADING_PHRASES.length)
        schedule()
      }, 1800)
    }
    schedule()
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    }
  }, [props.active])
  if (!props.active) return <Text font="caption" foregroundStyle="tertiaryLabel"> </Text>
  return (
    <HStack spacing={6}>
      <AnimText font="caption" foregroundStyle="tertiaryLabel" anim="opacity" dur={0.4}>
        {LOADING_PHRASES[index]}
      </AnimText>
      <Image
        systemName="ellipsis"
        font="caption2"
        foregroundStyle="tertiaryLabel"
        contentTransition="symbolEffect"
        symbolEffect={{ effect: "pulse", value: index }}
      />
    </HStack>
  )
}

export type TranslationCardResult = {
  languageCode: string
  text: string
  error: string
  loading: boolean
}

export type TranslationCardSnapshot = {
  sourceText: string
  results: TranslationCardResult[]
}

type CardMenuAction = { label: string; run: () => void }
export type CardMenuRequest = { actions: CardMenuAction[] }

type TranslationCardProps = {
  id: string
  sourceLanguage: string
  targetLanguages: string[]
  initialText?: string
  initialResults?: TranslationCardResult[]
  compact?: boolean
  readOnly?: boolean
  flat?: boolean
  autoTranslate?: boolean
  /** 只显示译文，隐藏原文区域（App Store 搜索双应用对比用） */
  translationOnly?: boolean
  /** 译文显示在原文上方（App Store 分享页用），其余布局不变。 */
  translationFirst?: boolean
  revealTranslation?: boolean
  /** 变化时强制重新翻译（刷新按钮用），即使内容相同。 */
  translationToken?: number
  /**
   * "system" 默认只走系统 Translation；系统翻译面板会再传 allowGoogle，
   * 让谷歌快路径与系统引擎竞速（纯系统冷启动 1.5–3.1s 压不下去）。
   */
  engineMode?: "race" | "system"
  /** 仅 engineMode="system"：允许谷歌快路径与系统引擎竞速（系统翻译面板首翻提速）。 */
  allowGoogle?: boolean
  allowsReplacement?: boolean
  /** 系统 Translation UI：面板传入后，readOnly 卡的长按唤起面板自绘小菜单（系统菜单按压时会缩小界面）。 */
  onMenuRequest?: (request: CardMenuRequest) => void
  translationHost?: Translation
  priority?: number
  /** 发布说明等长文本逐段走 batch，避免整篇请求卡死。 */
  preferSequential?: boolean
  /** 默认辅助识别整篇与短词；false 保留原生自动检测。 */
  stabilizeAutoSource?: boolean
  /** 系统 Translate 中自动纠正当前输入与旧源语言选择的冲突。 */
  autoCorrectSourceLanguage?: boolean
  /** 自动识别成功后通知父视图更新当前源语言显示。 */
  onSourceLanguageDetected?: (languageCode: string | null) => void
  /** 父视图保存的当前卡片识别结果，跨 compact 重建仍保留。 */
  detectedSourceLanguage?: string
  /** 页面刷新/详情请求期间暂停启动翻译；请求完成后自动恢复。 */
  translationEnabled?: boolean
  translationDelayMs?: number
  /** 一次完整翻译成功后回报译文，供上层写入跨进程快照缓存。 */
  onSnapshot?: (results: TranslationCardResult[]) => void
  isCancelled?: () => boolean
  foregroundStyle?: any
  gradientColors?: [string, string]
  /** 深色模式宿主背景；缺省按 flat 使用页面色或卡片色。 */
  darkBackground?: string
  onCompleted?: (id: string, snapshot: TranslationCardSnapshot) => void
  onDelete?: (id: string) => void
}

type TargetResult = TranslationCardResult

const CARD_FILL = { light: `#FFFFFF` as const, dark: `#1C1C1E` as const }

function targetCodes(values: string[]) {
  const result: string[] = []
  for (const value of values) {
    if (!value || result.includes(value)) continue
    result.push(value)
    if (result.length === 3) break
  }
  return result.length ? result : ["zh-Hans"]
}

function restoredResults(values: string[], saved?: TranslationCardResult[]) {
  const byLanguage = new Map((saved || []).map((item) => [item.languageCode, item]))
  return targetCodes(values).map((languageCode) => {
    const item = byLanguage.get(languageCode)
    return item
      ? { ...item, languageCode, loading: false }
      : { languageCode, text: "", error: "", loading: false }
  })
}

/** 恢复同语言旧译文并清掉 error（内容切换/目标语言变化两处共用）。 */
function clearedRestoredResults(values: string[], saved?: TranslationCardResult[]) {
  return restoredResults(values, saved).map((item) => ({ ...item, error: "" }))
}

function submittedTextAfterReturn(previous: string, next: string) {
  const insertedLength = next.length - previous.length
  if (insertedLength !== 1 && insertedLength !== 2) return null

  let index = 0
  while (index < previous.length && previous[index] === next[index]) index += 1
  const inserted = next.slice(index, index + insertedLength)
  if (inserted !== "\n" && inserted !== "\r\n") return null
  if (next.slice(index + insertedLength) !== previous.slice(index)) return null
  return previous
}

function normalizedCardHeight(targetCount: number) {
  return 300 + Math.max(1, Math.min(3, targetCount)) * 58
}

function CardFrame(props: {
  compact: boolean
  readOnly: boolean
  flat?: boolean
  targetCount: number
  children?: any
  onDelete?: () => void
}) {
  const frame = props.compact
    ? { minHeight: 92, alignment: "leading" as any }
    : props.readOnly
      ? { alignment: "leading" as any }
      : { minHeight: normalizedCardHeight(props.targetCount), alignment: "leading" as any }

  return (
    <VStack
      alignment="leading"
      spacing={0}
      padding={props.flat ? { horizontal: 0, vertical: 0 } : { horizontal: 18, vertical: 20 }}
      frame={{ maxWidth: "infinity", ...frame }}
      background={props.flat ? undefined : <RoundedRectangle fill={CARD_FILL} cornerRadius={24} />}
      clipShape={props.flat ? undefined : { type: "rect", cornerRadius: 24, style: "continuous" }}
      trailingSwipeActions={props.onDelete ? {
        allowsFullSwipe: false,
        actions: [
          <Button title="删除" systemImage="trash" role="destructive" action={props.onDelete} />,
        ],
      } : undefined}
    >
      {props.children}
    </VStack>
  )
}

function IconButton(props: {
  systemName: string
  action: () => void | Promise<void>
  disabled?: boolean
  foregroundStyle?: any
}) {
  return (
    <Button action={props.action} disabled={props.disabled} buttonStyle="plain">
      <Image
        systemName={props.systemName}
        font="title3"
        foregroundStyle={props.foregroundStyle || "systemBlue"}
      />
    </Button>
  )
}

function CircleActionButton(props: {
  systemName: string
  action: () => void | Promise<void>
  disabled?: boolean
}) {
  const foreground = props.disabled ? "secondaryLabel" : "systemBlue"
  return (
    <Button action={props.action} disabled={props.disabled} buttonStyle="plain">
      <ZStack frame={{ width: 50, height: 50 }}>
        <Circle fill="#D0D3DA" frame={{ width: 50, height: 50 }} />
        <Image systemName={props.systemName} font="title3" foregroundStyle={foreground} />
      </ZStack>
    </Button>
  )
}

/** 原文 / 译文标题行的朗读按钮：定时器驱动的呼吸灯 + 三态切换（空闲淡呼吸 / 播放亮呼吸 / 暂停静止）。 */
function SpeakButton(props: { ttsKey: string; text: string; languageCode: string }) {
  const [state, setState] = useState<TTSState>("idle")
  const [pulse, setPulse] = useState(false)
  // 订阅状态并带一次对账：对账用的是 tts 模块的权威快照（已按 currentKey
  // 归属折算全局引擎状态），暂停 A 段不会让 B 段按钮误显暂停。
  useEffect(() => {
    let disposed = false
    let timer: any = null
    const unsubscribe = subscribeSpeaking((payload) => {
      if (disposed) return
      if (timer) clearTimeout(timer)
      setState(payload.key === props.ttsKey ? payload.state : "idle")
      timer = safeTimeout(async () => {
        timer = null
        if (disposed) return
        const snapshot = await speakingSnapshot()
        if (disposed) return
        setState(snapshot.key === props.ttsKey ? snapshot.state : "idle")
      }, 500)
    })
    return () => {
      disposed = true
      if (timer) clearTimeout(timer)
      unsubscribe()
    }
  }, [props.ttsKey])
  const speaking = state === "speaking"
  const paused = state === "paused"
  // repeatForever 对 value 驱动动画不生效，改用定时器往复翻转 pulse，
  // 每次 value 变化都重放动画，形成稳定呼吸。播放时周期更短、幅度更大；暂停时静止。
  useEffect(() => {
    if (paused) return
    let timer: any = null
    const schedule = () => {
      timer = safeTimeout(() => {
        setPulse((current) => !current)
        schedule()
      }, speaking ? 850 : 1900)
    }
    setPulse(false)
    schedule()
    return () => { if (timer) clearTimeout(timer) }
  }, [speaking, paused])
  const anim = { animation: Animation.smooth({ duration: speaking ? 0.85 : 1.9 }), value: pulse }
  // 连点两下（450ms 内）→ 从头重播；单次点击 → 暂停/续播。
  // 用时间戳判断而非系统双击手势：单击 action 立即响应，双击的第一次
  // 点先暂停/续播、第二次紧接重播，最终状态就是从头播放，无手势冲突。
  const lastTapAt = useRef(0)
  function handleTap() {
    const now = Date.now()
    if (now - lastTapAt.current < 450) {
      lastTapAt.current = 0
      void restartSpeak(props.ttsKey, props.text, props.languageCode)
      return
    }
    lastTapAt.current = now
    void toggleSpeak(props.ttsKey, props.text, props.languageCode)
  }
  return (
    <Button
      action={handleTap}
      disabled={!props.text.trim()}
      buttonStyle="plain"
    >
      <ZStack frame={{ width: 30, height: 30 }}>
        <Circle
          fill={speaking
            ? { colors: ["rgba(90,160,255,0.40)", "rgba(170,120,255,0.35)"], startPoint: "top", endPoint: "bottom" }
            : { colors: ["rgba(90,160,255,0.14)", "rgba(170,120,255,0.12)"], startPoint: "top", endPoint: "bottom" }}
          frame={{ width: 26, height: 26 }}
          blur={6}
          opacity={paused ? 0.5 : (pulse ? (speaking ? 0.95 : 0.45) : 0.15)}
          scaleEffect={paused ? 1 : (pulse ? (speaking ? 1.3 : 1.08) : 0.85)}
          animation={anim}
        />
        <Image
          systemName={paused ? "pause.fill" : speaking ? "speaker.wave.2.fill" : "speaker.wave.2"}
          font="title3"
          foregroundStyle={{
            colors: speaking
              ? ["rgba(80,155,255,0.95)", "rgba(160,110,255,0.9)"]
              : ["rgba(80,155,255,0.75)", "rgba(160,110,255,0.7)"],
            startPoint: "top",
            endPoint: "bottom",
          }}
          opacity={speaking ? 0.95 : 0.75}
          scaleEffect={paused ? 1 : (pulse ? (speaking ? 1.08 : 1.03) : 0.97)}
          animation={anim}
          contentTransition="symbolEffect"
        />
      </ZStack>
    </Button>
  )
}

/** 面板自绘长按菜单里的“复制”：行为与 CopyButton 一致（复制成功轻震，失败静默）。 */
function copyText(value: string) {
  if (!value.trim()) return
  void Pasteboard.setString(value).then(() => { try { HapticFeedback.lightImpact() } catch {} }).catch(() => {})
}

export function TranslationCard(props: TranslationCardProps) {
  const readOnly = !!props.readOnly
  const compact = !!props.compact
  const translationOnly = !!props.translationOnly
  // core/translate picks engines per card: Google+System race by default,
  // system-only when the sheet passes engineMode="system" without allowGoogle,
  // and system+Google race when the system Translate panel opts into allowGoogle.
  const autoTranslate = props.autoTranslate === true
  const translationEnabled = props.translationEnabled !== false
  const normalizedTargets = targetCodes(props.targetLanguages)
  const targetSignature = normalizedTargets.join("|")
  const [sourceText, setSourceText] = useState(String(props.initialText || ""))
  const [results, setResults] = useState<TargetResult[]>(() => restoredResults(normalizedTargets, props.initialResults))
  const [isTranslating, setIsTranslating] = useState(false)
  const [autoDetectedSourceLanguage, setAutoDetectedSourceLanguage] = useState<string | null>(() => (
    props.detectedSourceLanguage
      || (props.autoCorrectSourceLanguage || props.sourceLanguage === "auto"
        ? detectedAutoSourceLanguage(String(props.initialText || ""))
        : undefined)
  ) ?? null)
  const displayIdentityRef = useRef({
    sourceLanguage: props.sourceLanguage,
    initialText: String(props.initialText || ""),
    detectedSourceLanguage: props.detectedSourceLanguage,
  })
  const requestId = useRef(0)
  const sourceTextRef = useRef(String(props.initialText || ""))
  const lastEditedTextRef = useRef(String(props.initialText || ""))
  const debounceTimer = useRef<any>(null)
  const submitTimer = useRef<any>(null)
  const watchdogTimer = useRef<any>(null)
  const completedRef = useRef(false)
  /**
   * 跨进程译文快照：新进程首次挂载就带着完整译文时直接显示，不再重新翻译。
   * 仅在原文与 translationToken 都没变时生效，用户刷新/重试仍会真正翻译。
   */
  const snapshotRef = useRef({ text: String(props.initialText || ""), token: props.translationToken })
  /** 本次挂载内已完成的译文：同一内容重复触发 effect 时直接复用。 */
  const lastCompleteRef = useRef<{ text: string; token: number | undefined; results: TranslationCardResult[] } | null>(null)
  function completeSnapshotCoversTargets() {
    const currentText = String(props.initialText || "")
    const currentToken = props.translationToken
    const last = lastCompleteRef.current
    const saved = last && last.text === currentText && last.token === currentToken
      ? last.results
      : (snapshotRef.current.text === currentText && snapshotRef.current.token === currentToken ? props.initialResults : undefined)
    if (!saved?.length) return false
    return normalizedTargets.every((code) => {
      const item = saved.find((result) => result.languageCode === code)
      return !!item && !!item.text.trim() && !item.error
    })
  }

  function clearWatchdog() {
    if (watchdogTimer.current) clearTimeout(watchdogTimer.current)
    watchdogTimer.current = null
  }

  /** 父级撤销（非被新一轮取代）时的收尾：否则 3 分钟 watchdog 滞留、
   *  isTranslating 残留 true，只能等下一次 effect 修正。被新一轮取代时
   *  （父级未撤销）不动任何共享状态——新 run 已自管 watchdog 与状态。 */
  function finishCancelledRun() {
    if (props.isCancelled?.() !== true) return
    clearWatchdog()
    setIsTranslating(false)
  }

  function updateResult(languageCode: string, patch: Partial<TargetResult>) {
    setResults((current) => current.map((item) => (
      item.languageCode === languageCode ? { ...item, ...patch } : item
    )))
  }

  const runTranslation = useEffectEvent(async () => {
    if (!translationEnabled || props.isCancelled?.()) return
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current)
      debounceTimer.current = null
    }
    if (submitTimer.current) {
      clearTimeout(submitTimer.current)
      submitTimer.current = null
    }
    const source = sourceTextRef.current.trim()
    const sourceLanguage = props.sourceLanguage
    const translationHost = props.translationHost
    const languages = targetCodes(props.targetLanguages)
    const id = requestId.current + 1
    requestId.current = id
    const isCancelled = () => id !== requestId.current || props.isCancelled?.() === true
    completedRef.current = false

    if (props.autoCorrectSourceLanguage || props.sourceLanguage === "auto") {
      // A changed input starts a new language decision. This notification is
      // session state only; it never changes the saved language preference.
      setAutoDetectedSourceLanguage(null)
      try { props.onSourceLanguageDetected?.(null) } catch {}
    }

    if (!source) {
      setResults(restoredResults(languages))
      setIsTranslating(false)
      return
    }

    setIsTranslating(true)
    clearWatchdog()
    watchdogTimer.current = safeTimeout(() => {
      clearWatchdog()
      if (isCancelled()) return
      // Invalidate this run so a late native response cannot restore stale text.
      requestId.current += 1
      setResults((current) => current.map((item) => ({
        ...item,
        loading: false,
        error: item.text.trim()
          ? "翻译等待时间过长，已保留当前译文；请点重试。"
          : "翻译等待时间过长，请点重试。",
      })))
      setIsTranslating(false)
    }, TRANSLATION_RUN_TIMEOUT_MS)
    // 内容切换（更新/说明互换、刷新）时保留上一轮译文，不清空已显示文本：
    // 清空会让展开面板高度瞬间塌缩，ScrollView 偏移超出内容形成整页白屏；
    // 新译文到达后原位替换（与超时「已保留当前译文」语义一致）。
    setResults((current) => languages.map((languageCode) => {
      const existing = current.find((item) => item.languageCode === languageCode)
      const sameLanguage = sourceLanguage !== "auto" && sourceLanguage === languageCode
      return {
        languageCode,
        text: existing?.text ?? "",
        error: sameLanguage ? "源语言和目标语言不能相同。" : "",
        loading: !sameLanguage,
      }
    }))

    // Targets run serially (native Translation sessions are not reliably
    // re-entrant); each target uses core/translate with this card's engine mode
    // (default Google/System race, system-only for the system Translate sheet).
    const translateOne = async (languageCode: string) => {
      if (sourceLanguage !== "auto" && sourceLanguage === languageCode) {
        return {
          languageCode,
          ok: false,
          text: "",
          error: "源语言和目标语言不能相同。",
        }
      }
      try {
        const requestStartedAt = Date.now()
        const translated = await translateText(source, {
          sourceLanguageCode: sourceLanguage,
          targetLanguageCode: languageCode,
          translationHost,
          engineMode: props.engineMode,
          allowGoogle: props.allowGoogle,
          priority: props.priority,
          preferSequential: props.preferSequential,
          stabilizeAutoSource: props.stabilizeAutoSource,
          autoCorrectSourceLanguage: props.autoCorrectSourceLanguage,
          onEngineResolved: (info) => {
            // 只诊断系统面板：首翻速度问题就在这里定位（预热命中/引擎/耗时）。
            if (props.engineMode === "system" && languageCode === languages[0]) {
              recordDiag("card.firstEngine", {
                engine: info.engine,
                engineMs: info.durationMs,
                wallMs: Date.now() - requestStartedAt,
                length: source.length,
                source: sourceLanguage,
                target: languageCode,
              })
            }
          },
          onSourceLanguageDetected: (languageCode) => {
            if (!isCancelled()) {
              setAutoDetectedSourceLanguage(languageCode)
              props.onSourceLanguageDetected?.(languageCode)
            }
          },
          isCancelled,
          onProgress: (partial) => {
            if (!isCancelled() && partial.trim()) {
              updateResult(languageCode, { text: partial, error: "", loading: true })
            }
          },
        })
        const value = translated.trim()
        if (!isCancelled()) {
          updateResult(languageCode, {
            text: value,
            error: value ? "" : "翻译引擎返回了空译文。",
            loading: false,
          })
        }
        return {
          languageCode,
          ok: !!value,
          text: value,
          error: value ? "" : "翻译引擎返回了空译文。",
        }
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : String(reason)
        if (!isCancelled()) {
          updateResult(languageCode, {
            error: message,
            loading: false,
          })
        }
        return { languageCode, ok: false, text: "", error: message, terminal: reason instanceof SystemTranslationWaitError }
      }
    }

    const outcomes: Array<{
      languageCode: string
      ok: boolean
      text: string
      error: string
    }> = []
    for (const languageCode of languages) {
      if (isCancelled()) { finishCancelledRun(); return }
      const outcome = await translateOne(languageCode)
      outcomes.push(outcome)
      if (isCancelled()) { finishCancelledRun(); return }
      if ("terminal" in outcome && outcome.terminal) {
        for (const remaining of languages.slice(outcomes.length)) {
          updateResult(remaining, { error: outcome.error, loading: false })
          outcomes.push({ languageCode: remaining, ok: false, text: "", error: outcome.error })
        }
        break
      }
    }

    if (isCancelled()) {
      finishCancelledRun()
      return
    }
    clearWatchdog()
    setIsTranslating(false)
    if (outcomes.length > 0 && outcomes.every((item) => item.ok)) {
      const completeResults = outcomes.map((item) => ({
        languageCode: item.languageCode,
        text: item.text,
        error: "",
        loading: false,
      }))
      lastCompleteRef.current = { text: source, token: props.translationToken, results: completeResults }
      try {
        props.onSnapshot?.(completeResults)
      } catch {}
    }
    if (!readOnly && !compact && outcomes.length > 0 && outcomes.every((item) => item.ok)) {
      if (!completedRef.current) {
        completedRef.current = true
        props.onCompleted?.(props.id, {
          sourceText: source,
          results: outcomes.map((item) => ({
            languageCode: item.languageCode,
            text: item.text,
            error: item.error,
            loading: false,
          })),
        })
      }
    }
  })

  useEffect(() => {
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current)
      if (submitTimer.current) clearTimeout(submitTimer.current)
      clearWatchdog()
      requestId.current += 1
      stopSpeaking()
    }
  }, [])

  useEffect(() => {
    const identity = {
      sourceLanguage: props.sourceLanguage,
      initialText: String(props.initialText || ""),
      detectedSourceLanguage: props.detectedSourceLanguage,
    }
    const previous = displayIdentityRef.current
    const textChanged = previous.initialText !== identity.initialText
    const sameAsCurrentText = identity.initialText === sourceTextRef.current
    const sourceChanged = previous.sourceLanguage !== identity.sourceLanguage
    const textChangedWithoutInternalEdit = textChanged && !sameAsCurrentText
    if (sourceChanged || textChangedWithoutInternalEdit) {
      // A genuinely new source/input invalidates the old card decision.
      setAutoDetectedSourceLanguage(null)
    } else if (previous.detectedSourceLanguage !== identity.detectedSourceLanguage) {
      // Parent feedback is the authoritative per-card session state. Do not
      // clear it while synchronizing the compact/completed card row.
      setAutoDetectedSourceLanguage(identity.detectedSourceLanguage || null)
    }
    displayIdentityRef.current = identity
  }, [props.sourceLanguage, props.initialText, props.detectedSourceLanguage])

  useEffect(() => {
    if (!readOnly || props.initialText === undefined) return
    const next = String(props.initialText || "")
    if (next !== sourceTextRef.current) {
      // Invalidate before the state update schedules the next translation effect.
      requestId.current += 1
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current)
        debounceTimer.current = null
      }
      if (submitTimer.current) {
        clearTimeout(submitTimer.current)
        submitTimer.current = null
      }
      clearWatchdog()
      sourceTextRef.current = next
      lastEditedTextRef.current = next
      setSourceText(next)
      // 内容切换保留旧译文（见 runTranslation），避免高度骤减造成白屏。
      setResults((current) => clearedRestoredResults(normalizedTargets, current))
      setIsTranslating(false)
      completedRef.current = false
    }
  }, [props.initialText, readOnly])

  useEffect(() => {
    // Completed cards own a persisted translation snapshot. Never clear it
    // when ForEach rebuilds the row after switching to compact mode.
    if (compact) return
    requestId.current += 1
    completedRef.current = false
    setResults((current) => clearedRestoredResults(normalizedTargets, current))
    setIsTranslating(false)
    if (debounceTimer.current) clearTimeout(debounceTimer.current)
    clearWatchdog()
    if (!autoTranslate || !translationEnabled || !sourceTextRef.current.trim()) return
    // 已有完整快照且用户没刷新：保留现成译文，不发起任何翻译请求。
    if (completeSnapshotCoversTargets()) {
      setIsTranslating(false)
      return
    }
    const delay = props.translationDelayMs ?? (readOnly ? 0 : 700)
    debounceTimer.current = safeTimeout(() => { void runTranslation() }, Math.max(0, delay))
    return () => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current)
      clearWatchdog()
    }
  }, [props.sourceLanguage, targetSignature, autoTranslate, translationEnabled, readOnly, sourceText, compact, props.translationToken, props.translationDelayMs, props.priority, props.preferSequential, props.stabilizeAutoSource, props.autoCorrectSourceLanguage])

  function updateInputText(value: string) {
    const previous = lastEditedTextRef.current
    const submittedText = submittedTextAfterReturn(previous, value)
    const next = submittedText ?? value
    requestId.current += 1
    completedRef.current = false
    lastEditedTextRef.current = next
    sourceTextRef.current = next
    setSourceText(next)
    setResults(restoredResults(normalizedTargets))
    setIsTranslating(false)
    clearWatchdog()
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current)
      debounceTimer.current = null
    }
    if (submittedText !== null && next.trim()) submitTranslation()
  }

  function submitTranslation() {
    if (submitTimer.current) clearTimeout(submitTimer.current)
    submitTimer.current = safeTimeout(() => {
      submitTimer.current = null
      void runTranslation()
    }, 60)
  }

  function clear() {
    requestId.current += 1
    completedRef.current = false
    stopSpeaking()
    if (debounceTimer.current) clearTimeout(debounceTimer.current)
    sourceTextRef.current = ""
    lastEditedTextRef.current = ""
    setSourceText("")
    setResults(restoredResults(normalizedTargets))
    setIsTranslating(false)
    clearWatchdog()
  }

  async function copyTranslations() {
    const value = results
      .filter((item) => item.text.trim())
      .map((item) => item.text.trim())
      .join("\n\n")
    if (!value) return
    try { await Pasteboard.setString(value) } catch {}
  }

  const shownSourceLanguage = (props.autoCorrectSourceLanguage || props.sourceLanguage === "auto")
    ? (props.detectedSourceLanguage || autoDetectedSourceLanguage || props.sourceLanguage)
    : props.sourceLanguage

  // 自绘长按菜单（系统面板）：在文本正上方盖一层几乎透明的 Rectangle 接管长按。
  // 文本本身（WebView 字体 / 动画 Text / 普通 Text）不再挂任何手势，避免被吞或抢手势。
  // 注意：每个位置必须用独立的元素实例（menuOverlay 工厂），共享实例会串菜单。
  const menuOverlay = (fire: () => void) => (
    <Rectangle fill="rgba(0,0,0,0.003)"
      contentShape="rect" onLongPressGesture={fire}
      frame={{ maxWidth: "infinity" as any, maxHeight: "infinity" as any }} />
  )
  const menuActions = (readOnly && props.onMenuRequest) ? {
    source: () => {
      const request = props.onMenuRequest
      if (!request) return
      request({
        actions: [
          { label: "原文", run: () => copyText(sourceText) },
          { label: "重试", run: () => { void runTranslation() } },
        ],
      })
    },
    target: (text: string) => {
      const request = props.onMenuRequest
      if (!request) return
      request({
        actions: [
          { label: "译文", run: () => copyText(text) },
          { label: "重试", run: () => { void runTranslation() } },
          ...(props.allowsReplacement ? [{ label: "替换", run: () => finishTranslation(text) }] : []),
        ],
      })
    },
  } : null

  // 收起卡（主界面已完成）：与系统 UI / 展开卡同一套版式——title3 标题 + body 正文
  // + lineSpacing 4 + 块间 20pt，顺序同样跟 translationFirst（译文在上、原文在下）。
  if (compact) {
    const compactSourceBlock = (
      <VStack key="compact-source" alignment="leading" spacing={12} padding={{ top: props.translationFirst ? 20 : 0 }}>
        <HStack spacing={8} frame={{ maxWidth: "infinity", alignment: "leading" as any }}>
          <HStack spacing={2} frame={{ height: 28, alignment: "leading" as any }}>
            <Text font="title3" fontWeight="semibold">{languageShortLabel(shownSourceLanguage)}</Text>
          </HStack>
          {sourceText.trim() ? <SpeakButton ttsKey={`source-compact-${props.id}`} text={sourceText} languageCode={shownSourceLanguage} /> : null}
          <Spacer />
        </HStack>
        <VStack alignment="leading" contextMenu={{ menuItems: <CopyButton title="复制原文" text={sourceText} /> }}>
          <FontText role="source" flat={props.flat} darkBackground={props.darkBackground} foregroundStyle={props.foregroundStyle} gradientColors={props.gradientColors} lineSpacing={4} text={sourceText || "—"} />
        </VStack>
      </VStack>
    )
    const compactResultBlocks = results.map((item, index) => (
      <VStack key={item.languageCode} alignment="leading" spacing={12} padding={{ top: props.translationFirst && index === 0 ? 0 : 20 }}>
        <HStack spacing={8} frame={{ maxWidth: "infinity", alignment: "leading" as any }}>
          <HStack spacing={2} frame={{ height: 28, alignment: "leading" as any }}>
            <Text font="title3" fontWeight="semibold">{languageShortLabel(item.languageCode)}</Text>
          </HStack>
          {item.text ? <SpeakButton ttsKey={`target-compact-${props.id}-${item.languageCode}`} text={item.text} languageCode={item.languageCode} /> : null}
          <Spacer />
          {item.text ? (
            <Image systemName="checkmark.circle.fill" foregroundStyle="systemGreen" />
          ) : null}
        </HStack>
        <VStack alignment="leading" contextMenu={{ menuItems: <CopyButton title="复制" text={item.text} /> }}>
          <FontText role="target" flat={props.flat} darkBackground={props.darkBackground} foregroundStyle={props.foregroundStyle} gradientColors={props.gradientColors} lineSpacing={4} text={item.text || item.error || "—"} />
        </VStack>
      </VStack>
    ))
    return (
      <CardFrame compact targetCount={normalizedTargets.length} readOnly={false} flat={props.flat} onDelete={props.onDelete ? () => props.onDelete?.(props.id) : undefined}>
        {props.translationFirst ? (
          <>{compactResultBlocks}{compactSourceBlock}</>
        ) : (
          <>{compactSourceBlock}{compactResultBlocks}</>
        )}
        <HStack spacing={14} padding={{ top: 16 }}>
          <Spacer />
          <CircleActionButton systemName="doc.on.doc" action={copyTranslations} />
        </HStack>
      </CardFrame>
    )
  }

  const sourceSection = props.translationOnly ? null : (
        <>
          <HStack spacing={8} padding={{ top: props.translationFirst ? 20 : 0 }} frame={{ maxWidth: "infinity", alignment: "leading" as any }}>
            <HStack spacing={2} frame={{ height: 28, alignment: "leading" as any }}>
              <Text font="title3" fontWeight="semibold">{languageShortLabel(shownSourceLanguage)}</Text>
            </HStack>
            {sourceText.trim() ? <SpeakButton ttsKey={`source-${props.id}`} text={sourceText} languageCode={shownSourceLanguage} /> : null}
            <Spacer />
            {!readOnly && sourceText.trim() ? (
              <IconButton systemName="xmark.circle.fill" foregroundStyle="secondaryLabel" action={clear} />
            ) : null}
          </HStack>

          <ZStack alignment="leading" padding={{ top: 12, bottom: 4 }} frame={{ maxWidth: "infinity" as any, alignment: "leading" as any }}
            {...(readOnly && !props.onMenuRequest ? { contextMenu: { menuItems: <CopyButton title="复制原文" text={sourceText} /> } } : {})}>
            <FontText role="source" lineSpacing={4} text={readOnly ? sourceText || "—" : sourceText} selectable={!menuActions && sourceText.length <= 1200} 
              flat={props.flat} darkBackground={props.darkBackground} foregroundStyle={props.foregroundStyle} gradientColors={props.gradientColors} editable={!readOnly} onChanged={updateInputText} onTextSubmit={submitTranslation} />
            {menuActions ? menuOverlay(menuActions.source) : null}
          </ZStack>
        </>
  )

  const resultsSection = results.map((item, index) => {
    // 长译文（商店更新说明/应用说明可达 8000 字）逐片回吐进度时，若整篇重放
    // contentTransition 或开启文本选择，分享扩展的内存与排版开销会被放大到
    // 每次进度都重新布局整篇。长文本关闭这两项：其余样式与复制菜单不变。
    const longText = item.text.length > 1200
    return (
        <VStack key={item.languageCode} alignment="leading" spacing={12} padding={{ top: translationOnly ? 0 : (index === 0 ? (props.translationFirst ? 0 : 16) : 20), bottom: props.translationFirst ? (index === results.length - 1 ? 0 : 8) : 8 }}>
          <HStack spacing={8} frame={{ maxWidth: "infinity", alignment: "leading" as any }}>
            <HStack spacing={2} frame={{ height: 28, alignment: "leading" as any }}>
              <AnimText font="title3" fontWeight="semibold" anim="interpolate" dur={0.35}>
                {languageShortLabel(item.languageCode)}
              </AnimText>
            </HStack>
            {item.text ? <SpeakButton ttsKey={`target-${props.id}-${item.languageCode}`} text={item.text} languageCode={item.languageCode} /> : null}
            <Spacer />
            {item.loading ? <ProgressView /> : item.text ? (
              <Image
                systemName="checkmark.circle.fill"
                foregroundStyle="systemGreen"
                contentTransition="symbolEffect"
                symbolEffect={{ effect: "bounce", value: true }}
              />
            ) : null}
          </HStack>
          {/* 系统 Translation UI：长按唤起面板自绘小菜单——手势由文本上方的透明覆盖层接管。
              非面板（搜索/分享页）仍用系统 contextMenu。 */}
          {item.text ? (
            menuActions ? (
              <ZStack alignment="leading" frame={{ maxWidth: "infinity" as any, alignment: "leading" as any }}>
                <FontText role="target" reveal={props.revealTranslation} animated={!translationOnly && !longText} selectable={false} flat={props.flat} darkBackground={props.darkBackground} foregroundStyle={props.foregroundStyle} gradientColors={props.gradientColors} lineSpacing={4} text={item.text} />
                {menuOverlay(() => menuActions.target(item.text))}
              </ZStack>
            ) : (
              <VStack alignment="leading" contextMenu={{ menuItems: <CopyButton title="复制" text={item.text} /> }}>
                <FontText role="target" reveal={props.revealTranslation} animated={!translationOnly && !longText} selectable={!longText} flat={props.flat} darkBackground={props.darkBackground} foregroundStyle={props.foregroundStyle} gradientColors={props.gradientColors} lineSpacing={4} text={item.text} />
              </VStack>
            )
          ) : null}
          {item.error ? (
            <HStack spacing={8} padding={{ top: item.text ? 6 : 0 }}>
              <Text font="subheadline" foregroundStyle="systemRed">{item.error}</Text>
              <Spacer />
              <IconButton systemName="arrow.clockwise" action={() => { void runTranslation() }} />
            </HStack>
          ) : !item.text ? (
            // readOnly 卡（搜索/分享页更新·说明）：底部已有全局 LoadingCaption，
            // 此处只占位不重复显示，避免“正在连接翻译引擎…”出现两行；可编辑卡不动。
            readOnly ? <Text font="caption" foregroundStyle="tertiaryLabel"> </Text>
              : <LoadingCaption active={item.loading} />
          ) : null}
        </VStack>
  )})

  return (
    <CardFrame compact={false} targetCount={normalizedTargets.length} readOnly={readOnly} flat={props.flat} onDelete={props.onDelete ? () => props.onDelete?.(props.id) : undefined}>
      {/* 译文在上 / 原文在下：仅调换渲染顺序，各块内部样式与功能不动。 */}
      {props.translationFirst ? (
        <>
          {resultsSection}
          {sourceSection}
        </>
      ) : (
        <>
          {sourceSection}
          {resultsSection}
        </>
      )}

      {!readOnly ? (
        <HStack spacing={14} padding={{ top: 12 }} frame={{ maxWidth: "infinity", alignment: "leading" as any }}>
          <Spacer />
          {isTranslating ? <ProgressView /> : null}
        </HStack>
      ) : (
        <LoadingCaption active={isTranslating} />
      )}
    </CardFrame>
  )
}
