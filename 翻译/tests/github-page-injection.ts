import { Script } from "scripting"
import { type GitHubReleaseInfo } from "../core/github"
import { githubAssetsHTML, prepareGitHubReleasePage } from "../core/github-page"
import { githubPageDirectory, githubPageFile } from "../core/github-page-file"

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

async function run() {
  const source = "GITHUB_INJECTION_SENTINEL The page must accept translations after loadFile."
  const secondSource = "SECOND_BATCH_SENTINEL A later translation must not replay earlier text."
  const release: GitHubReleaseInfo = {
    owner: "injection-test",
    repo: "repo",
    tag: "v1",
    title: "Injection Test",
    bodyHtml: `<p>${source}</p><p>${secondSource}</p>`,
    ownerAvatarUrl: "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=",
    htmlUrl: "https://github.com/injection-test/repo/releases/tag/v1",
    isLatest: true,
    assets: [],
    assetsPromise: Promise.resolve([{
      name: "asset.zip",
      url: "https://example.com/asset.zip",
      size: "1 MB",
    }]),
  }
  const prepared = prepareGitHubReleasePage(release)
  const segment = prepared.segments.find((item) => item.text === source)
  assert(segment, "fixture text was not prepared as a translation segment")
  const secondSegment = prepared.segments.find((item) => item.text === secondSource)
  assert(secondSegment, "second fixture text was not prepared as a translation segment")
  assert(prepared.html.includes('id="lingo-assets"'), "资产区没有为异步补入保留占位")
  assert(prepared.html.includes('id="lingo-assets" hidden'), "资产未到达前占位应保持隐藏")

  // 离屏 WebView 可能没有窗口大小或动画时钟。只替换测试页的几何和
  // 动画播放状态；页面 CSS、桥接和渐显实现仍来自生产 HTML。
  const harness = `<style>.lingo-text-reveal { animation-play-state: paused !important; }</style><script>
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    Element.prototype.getBoundingClientRect = function () {
      return { top: 10, bottom: 30, left: 0, right: 200, width: 200, height: 20 };
    };
    var originalMatchMedia = window.matchMedia.bind(window);
    window.matchMedia = function (query) {
      if (query === '(prefers-reduced-motion: reduce)') return { matches: false };
      return originalMatchMedia(query);
    };
  </script>`
  const html = prepared.html.replace('<script>', `${harness}<script>`)
  assert(html !== prepared.html, "production script insertion point was not found")
  const path = githubPageFile(html, `injection-${Date.now()}`)
  assert(path, "could not write the production GitHub page file")
  const controller = new WebViewController({ ephemeral: true })
  try {
    assert(await controller.loadFile(path, githubPageDirectory()), "production GitHub HTML failed to load")
    await controller.waitForLoad({ timeout: 15 })
    const ready = await controller.evaluateJavaScript<boolean>(
      "return window.__lingoReady === true && typeof window.__lingoSet === 'function' && typeof window.__lingoAssets === 'function' && window.__lingoCount > 0",
    )
    assert(ready, "page injection bridge was not ready after loadFile")

    // 在一次 JS 调用内检查 DOM，避免动画结束或离屏调度影响节点身份。
    const reveal = await controller.evaluateJavaScript<any>(`
      var first = document.querySelector('[data-lingo-i="${segment.index}"]');
      var second = document.querySelector('[data-lingo-i="${secondSegment.index}"]');
      var firstText = '译文👨‍👩‍👧‍👦A\\u0301渐显';
      var laterText = '第二批新译文';
      var initial = {}; initial[${segment.index}] = firstText;
      window.__lingoSet(initial, 'translated');
      var oldBatch = first.firstChild;
      var oldRuns = Array.from(first.querySelectorAll('.lingo-text-reveal'));
      var delays = oldRuns.map(function (run) { return parseFloat(run.style.getPropertyValue('--lingo-delay')); });
      var cssRules = Array.from(document.styleSheets).flatMap(function (sheet) {
        return Array.from(sheet.cssRules || []).map(function (rule) { return rule.cssText; });
      });
      var firstComputed = oldRuns.length ? getComputedStyle(oldRuns[0]) : null;
      var computedName = firstComputed && firstComputed.animationName;
      var computedDuration = firstComputed && firstComputed.animationDuration;
      var secondMap = {}; secondMap[${segment.index}] = firstText; secondMap[${secondSegment.index}] = laterText;
      window.__lingoSet(secondMap, 'translated');
      var unchangedAfterBatch = first.firstChild === oldBatch && oldRuns.every(function (run, i) {
        return first.querySelectorAll('.lingo-text-reveal')[i] === run;
      });
      var secondRuns = Array.from(second.querySelectorAll('.lingo-text-reveal'));
      var secondText = second.textContent;
      var secondDelays = secondRuns.map(function (run) { return parseFloat(run.style.getPropertyValue('--lingo-delay')); });
      var sameMapBatch = first.firstChild;
      window.__lingoSet(secondMap, 'translated');
      var unchangedAfterRepeat = first.firstChild === sameMapBatch;
      var extendedMap = {}; extendedMap[${segment.index}] = firstText + '续写';
      window.__lingoSet(extendedMap, 'translated');
      var extensionPreservesRuns = oldRuns.every(function (run) { return first.contains(run); });
      var extendedText = first.textContent;
      var simultaneous = {}; simultaneous[${segment.index}] = '长'.repeat(240); simultaneous[${secondSegment.index}] = '同时更新的第二段';
      window.__lingoSet(simultaneous, 'translated');
      var longRuns = Array.from(first.querySelectorAll('.lingo-text-reveal'));
      var simultaneousSecond = second.querySelector('.lingo-text-reveal');
      var simultaneousFirstDelay = parseFloat(longRuns[0].style.getPropertyValue('--lingo-delay'));
      var simultaneousSecondDelay = parseFloat(simultaneousSecond.style.getPropertyValue('--lingo-delay'));
      return {
        firstText: firstText,
        runs: oldRuns.map(function (run) { return run.textContent; }),
        delays: delays,
        secondText: secondText,
        secondDelays: secondDelays,
        unchangedAfterBatch: unchangedAfterBatch,
        unchangedAfterRepeat: unchangedAfterRepeat,
        extensionPreservesRuns: extensionPreservesRuns,
        extendedText: extendedText,
        longRunCount: longRuns.length,
        longText: first.textContent,
        simultaneousFirstDelay: simultaneousFirstDelay,
        simultaneousSecondDelay: simultaneousSecondDelay,
        rule: cssRules.find(function (rule) { return rule.indexOf('.lingo-text-reveal') === 0 && rule.indexOf('animation:') >= 0; }) || '',
        keyframes: cssRules.find(function (rule) { return rule.indexOf('@keyframes lingo-text-in') === 0; }) || '',
        computedName: computedName,
        computedDuration: computedDuration,
        reducedMotion: originalMatchMedia('(prefers-reduced-motion: reduce)').matches
      };
    `)
    assert(reveal.runs.join("") === reveal.firstText, "animated runs did not preserve the translated text")
    assert(reveal.runs.length > 1, "visible translation did not create animated grapheme runs")
    assert(reveal.runs.includes("👨‍👩‍👧‍👦") && reveal.runs.includes("A\u0301"), "grapheme clusters were split")
    assert(reveal.delays.every((delay: number, index: number) => Number.isFinite(delay) && (index === 0 || delay > reveal.delays[index - 1])), "grapheme animation delays are not staggered")
    assert(reveal.rule.includes("lingo-text-in") && reveal.rule.includes("250ms") && reveal.rule.includes("--lingo-delay"), `production reveal animation CSS missing: ${reveal.rule}`)
    assert(reveal.keyframes.includes("opacity") && reveal.keyframes.includes("top"), "production reveal keyframes missing")
    if (!reveal.reducedMotion) {
      assert(reveal.computedName === "lingo-text-in" && reveal.computedDuration === "0.25s", `computed animation does not use production reveal CSS: ${reveal.computedName}, ${reveal.computedDuration}`)
    }
    assert(reveal.unchangedAfterBatch, "later batch replayed an existing translated segment")
    assert(reveal.unchangedAfterRepeat, "repeating the cumulative map replayed existing text")
    assert(reveal.secondText === "第二批新译文" && reveal.secondDelays.length > 1, `later batch did not animate its new text: ${JSON.stringify({ text: reveal.secondText, delays: reveal.secondDelays })}`)
    assert(reveal.extendedText === reveal.firstText + "续写", "extended translation was not applied")
    assert(reveal.longText === "长".repeat(240) && reveal.longRunCount <= 24, "long translation did not preserve text with bounded animated runs")
    assert(reveal.simultaneousSecondDelay > reveal.simultaneousFirstDelay, "segments in the same batch were not staggered")
    // 当前翻译管线按完整 segment 分批发布，并不流式续写单个 segment。
    // 留存实测结果，避免把这个未使用的路径误报成正常批次重播。
    console.log(`INFO: same-segment extension preserves old runs: ${reveal.extensionPreservesRuns}`)

    const translated = "加载后成功注入的中文译文"
    const map = { [segment.index]: `${segment.leading}${translated}${segment.trailing}` }
    const applied = await controller.evaluateJavaScript<boolean>(
      `if (typeof window.__lingoSet !== "function") return false; window.__lingoSet(${JSON.stringify(map)}); window.__lingoMode("translated"); return true`,
    )
    assert(applied, "__lingoSet rejected the translation map")
    const pageText = await controller.evaluateJavaScript<string>(
      `return document.querySelector('[data-lingo-i="${segment.index}"]').textContent`,
    )
    assert(pageText.includes(translated), `injected translation missing from DOM: ${pageText}`)

    await controller.evaluateJavaScript("window.__lingoMode('original'); return true")
    const original = await controller.evaluateJavaScript<string>(
      `return document.querySelector('[data-lingo-i="${segment.index}"]').textContent`,
    )
    assert(original.includes(source), "original mode did not restore source text")
    const modeCache = await controller.evaluateJavaScript<any>(`
      var first = document.querySelector('[data-lingo-i="${segment.index}"]');
      var second = document.querySelector('[data-lingo-i="${secondSegment.index}"]');
      var whileOriginal = {}; whileOriginal[${secondSegment.index}] = '原文模式期间到达的译文';
      window.__lingoSet(whileOriginal, 'original');
      var originalWhileUpdating = first.textContent + '|' + second.textContent;
      window.__lingoMode('translated');
      var restored = first.textContent + '|' + second.textContent;
      // 模拟 views/github-release.tsx 重试起始时注入的空 map。
      window.__lingoSet({}, 'translated');
      var retryEmpty = first.textContent + '|' + second.textContent;
      var retainedByMerge = retryEmpty;
      window.__lingoSet({}, 'translated', true);
      var resetBeforeRetry = first.textContent + '|' + second.textContent;
      var retryPartial = {}; retryPartial[${segment.index}] = '重试的新译文';
      window.__lingoSet(retryPartial, 'translated');
      return { originalWhileUpdating: originalWhileUpdating, restored: restored,
        retryEmpty: retryEmpty, retainedByMerge: retainedByMerge, resetBeforeRetry: resetBeforeRetry,
        retryPartial: first.textContent + '|' + second.textContent };
    `)
    assert(modeCache.originalWhileUpdating.includes(source) && modeCache.originalWhileUpdating.includes(secondSource), "updates in original mode changed displayed source")
    assert(modeCache.restored.includes(translated) && modeCache.restored.includes("原文模式期间到达的译文"), "switching back did not restore cached translations")
    assert(modeCache.retryEmpty === modeCache.restored, "an incremental empty map cleared the page translation cache")
    assert(modeCache.resetBeforeRetry.includes(source) && modeCache.resetBeforeRetry.includes(secondSource), "a new retry pass did not restore untranslated source text")
    assert(modeCache.retryPartial.includes("重试的新译文") && modeCache.retryPartial.includes(secondSource) && !modeCache.retryPartial.includes("原文模式期间到达的译文"), "partial retry mixed in the prior pass translation")
    console.log("PASS: incremental maps merge and retry reset prevents stale translations")

    const assetsInjected = await controller.evaluateJavaScript<boolean>(
      `window.__lingoAssets('<h2>Assets</h2><ul class="asset-list"><li class="asset-row">asset.zip</li></ul>'); return !document.getElementById('lingo-assets').hidden`,
    )
    assert(assetsInjected, "late asset injection did not reveal the placeholder")
    const assetText = await controller.evaluateJavaScript<string>(
      "return document.getElementById('lingo-assets').textContent",
    )
    assert(assetText.includes("asset.zip"), "late asset injection did not write the asset list")
    const productionAssets = githubAssetsHTML(await release.assetsPromise!)
    const actualAssets = await controller.evaluateJavaScript<any>(`
      window.__lingoAssets(${JSON.stringify(productionAssets)});
      var host = document.getElementById('lingo-assets');
      var link = host.querySelector('.asset-link');
      return { hidden: host.hidden, name: host.querySelector('.asset-name').textContent,
        href: link.getAttribute('href'), size: host.querySelector('.asset-size').textContent };
    `)
    assert(!actualAssets.hidden && actualAssets.name === "asset.zip" && actualAssets.href === "https://example.com/asset.zip" && actualAssets.size === "1 MB", "production asset HTML did not inject its link, name and size")
    console.log("PASS: production loadFile bridge, staggered graphemes, cumulative batches, mode/cache behavior and asset injection")
  } finally {
    controller.dispose()
    try { FileManager.removeSync(path) } catch {}
  }
}

void run().then(
  () => Script.exit("PASS"),
  (error) => {
    console.error(String(error))
    Script.exit("FAIL")
  },
)
