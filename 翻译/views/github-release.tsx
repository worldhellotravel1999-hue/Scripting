import {
  Button,
  Circle,
  Ellipse,
  HStack,
  Image,
  Navigation,
  NavigationStack,
  ProgressView,
  Rectangle,
  RoundedRectangle,
  Text,
  VStack,
  WebView,
  ZStack,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "scripting"
import {
  getGitHubRelease,
  parseGitHubReleaseURL,
  type GitHubReleaseInfo,
} from "../core/github"
import { githubAssetsHTML, prepareGitHubReleasePage, type PreparedGitHubPage } from "../core/github-page"
import { githubPageDirectory, githubPageFile } from "../core/github-page-file"
import {
  githubTranslationCacheKey,
  readGitHubTranslationCache,
  translateGitHubPage,
  writeGitHubTranslationCache,
} from "../core/github-translation"
import { safeAnimate, safeTimeout } from "../core/guarded"
import { loadPreferences } from "../core/preferences"

type TranslationState = "idle" | "loading" | "done" | "error"
type ViewMode = "translated" | "original"

/*
  右下角状态胶囊：进入页面的自动翻译不显示（全屏 LoadingView 已有提示，
  见 GitHubReleaseContent 里 manualRunRef 的门控）；只有用户点右下角
  菜单里的「重新翻译」手动触发时才出现，红色错误胶囊可点按重试。
*/
function TranslationStatus(props: {
  state: TranslationState
  progress: string
  error: string
  onRetryTranslation: () => void
}) {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const show = props.state === "loading" || props.state === "error"
    setVisible(show)
    if (!show) return
    // 进度文字变化不重启计时；普通提示、红色错误都自动消失。
    const timer = safeTimeout(() => setVisible(false), props.state === "error" ? 4500 : 2400)
    return () => { clearTimeout(timer) }
  }, [props.state])
  if (!visible) return null
  if (props.state === "loading") {
    return (
      <HStack
        spacing={8}
        padding={{ horizontal: 14, vertical: 8 }}
        background={{ style: { light: "rgba(255,255,255,0.94)", dark: "rgba(28,28,30,0.94)" }, shape: "capsule" }}
        clipShape="capsule"
        shadow={{ color: "rgba(0,0,0,0.14)", radius: 10, y: 3 }}
      >
        <ProgressView frame={{ width: 16, height: 16 }} />
        <Text font="caption" foregroundStyle="secondaryLabel">{props.progress || "Translating GitHub Release..."}</Text>
      </HStack>
    )
  }
  if (props.state === "error") {
    return (
      <Button buttonStyle="plain" action={props.onRetryTranslation}>
        <HStack
          spacing={7}
          padding={{ horizontal: 14, vertical: 8 }}
          background={{ style: { light: "rgba(255, 235, 235, 0.96)", dark: "rgba(70, 20, 20, 0.96)" }, shape: "capsule" }}
          clipShape="capsule"
          shadow={{ color: "rgba(0,0,0,0.14)", radius: 10, y: 3 }}
        >
          <Image systemName="exclamationmark.circle.fill" font="caption" foregroundStyle="systemRed" />
          <Text font="caption" fontWeight="medium" foregroundStyle="systemRed" lineLimit={1} truncationMode="tail">
            {props.error || "Translation failed. Tap to retry."}
          </Text>
        </HStack>
      </Button>
    )
  }
  return null
}

/** 长按分享钮复制链接后的轻提示；只做反馈，不拦截触摸。 */
function CopiedToast() {
  return (
    <HStack
      spacing={7}
      padding={{ horizontal: 14, vertical: 8 }}
      background={{ style: { light: "rgba(255,255,255,0.94)", dark: "rgba(28,28,30,0.94)" }, shape: "capsule" }}
      clipShape="capsule"
      shadow={{ color: "rgba(0,0,0,0.14)", radius: 10, y: 3 }}
    >
      <Image systemName="checkmark.circle.fill" font="caption" foregroundStyle="systemGreen" />
      <Text font="caption" fontWeight="medium" foregroundStyle="secondaryLabel">Link copied</Text>
    </HStack>
  )
}

