// Live pencil marks for the "sketch" theme, drawn with Rough Notation as things happen:
// the spoken line is underlined while it plays, predictions are circled, your answer is circled green
// when right and struck through red when wrong, titles get a pencil underline, cards get boxed on hover.
// Watches the page (captions, title, view) so the lesson code only has to announce verdicts.
const RED = "#d4442e", BLUE = "#2f5fd0", HI = "#ffd84d", GREEN = "#2f9e6a";
const on = () => document.documentElement.dataset.theme === "sketch" && window.RoughNotation;
const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const live = new Map(); // slot -> annotations currently shown there

function mark(slot, el, opts) {
  clear(slot);
  if (!on() || !el?.isConnected || !el.textContent.trim()) return;
  const list = (Array.isArray(opts) ? opts : [opts]).map(([target, o]) => {
    const a = RoughNotation.annotate(target, { animate: !still, strokeWidth: 2, padding: 4, ...o });
    a.show();
    return a;
  });
  live.set(slot, list);
}
function clear(slot) {
  live.get(slot)?.forEach((a) => a.remove());
  live.delete(slot);
}

// ---------- captions: a different mark for each kind of line
const caption = document.querySelector("#caption");
let lastAnswer = null;
function onCaption() {
  const line = caption.querySelector(".line") ?? caption, you = caption.querySelector(".you"), turn = caption.querySelector("strong");
  if (you) { // the learner's words: a blue bracket, waiting for a verdict
    lastAnswer = caption;
    mark("caption", line, [[line, { type: "bracket", brackets: ["left", "right"], color: BLUE, animationDuration: 500, padding: [2, 8] }]]);
  } else if (turn && /your turn/i.test(turn.textContent)) { // a prediction question
    mark("caption", caption, [
      [turn, { type: "circle", color: RED, padding: 8, animationDuration: 800, iterations: 2 }],
      [line, { type: "highlight", color: HI, multiline: true, animationDuration: 1200 }],
    ]);
  } else if (caption.textContent.trim()) { // narration: underline it as it is spoken
    const words = caption.textContent.trim().split(/\s+/).length;
    mark("caption", line, [[line, { type: "underline", color: RED, multiline: true, padding: 2, animationDuration: Math.min(6000, 260 * words) }]]);
  } else clear("caption");
}
// Ignore our own drawing layers: Rough Notation inserts its SVG next to the words, inside the caption.
const ours = (n) => n.nodeType === 1 && (n.classList?.contains("rough-annotation") || n.closest?.(".rough-annotation"));
new MutationObserver((muts) => {
  if (muts.every((m) => ours(m.target) || (m.type === "childList" && [...m.addedNodes, ...m.removedNodes].every(ours)))) return;
  onCaption();
}).observe(caption, { childList: true, characterData: true, subtree: true });

// the verdict on a prediction, announced by app.js
addEventListener("tangent:verdict", (e) => {
  if (!lastAnswer || !caption.querySelector(".you")) return;
  const right = e.detail === "correct", partly = e.detail === "partly";
  const line = caption.querySelector(".line") ?? caption;
  mark("caption", line, [[line, right
    ? { type: "circle", color: GREEN, padding: [6, 14], animationDuration: 700 }
    : partly ? { type: "underline", color: HI, strokeWidth: 4, animationDuration: 700 }
    : { type: "strike-through", color: RED, multiline: true, animationDuration: 600 }]]);
});

// ---------- headings: a pencil underline whenever they change or come into view
const title = document.querySelector("#title"), prompt = document.querySelector("#teachForm h2");
new MutationObserver(() => mark("title", title, [[title, { type: "underline", color: RED, animationDuration: 900, iterations: 2 }]]))
  .observe(title, { childList: true, characterData: true, subtree: true });
const view = () => {
  const lib = document.body.dataset.view === "library";
  if (lib) mark("prompt", prompt, [[prompt, { type: "underline", color: RED, animationDuration: 1100, iterations: 2, padding: 2 }]]);
  else clear("prompt");
  if (!lib) mark("title", title, [[title, { type: "underline", color: RED, animationDuration: 900, iterations: 2 }]]);
};
new MutationObserver(view).observe(document.body, { attributes: true, attributeFilter: ["data-view"] });

// ---------- hover: box a lesson card, circle a starter topic
document.addEventListener("pointerover", (e) => {
  const card = e.target.closest?.(".cards a"), chip = e.target.closest?.("#starters button, #filter button");
  if (card) mark("hover", card, [[card, { type: "box", color: BLUE, padding: 2, animationDuration: 450 }]]);
  else if (chip) mark("hover", chip, [[chip, { type: "circle", color: RED, padding: 4, animationDuration: 450 }]]);
  else if (live.has("hover") && !e.target.closest?.(".cards, .chips")) clear("hover");
});

// ---------- switching themes on or off redraws or clears every mark
new MutationObserver(() => {
  if (on()) { view(); onCaption(); } else for (const k of [...live.keys()]) clear(k);
}).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
addEventListener("resize", () => { for (const k of [...live.keys()]) { if (k !== "hover") live.get(k).forEach((a) => { a.hide(); a.show(); }); } });
view();

// ---------- the canvas pencil: re-seed the wobble a few times a second so lines "boil" like hand-drawn animation
const noise = document.querySelector("#pencil feTurbulence");
if (noise && !still) {
  let seed = 1;
  setInterval(() => { if (on() && !document.hidden) noise.setAttribute("seed", String((seed = (seed % 3) + 1))); }, 160);
}
