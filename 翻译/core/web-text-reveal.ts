export const WEB_TEXT_REVEAL_CSS = `
@keyframes lingo-text-in {
  from { opacity: 0; top: 4px; }
  to { opacity: 1; top: 0; }
}
.lingo-text-reveal {
  position: relative;
  animation: lingo-text-in 250ms cubic-bezier(.2, .8, .2, 1) var(--lingo-delay) backwards;
}
@media (prefers-reduced-motion: reduce) {
  .lingo-text-reveal { animation: none; }
}
`

export const WEB_TEXT_REVEAL_SCRIPT = `
var lingoReduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
var lingoGraphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;

function lingoRevealText(element, text, append, delay) {
  var suffix = append ? text.slice(element.textContent.length) : text;
  if (lingoReduceMotion.matches || !suffix.trim()) {
    if (append) element.appendChild(document.createTextNode(suffix));
    else element.textContent = text;
    return;
  }

  var characters = lingoGraphemes
    ? Array.from(lingoGraphemes.segment(suffix), function (part) { return part.segment; })
    : Array.from(suffix);
  // Cap the number of animated runs even for long release notes and README paragraphs.
  var runSize = Math.max(1, Math.ceil(characters.length / 24));
  var interval = Math.min(24, 360 / Math.ceil(characters.length / runSize));
  var batch = document.createElement('span');
  var last;
  for (var index = 0; index < characters.length; index += runSize) {
    var run = document.createElement('span');
    run.className = 'lingo-text-reveal';
    run.style.setProperty('--lingo-delay', (delay + index / runSize * interval) + 'ms');
    run.textContent = characters.slice(index, index + runSize).join('');
    batch.appendChild(run);
    last = run;
  }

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