function LoadingView(props: { identityLabel: string; message: string }) {
  return (
    <VStack alignment="center" spacing={14} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <ProgressView />
      <Text font="body" fontWeight="medium">{props.message}</Text>
      <Text font="caption" foregroundStyle="secondaryLabel">{props.identityLabel}</Text>
    </VStack>
  )
}

function ErrorView(props: { onRetry: () => void }) {
  return (
    <VStack alignment="center" spacing={14} padding={{ horizontal: 28 }} frame={{ maxWidth: "infinity", maxHeight: "infinity" }}>
      <Image systemName="exclamationmark.triangle.fill" font={34} foregroundStyle="systemOrange" />
      <Text font="headline">Unable to open GitHub Release</Text>
      <Text font="subheadline" foregroundStyle="secondaryLabel" multilineTextAlignment="center">
        Check the URL or your network connection, then try again.
      </Text>
      <Button title="Reload" systemImage="arrow.clockwise" buttonStyle="borderedProminent" action={props.onRetry} />
    </VStack>
  )
}

/*
  GitHub Release 底部操作。

  参考 WLOC 虚拟定位的设置钮：42pt 圆钮（24pt 图标 + 9pt 内边距）、8pt 间距，
  从右下角那颗入口向上逐个弹出；动画用 transition 而不是 scaleEffect——
  按钮是条件渲染，插入/移除本身才可动画，延迟挂在 transition 上才有波浪。

  底色沿用截图翻译页浮动钮的半透黑配方（rgba(30,30,32,0.55) + 细描边），
  压在 GitHub 的浅色页面上也清楚；入口图标是「四个圆点 + 一个圆角框」。
*/
const ACTION_BUTTON_SIZE = 42
const ACTION_BUTTON_ICON_SIZE = 24
const ACTION_BUTTON_FILL: any = { light: "rgba(30,30,32,0.55)", dark: "rgba(30,30,32,0.55)" }
const ACTION_BUTTON_STROKE: any = { light: "rgba(255,255,255,0.22)", dark: "rgba(255,255,255,0.16)" }

function actionCircleShell(icon: any, label: string): any {
  return (
    <ZStack
      frame={{ width: ACTION_BUTTON_SIZE, height: ACTION_BUTTON_SIZE }}
      contentShape="circle"
      accessibilityLabel={label}
    >
      <Circle fill={ACTION_BUTTON_FILL} frame={{ width: ACTION_BUTTON_SIZE, height: ACTION_BUTTON_SIZE }} />
      <Circle
        stroke={{ shapeStyle: ACTION_BUTTON_STROKE, strokeStyle: { lineWidth: 0.5 } }}
        frame={{ width: ACTION_BUTTON_SIZE, height: ACTION_BUTTON_SIZE }}
      />
      {icon}
    </ZStack>
  )
}

function actionCircle(systemName: string, label: string, enabled = true): any {
  return actionCircleShell(
    <Image
      systemName={systemName}
      font={ACTION_BUTTON_ICON_SIZE}
      foregroundStyle={enabled ? "white" : "rgba(255,255,255,0.35)"}
    />,
    label,
  )
}

