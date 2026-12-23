export const WEB_TEXT_REVEAL_CSS = `
@keyframes lingo-text-in {
  from { opacity: 0; filter: blur(2.5px); }
  to { opacity: 1; filter: blur(0); }
}
.lingo-text-reveal {
  animation: lingo-text-in 360ms cubic-bezier(.22, 1, .36, 1) var(--lingo-delay) backwards;
  will-change: opacity, filter;
}
/* 长文本分段柔和浮现：使用 GPU 合成的 opacity + transform，不触发布局重排。 */
@keyframes lingo-para-in {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}
.lingo-para-reveal {
  display: block;
  animation: lingo-para-in 380ms cubic-bezier(.22, 1, .36, 1) var(--lingo-delay) backwards;
  will-change: opacity, transform;
}
@media (prefers-reduced-motion: reduce) {
  .lingo-text-reveal, .lingo-para-reveal { animation: none; }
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

  // 调用方可传 { plainSuffixLength } 表示「超过这个长度的增量分段柔和淡入」。
  // GitHub 页面不传该选项，逐字行为与原来完全一致。
  var plainLimit = options && typeof options.plainSuffixLength === 'number' ? options.plainSuffixLength : 0;
  var plain = plainLimit > 0 && suffix.length > plainLimit;
  var batch = document.createElement('span');
  var last;
  if (plain) {
    // 长译文按段落温和级联浮现（最多 10 块，避免建过多 DOM），替代单块生硬淡入。
    var lines = suffix.split(/(\\n+)/);
    var blocks = [];
    for (var i = 0; i < lines.length; i += 2) {
      var chunk = lines[i] + (lines[i + 1] || '');
      if (chunk) blocks.push(chunk);
    }
    var maxBlocks = 10;
    if (blocks.length > maxBlocks) {
      var merged = blocks.slice(0, maxBlocks - 1);
      merged.push(blocks.slice(maxBlocks - 1).join(''));
      blocks = merged;
    }
    var baseDelay = delay || 0;
    for (var b = 0; b < blocks.length; b++) {
      var seg = document.createElement('span');
      seg.className = blocks.length > 1 ? 'lingo-para-reveal' : 'lingo-text-reveal';
      seg.style.setProperty('--lingo-delay', (baseDelay + b * 38) + 'ms');
      seg.textContent = blocks[b];
      batch.appendChild(seg);
      last = seg;
    }
  } else {
    var characters = lingoGraphemes
      ? Array.from(lingoGraphemes.segment(suffix), function (part) { return part.segment; })
      : Array.from(suffix);
    var runSize = Math.max(1, Math.ceil(characters.length / 28));
    var interval = Math.min(20, 320 / Math.ceil(characters.length / runSize));
    var base = delay || 0;
    for (var index = 0; index < characters.length; index += runSize) {
      var run = document.createElement('span');
      run.className = 'lingo-text-reveal';
      run.style.setProperty('--lingo-delay', (base + index / runSize * interval) + 'ms');
      run.textContent = characters.slice(index, index + runSize).join('');
      batch.appendChild(run);
      last = run;
    }
  }

  if (!last) {
    if (append) element.appendChild(document.createTextNode(suffix));
    else element.textContent = text;
    return;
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
