export const WEB_TEXT_REVEAL_CSS = `
@keyframes lingo-text-in {
  from { opacity: 0; top: 4px; }
  to { opacity: 1; top: 0; }
}
.lingo-text-reveal {
  position: relative;
  animation: lingo-text-in 250ms cubic-bezier(.2, .8, .2, 1) var(--lingo-delay) backwards;
}
/* 长文本整段淡入专用：只算 opacity，不做位移。几千字的块逐帧动 top 会重排。 */
@keyframes lingo-text-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .lingo-text-reveal { animation: none; }
}
`

export const WEB_TEXT_REVEAL_SCRIPT = `
var lingoReduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
var lingoGraphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;

function lingoRevealText(element, text, append, delay, options) {
  var suffix = append ? text.slice(element.textContent.length) : text;
  if (lingoReduceMotion.matches || !suffix.trim()) {
    if (append) element.appendChild(document.createTextNode(suffix));
    else element.textContent = text;
    return;
  }

  // 调用方可传 { plainSuffixLength } 表示「超过这个长度的增量整段淡入」。
  // GitHub 页面不传该选项，逐字行为与原来完全一致。
  var plainLimit = options && typeof options.plainSuffixLength === 'number' ? options.plainSuffixLength : 0;
  var plain = plainLimit > 0 && suffix.length > plainLimit;
  var characters = plain
    ? null
    : (lingoGraphemes
      ? Array.from(lingoGraphemes.segment(suffix), function (part) { return part.segment; })
      : Array.from(suffix));
  // Cap the number of animated runs even for long release notes and README paragraphs.
  var runSize = characters ? Math.max(1, Math.ceil(characters.length / 24)) : 0;
  var interval = characters ? Math.min(24, 360 / Math.ceil(characters.length / runSize)) : 0;
  var batch = document.createElement('span');
  var last;
  if (plain) {
    // 长译文一次到位：整段只建一个节点。逐字拆帧会让每个进度都重建 DOM
    // 并重排整篇，几千字的 App Store 说明就是这样「瀑布式」卡住的。
    last = document.createElement('span');
    last.className = 'lingo-text-reveal';
    last.style.setProperty('--lingo-delay', (delay || 0) + 'ms');
    last.style.animation = 'lingo-text-fade 220ms ease-out var(--lingo-delay) backwards';
    last.textContent = suffix;
    batch.appendChild(last);
  } else {
    for (var index = 0; index < characters.length; index += runSize) {
      var run = document.createElement('span');
      run.className = 'lingo-text-reveal';
      run.style.setProperty('--lingo-delay', (delay + index / runSize * interval) + 'ms');
      run.textContent = characters.slice(index, index + runSize).join('');
      batch.appendChild(run);
      last = run;
    }
  }

  // 动画结束把动画节点换回纯文本，避免长页面长期保留成百上千个 span。
  last.addEventListener('animationend', function () {
    if (batch.parentNode !== element) return;
    var selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.containsNode(batch, true)) {
      batch.replaceWith(document.createTextNode(suffix));
    }
  }, { once: true });
  if (append) element.appendChild(batch);
  else element.replaceChildren(batch);
}
`