/*
  自绘「原文 / 译文」图标。

  不再用系统书页符号：一个地球仪（外圈 + 经线 + 赤道）压一枚右下角的语言徽章，
  A = 原文、文 = 译文——比齿轮/书页更贴合翻译语境，也和「更多」的四圈一框成一套。
  徽章先垫一层近不透明深色再做白底，免得地球仪的线条从字缝里穿过去。
*/
function TranslationGlobe(props: { char: "A" | "文" }): any {
  const box = ACTION_BUTTON_ICON_SIZE
  const globe = box * 5 / 6
  const badge = box / 2
  return (
    <ZStack frame={{ width: box, height: box }}>
      <ZStack frame={{ width: globe, height: globe }}>
        <Circle
          stroke={{ shapeStyle: "white", strokeStyle: { lineWidth: 1.3 } }}
          frame={{ width: globe, height: globe }}
        />
        <Ellipse
          stroke={{ shapeStyle: "white", strokeStyle: { lineWidth: 0.9 } }}
          frame={{ width: globe * 0.44, height: globe }}
        />
        <Rectangle fill="white" frame={{ width: globe * 0.88, height: 1 }} />
      </ZStack>
      <ZStack
        frame={{ width: badge, height: badge }}
        offset={{ x: box / 4, y: box / 4 }}
      >
        <Circle fill="rgba(30,30,32,0.96)" frame={{ width: badge, height: badge }} />
        <Circle fill="white" frame={{ width: badge * 5 / 6, height: badge * 5 / 6 }} />
        <Text font={7.5} fontWeight="bold" foregroundStyle="#1E1E20">{props.char}</Text>
      </ZStack>
    </ZStack>
  )
}

/** 「更多」图标：四个圆点套一个圆角方框（四圈一框）。 */
function MoreGlyph(): any {
  const box = ACTION_BUTTON_ICON_SIZE
  const dot = box * 0.26
  const gap = box * 0.1
  return (
    <ZStack frame={{ width: box, height: box }}>
      <RoundedRectangle
        stroke={{ shapeStyle: "white", strokeStyle: { lineWidth: box * 0.07 } }}
        cornerRadius={box * 0.24}
        frame={{ width: box, height: box }}
      />
      <VStack spacing={gap}>
        <HStack spacing={gap}>
          <Circle fill="white" frame={{ width: dot, height: dot }} />
          <Circle fill="white" frame={{ width: dot, height: dot }} />
        </HStack>
        <HStack spacing={gap}>
          <Circle fill="white" frame={{ width: dot, height: dot }} />
          <Circle fill="white" frame={{ width: dot, height: dot }} />
        </HStack>
      </VStack>
    </ZStack>
  )
}

