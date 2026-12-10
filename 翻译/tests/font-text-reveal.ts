import { Script } from "scripting"
import { fontTextHTML } from "../core/font-text-html"

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message)
}

const directory = `${FileManager.appGroupDocumentsDirectory}/lingo-font-reveal-tests`
const path = `${directory}/font-reveal-${Date.now().toString(36)}.html`
const controller = new WebViewController({ ephemeral: true })

async function run() {
  try {
    if (!FileManager.isDirectorySync(directory)) FileManager.createDirectorySync(directory, true)
    const html = fontTextHTML({
      filename: "00000000-0000-0000-0000-000000000000.ttf",
      format: "truetype",
      size: 17,
      editable: false,
      flat: true,
      text: "",
    })
    await FileManager.writeAsString(path, html)
    assert(await controller.loadFile(path, directory), "font text reveal page failed to load")
    await controller.waitForLoad({ timeout: 15 })
    await new Promise<void>(resolve => setTimeout(resolve, 180))

    const initialized = await controller.evaluateJavaScript<boolean>(`
      if (typeof window.setText !== 'function' || typeof window.fontState !== 'string') return false;
      window.setText('已有译文', 0, false);
      return document.getElementById('text').textContent === '已有译文';
    `)
    assert(initialized, "font text page did not initialize text through the native bridge")

    const appended = await controller.evaluateJavaScript<boolean>(`
      window.setText('已有译文新增文字', 0, true);
      return document.getElementById('text').textContent === '已有译文新增文字';
    `)
    assert(appended, "font text reveal lost a progressive translation update")
    const reveal = await controller.evaluateJavaScript<any>(`
      var el = document.getElementById('text');
      var runs = Array.from(el.querySelectorAll('.lingo-text-reveal'));
      return {
        text: el.textContent,
        count: runs.length,
        delays: runs.map(function (run) { return parseFloat(run.style.getPropertyValue('--lingo-delay')); }),
        css: Array.from(document.styleSheets).flatMap(function (sheet) {
          return Array.from(sheet.cssRules || []).map(function (rule) { return rule.cssText; });
        }).some(function (rule) { return rule.indexOf('lingo-text-in') >= 0; })
      };
    `)
    assert(reveal.text === "已有译文新增文字", "font text reveal changed the final translation text")
    assert(reveal.count > 0 && reveal.css, "font text page did not render production reveal runs and CSS")
    assert(reveal.delays.every((delay: number, index: number) => Number.isFinite(delay) && (index === 0 || delay > reveal.delays[index - 1])), "font reveal runs are not staggered")

    // 长译文必须整段一次到位：长文本逐字拆帧会在每个流式进度上重建几十个
    // span 并重排整篇，正是 App Store 长说明「瀑布式」卡顿的来源。
    const longText = "长".repeat(420)
    const plain = await controller.evaluateJavaScript<any>(`
      window.setText(${JSON.stringify(longText)}, 0, true);
      var el = document.getElementById('text');
      var runs = Array.from(el.querySelectorAll('.lingo-text-reveal'));
      return {
        text: el.textContent === ${JSON.stringify(longText)},
        count: runs.length,
        delay: runs.length ? parseFloat(runs[0].style.getPropertyValue('--lingo-delay')) : -1,
        runText: runs.length ? runs[0].textContent.length : -1,
        animation: runs.length ? runs[0].style.animation : ''
      };
    `)
    assert(plain.text, "long translation did not reach the page intact")
    assert(plain.count === 1, `long translation still split into ${plain.count} animated runs`)
    assert(plain.delay === 0 && plain.runText === longText.length, "long translation was not revealed as one plain fade")
    // 长文本只能用 opacity 动画：带 top 位移的关键帧会让几千字的块逐帧重排。
    assert(plain.animation.includes("lingo-text-fade") && !plain.animation.includes("lingo-text-in"), `long translation used a layout-shifting reveal: ${plain.animation}`)
    console.log("PASS: imported-font WebView incremental text reveal")
  } finally {
    controller.dispose()
    try { FileManager.removeSync(path) } catch {}
  }
}

void run().then(
  () => Script.exit("PASS"),
  error => {
    console.error(String(error))
    Script.exit("FAIL")
  },
)