function BottomActions(props: {
  mode: ViewMode
  canToggle: boolean
  onToggleMode: () => void
  onRetryTranslation: () => void
  onOpenInGitHubApp: () => void
  onCopyLink: () => void
  onClose: () => void
  shareTapGuardRef: { current: boolean }
}) {
  const [open, setOpen] = useState(false)

  /** 点完入口就收起扇形，别让圆钮一直挡着页面。 */
  function closeThen(action: () => void) {
    safeAnimate(() => setOpen(false))
    action()
  }

  function toggle() {
    // 长按后菜单会先收起、按钮尚未来得及收到抬手回调；下次展开时先清拦截。
    if (!open) props.shareTapGuardRef.current = false
    safeAnimate(() => setOpen((value) => !value))
  }

  /** index 是离入口多远；anchor 朝入口一侧缩放，看起来像从入口里长出来。 */
  function popTransition(index: number, count: number): Transition {
    const pop = () => Transition.scale(0.1, "bottom").combined(Transition.opacity())
    return Transition.asymmetric(
      pop().animation(Animation.bouncy({ duration: 0.42, extraBounce: 0.32 }).delay(index * 0.055)),
      pop().animation(Animation.easeIn(0.16).delay((count - 1 - index) * 0.035)),
    )
  }

  const items: { render: (transition: Transition) => any }[] = [
    {
      render: (transition) => (
        <Button
          key="mode"
          buttonStyle="plain"
          disabled={!props.canToggle}
          transition={transition}
          action={() => closeThen(props.onToggleMode)}
        >
          {actionCircleShell(
            <ZStack opacity={props.canToggle ? 1 : 0.35}>
              <TranslationGlobe char={props.mode === "translated" ? "A" : "文"} />
            </ZStack>,
            props.mode === "translated" ? "显示原文" : "显示译文",
          )}
        </Button>
      ),
    },
    {
      render: (transition) => (
        <Button key="retry" buttonStyle="plain" transition={transition} action={() => closeThen(props.onRetryTranslation)}>
          {actionCircle("arrow.clockwise", "重新翻译")}
        </Button>
      ),
    },
    {
      render: (transition) => (
        <ZStack
          key="share"
          contentShape="circle"
          transition={transition}
          onTapGesture={() => {
            if (props.shareTapGuardRef.current) return
            closeThen(props.onOpenInGitHubApp)
          }}
          onLongPressGesture={{
            minDuration: 450,
            // 按下时先解除上一次长按留下的拦截；长按成立后 perform 再置位。
            // 之前从「长按成立」固定 700ms 后就解锁，按住稍久再松手时
            // 补发的 tap 会落进空档，于是复制链接的同时又跳去了网页。
            onPressingChanged: (pressing) => {
              if (pressing) {
                props.shareTapGuardRef.current = false
                return
              }
              safeTimeout(() => { props.shareTapGuardRef.current = false }, 250)
            },
            perform: () => {
              props.shareTapGuardRef.current = true
              closeThen(props.onCopyLink)
            },
          }}
        >
          {actionCircle("square.and.arrow.up", "Open in GitHub app, long press to copy link")}
        </ZStack>
      ),
    },
    // 关闭排在扇形最顶端（分享的上面）：右上角的浮动关闭已移除，
    // 退页入口一律收进这颗「更多」钮里，尺寸与其余入口完全一致。
    {
      render: (transition) => (
        <Button key="close" buttonStyle="plain" transition={transition} action={() => closeThen(props.onClose)}>
          {actionCircle("xmark", "Close")}
        </Button>
      ),
    },
  ]

  const count = items.length
  // VStack 从上到下排；反序后第一个入口挨着底部那颗更多钮，波浪也从它开始。
  const ordered = [...items].reverse()

  return (
    <VStack spacing={8} alignment="center">
      {open
        ? ordered.map((item, index) => item.render(popTransition(count - 1 - index, count)))
        : null}
      <Button
        buttonStyle="plain"
        action={toggle}
        accessibilityLabel={open ? "收起操作" : "更多操作"}
      >
        {/* xmark 现在是扇形顶端的关闭入口，入口展开后保持四圈一框，只切无障碍标签。 */}
        {actionCircleShell(<MoreGlyph />, open ? "收起操作" : "更多操作")}
      </Button>
    </VStack>
  )
}

export function GitHubReleaseContent(props: { url: string; onClose: () => void }) {
  const identity = useMemo(() => parseGitHubReleaseURL(props.url), [props.url])
  const identityLabel = identity
    ? identity.mode === "profile" ? `github.com/${identity.owner}` : `${identity.owner}/${identity.repo}`
    : "GitHub"

  const [reloadToken, setReloadToken] = useState(0)
  const [release, setRelease] = useState<GitHubReleaseInfo | null>(null)
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">("loading")
  const [loadError, setLoadError] = useState("")
  const [prepared, setPrepared] = useState<PreparedGitHubPage | null>(null)
  const [prepareError, setPrepareError] = useState("")

  const [controller] = useState(() => new WebViewController({ ephemeral: true }))
  const [pageReady, setPageReady] = useState(false)
  const [pageContentReady, setPageContentReady] = useState(false)
  const [pageError, setPageError] = useState("")
  /** 最后一次成功注入到当前文档的全量译文快照；null 表示新文档或尚未成功注入。 */
  const injectedSnapshotRef = useRef<Record<string, string> | null>(null)
  const injectedModeRef = useRef<ViewMode>("translated")

  const [preferences] = useState(() => loadPreferences())
  const targetLanguages = preferences.defaultTargetLanguageCodes.length
    ? preferences.defaultTargetLanguageCodes
    : [preferences.defaultTargetLanguageCode]
  const [targetLanguage] = useState(preferences.defaultTargetLanguageCode || targetLanguages[0])
  const [translationHost] = useState<Translation>(() => {
    try { return new Translation() } catch { return Translation.shared }
  })

  const [translations, setTranslations] = useState<(string | null)[] | null>(null)
  const [translationState, setTranslationState] = useState<TranslationState>("idle")
  const [translationError, setTranslationError] = useState("")
  const [translationProgress, setTranslationProgress] = useState("")
  const [translationToken, setTranslationToken] = useState(0)
  const [mode, setMode] = useState<ViewMode>("translated")
  const translationRequestRef = useRef(0)
  const [translationPass, setTranslationPass] = useState(0)
  const forceTranslationRef = useRef(false)
  /** 点了「重新翻译」手动触发后为 true；进入页面的自动翻译不弹右下角胶囊。 */
  const manualRunRef = useRef(false)
  const mountedRef = useRef(true)
  const shareTapGuardRef = useRef(false)
  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      translationRequestRef.current += 1
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    }
  }, [])

  useEffect(() => {
    let active = true
    setLoadState("loading")
    setLoadError("")
    setPrepareError("")
    setRelease(null)
    setPrepared(null)
    setPageReady(false)
    setPageError("")
    setTranslationState("idle")
    setTranslations(null)
    setTranslationError("")
    if (!identity) {
      setLoadState("error")
      setLoadError("Provide a GitHub repository, README, or Release URL.")
      return () => { active = false }
    }
    // 正文先到先上屏（onContent）；之后 release 引用保持不变，避免重建页面和重翻正文。
    // 资产晚到由下方 assetsPromise effect 通过 window.__lingoAssets 补齐。
    let contentShown = false
    getGitHubRelease(identity, (content) => {
      if (!active || contentShown) return
      contentShown = true
      setRelease(content)
    })
      .then((info) => {
        if (!active || contentShown) return
        contentShown = true
        setRelease(info)
      })
      .catch((reason) => {
        if (!active || contentShown) return
        // 正文已显示后任何迟到失败都不再切到整页 ErrorView。
        setLoadState("error")
        setLoadError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => { active = false }
  }, [identity?.url, reloadToken])

  useEffect(() => {
    if (!release) return
    try {
      const page = prepareGitHubReleasePage(release)
      setPrepared(page)
      setPrepareError("")
      setLoadState("ready")
    } catch (reason) {
      setPrepared(null)
      setPrepareError(reason instanceof Error ? reason.message : String(reason))
      setLoadState("error")
    }
  }, [release])

  useEffect(() => {
    controller.onNavigationAction = (action) => {
      const target = action.url || ""
      if (action.navigationType === "linkActivated" && /^(?:https?:|mailto:)/i.test(target)) {
        void Safari.openURL(target).catch(() => {})
        return "cancel"
      }
      return "allow"
    }
  }, [controller])

  useEffect(() => {
    return () => {
      controller.dispose()
    }
  }, [controller])

  useEffect(() => {
    if (!prepared) return
    let active = true
    setPageReady(false)
    setPageContentReady(false)
    setPageError("")
    // 新文档加载前清空已注入快照：旧文档的 key 不能作为新 WebView 的增量基准。
    injectedSnapshotRef.current = null
    // 在同一个 effect 中写入并加载，不能把尚未提交的 pagePath 当写入失败。
    const pagePath = githubPageFile(prepared.html, prepared.sourceHash)
    if (!pagePath) {
      setPageError("Unable to write the page.")
      return
    }
    controller.loadFile(pagePath, githubPageDirectory())
      .then((ok) => {
        if (!active) return
        if (ok) {
          setPageReady(true)
        } else setPageError("Unable to render the page.")
      })
      .catch((reason) => {
        if (!active) return
        setPageError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => { active = false }
  }, [prepared, controller])

  useEffect(() => {
    const page = prepared
    if (!page || !release) return
    let active = true
    const requestId = ++translationRequestRef.current
    const isCancelled = () => !active || !mountedRef.current || translationRequestRef.current !== requestId
    const sourceLanguage = preferences.defaultSourceLanguageCode
    const cacheKey = githubTranslationCacheKey(release, page.sourceHash, sourceLanguage, targetLanguage)
    const bypassCache = forceTranslationRef.current
    forceTranslationRef.current = false
    const cached = bypassCache ? null : readGitHubTranslationCache(cacheKey, page.segments.length)

    if (cached) {
      setTranslations(cached)
      setTranslationState("done")
      setTranslationError("")
      setMode("translated")
      return () => { active = false }
    }
    if (sourceLanguage !== "auto" && sourceLanguage === targetLanguage) {
      setTranslations(null)
      setTranslationState("done")
      setTranslationError("")
      return () => { active = false }
    }

    setTranslationPass((value) => value + 1)
    setTranslations(null)
    setTranslationState("loading")
    setTranslationProgress(`Translating 0/${page.segments.length} sections...`)
    setTranslationError("")
    setMode("translated")
    translateGitHubPage(page, {
      targetLanguageCode: targetLanguage,
      translationHost,
      isCancelled,
      onProgress: (result) => {
        if (isCancelled()) return
        setTranslationProgress(`Translating ${result.covered}/${result.total} sections...`)
        setTranslations([...result.segments])
      },
    })
      .then((result) => {
        if (isCancelled()) return
        setTranslations(result.segments)
        if (result.covered === result.total) {
          setTranslationState("done")
          setTranslationError("")
          writeGitHubTranslationCache(cacheKey, result.segments)
        } else {
          const message = `Translated ${result.covered}/${result.total} sections. Tap to retry.`
          setTranslationState("error")
          setTranslationError(message)
        }
      })
      .catch(() => {
        if (isCancelled()) return
        setTranslationState("error")
        setTranslationError("Translation failed. Tap to retry.")
      })
    return () => { active = false }
  }, [prepared, release, targetLanguage, translationToken, preferences.defaultSourceLanguageCode, translationHost])

  // 资产区可能比正文晚到：页面已经显示后，把慢请求的结果补进占位区，
  // 不让下载列表把正文/翻译的首帧拖到超时。
  // assetsPromise 只订阅一次；重试只重试 evaluateJavaScript 注入本身。
  useEffect(() => {
    const assetsPromise = release?.assetsPromise
    if (!assetsPromise || !pageReady) return
    let active = true
    let subscribed = false
    let assetsHtml = ""
    let attempts = 0
    let injecting = false
    let injected = false

    const inject = async () => {
      if (!active || injected || injecting || !assetsHtml) return
      if (!controller.isAttached) {
        if (attempts < 12) {
          attempts += 1
          safeTimeout(() => { void inject() }, 150)
        }
        return
      }
      injecting = true
      try {
        const script = `if (typeof window.__lingoAssets !== "function") return false; window.__lingoAssets(${JSON.stringify(assetsHtml)}); return true`
        const applied = await controller.evaluateJavaScript(script)
        if (!active) return
        if (applied !== false) {
          injected = true
          return
        }
      } catch {}
      injecting = false
      if (!active) return
      if (attempts < 16) {
        attempts += 1
        safeTimeout(() => { void inject() }, 150)
      }
    }

    if (!subscribed) {
      subscribed = true
      assetsPromise.then((assets) => {
        if (!active || !assets.length) return
        const html = githubAssetsHTML(assets)
        if (!html || injected) return
        assetsHtml = html
        void inject()
      }, () => {})
    }
    return () => { active = false }
  }, [release?.assetsPromise, pageReady, controller])

  useEffect(() => {
    if (!pageReady || !prepared) {
      injectedSnapshotRef.current = null
      return
    }
    const fullMap: Record<string, string> = {}
    if (translations) {
      for (const segment of prepared.segments) {
        const value = translations[segment.index]
        if (typeof value !== "string" || !value.trim()) continue
        fullMap[segment.index] = `${segment.leading}${value}${segment.trailing}`
      }
    }
    // 页面脚本在 </body> 前才定义 __lingoSet。loadFile 返回与脚本执行之间
    // 偶尔有极短的空窗；只注入一次会在空窗里抛异常，译文就再也进不去。
    // 未 attach / 未 ready 都做有限重试，成功后才把页面显示出来。
    // 增量注入：只发送「相比最后一次成功注入」新增或变化的 key；
    // 快照只在 evaluateJavaScript 成功后更新，失败重试仍基于上一份已确认快照计算。
    const reset = translationState === "loading" && translations === null && translationPass > 0
    let active = true
    let attempts = 0

    const buildScript = (): string | null => {
      const lastMap = injectedSnapshotRef.current
      if (lastMap === null) {
        const script = `if (typeof window.__lingoSet !== "function") return false; return window.__lingoSet(${JSON.stringify(fullMap)}, ${JSON.stringify(mode)}, ${reset})`
        return script
      }
      let removed = false
      for (const key in lastMap) {
        if (Object.prototype.hasOwnProperty.call(lastMap, key) && !Object.prototype.hasOwnProperty.call(fullMap, key)) {
          removed = true
          break
        }
      }
      if (removed) {
        // 译文集合缩小（如手动重翻清空）：必须 replace=true 全量替换，避免残留旧 key。
        const script = `if (typeof window.__lingoSet !== "function") return false; return window.__lingoSet(${JSON.stringify(fullMap)}, ${JSON.stringify(mode)}, true)`
        return script
      }
      const delta: Record<string, string> = {}
      let deltaCount = 0
      for (const key in fullMap) {
        if (!Object.prototype.hasOwnProperty.call(fullMap, key)) continue
        if (lastMap[key] !== fullMap[key]) {
          delta[key] = fullMap[key]
          deltaCount += 1
        }
      }
      if (deltaCount === 0 && mode === injectedModeRef.current) {
        return null // 页面状态已与目标一致，无需过桥
      }
      return `if (typeof window.__lingoSet !== "function") return false; return window.__lingoSet(${JSON.stringify(delta)}, ${JSON.stringify(mode)}, false)`
    }

    const apply = async () => {
      if (!active) return
      if (!controller.isAttached && attempts < 12) {
        attempts += 1
        safeTimeout(() => { void apply() }, 150)
        return
      }
      try {
        const script = buildScript()
        if (script === null) {
          if (injectedSnapshotRef.current !== null) setPageContentReady(true)
          return
        }
        const applied = await controller.evaluateJavaScript(script)
        if (!active) return
        if (applied !== false) {
          // 只有确认页面已执行成功，才把这批 fullMap 记为已注入基准。
          injectedSnapshotRef.current = { ...fullMap }
          injectedModeRef.current = mode
          setPageContentReady(true)
          return
        }
      } catch {}
      if (!active) return
      if (attempts < 16) {
        attempts += 1
        safeTimeout(() => { void apply() }, 150)
        return
      }
      setPageError(controller.isAttached ? "Unable to render the release page." : "Unable to attach the release page.")
    }
    void apply()
    return () => { active = false }
  }, [pageReady, prepared, translations, mode, translationState, translationPass, controller])

  function retryPage() {
    setLoadState("loading")
    setLoadError("")
    setPrepareError("")
    setPageError("")
    setTranslationState("idle")
    setTranslations(null)
    setTranslationError("")
    setTranslationProgress("")
    setPageContentReady(false)
    injectedSnapshotRef.current = null
    manualRunRef.current = false
    setReloadToken((value) => value + 1)
  }

  function retryTranslation() {
    forceTranslationRef.current = true
    manualRunRef.current = true
    setTranslationError("")
    setTranslationProgress(`Translating 0/${prepared?.segments.length || 0} sections...`)
    setTranslationState("loading")
    setTranslationToken((value) => value + 1)
  }

  function currentPageLink() {
    return release?.htmlUrl || props.url
  }

  /** 与 App Store 分享钮一致：轻点交给系统打开 GitHub App（Universal Link），长按才复制。 */
  function openInGitHubApp() {
    const link = currentPageLink()
    if (!link) return
    void Safari.openURL(link).catch(() => {})
  }

  function copyLink() {
    const link = currentPageLink()
    if (!link) return
    void Pasteboard.setString(link)
      .then(() => {
        if (!mountedRef.current) return
        setCopied(true)
        try { HapticFeedback.lightImpact() } catch {}
        if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = safeTimeout(() => setCopied(false), 1500)
      })
      .catch(() => {})
  }

  function toggleMode() {
    setMode((value) => value === "translated" ? "original" : "translated")
  }

  const canToggle = !!translations?.some((value) => typeof value === "string" && !!value.trim())
  const hasPreparedPage = loadState === "ready" && !!prepared && !prepareError && !pageError
  // 首次注入完成即显示；后续翻译分批回填时页面保持可见。
  const showPage = hasPreparedPage && pageReady && pageContentReady
  const fatalError = loadState === "error" ? (prepareError || loadError) : pageError
  const hasFatalError = loadState === "error" || !!fatalError
  const loadingMessage = loadState !== "ready"
    ? identity?.mode === "profile" ? "Loading GitHub Profile..." : "Loading GitHub Release..."
    : !pageReady
      ? "Preparing release page..."
      : translationState === "loading"
        ? translationProgress || "Translating GitHub Release..."
        : "Preparing translated content..."

  return (
    <ZStack
      navigationBarVisibility="hidden"
      background={{ light: "#FFFFFF", dark: "#0D1117" }}
      frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
    >
      {hasPreparedPage ? (
        <WebView
          controller={controller}
          opacity={showPage ? 1 : 0}
          frame={{ maxWidth: "infinity", maxHeight: "infinity" }}
        />
      ) : hasFatalError ? (
        <ErrorView onRetry={retryPage} />
      ) : null}

      {!hasFatalError && !showPage ? (
        <LoadingView identityLabel={identityLabel} message={loadingMessage} />
      ) : null}

      <VStack
        alignment="trailing"
        spacing={10}
        frame={{ maxWidth: "infinity", maxHeight: "infinity", alignment: "bottomTrailing" as any }}
        padding={{ trailing: 14, bottom: 14 }}
      >
        {copied ? <CopiedToast /> : null}
        <TranslationStatus
          state={manualRunRef.current ? translationState : "idle"}
          progress={translationProgress}
          error={translationError}
          onRetryTranslation={retryTranslation}
        />
        {showPage ? (
          <BottomActions
            mode={mode}
            canToggle={canToggle}
            onToggleMode={toggleMode}
            onRetryTranslation={retryTranslation}
            onOpenInGitHubApp={openInGitHubApp}
            onCopyLink={copyLink}
            onClose={props.onClose}
            shareTapGuardRef={shareTapGuardRef}
          />
        ) : (
          // 加载/错误态还没有扇形菜单，用一颗同规格叉号兜底，避免卡在加载页出不去。
          <Button buttonStyle="plain" action={props.onClose}>
            {actionCircle("xmark", "Close")}
          </Button>
        )}
      </VStack>
    </ZStack>
  )
}

export function GitHubReleaseView(props: { url: string }) {
  const dismiss = Navigation.useDismiss()
  return (
    <NavigationStack>
      <GitHubReleaseContent url={props.url} onClose={dismiss} />
    </NavigationStack>
  )
}
