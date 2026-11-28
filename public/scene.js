// A small 3Blue1Brown-style scene: objects live in math coordinates, every change is a tween,
// and the whole picture is redrawn from state each frame (cheap at lesson scale).
// Two palettes: 3Blue1Brown on black, and pencil inks on paper for the "sketch" theme. draw() picks one.
const PALETTES = {
  dark: {
    colors: { blue: "#58C4DD", teal: "#5CD0B3", green: "#83C167", yellow: "#F4D345", gold: "#F0AC5F", red: "#FC6255",
      maroon: "#C55F73", purple: "#9A72AC", pink: "#D147BD", white: "#ECECEC", grey: "#888888" },
    bg: "#0b0b0e", ink: "#ECECEC", axis: "#BBBBBB", faint: "#888888", future: "#777777", grid: "#29ABCA",
    sea: "#0f151a", seaEdge: "#2a3540", grat: "#1c2730", land: "#232b31", landEdge: "#4a5864",
  },
  sketch: {
    colors: { blue: "#2f5fd0", teal: "#1f8a7a", green: "#2f9e6a", yellow: "#b8860b", gold: "#c2701e", red: "#d4442e",
      maroon: "#9c2f4a", purple: "#6b4fa0", pink: "#b43a8a", white: "#1f1b16", grey: "#8a7f6c" },
    bg: "#f6f0e2", ink: "#1f1b16", axis: "#5a5246", faint: "#8a7f6c", future: "#a89d88", grid: "#2f5fd0",
    sea: "#ece4cf", seaEdge: "#bfb39a", grat: "#e0d6bf", land: "#f8f3e7", landEdge: "#8a7f6c",
  },
};
let TH = PALETTES.dark;
export let COLORS = TH.colors;
const W = 1600, H = 900, SAMPLES = 240, CREATE_MS = 1000, MORPH_MS = 900;
const DEFAULT_COLOR = { axes: "grey", plot: "blue", dot: "yellow", vector: "yellow", line: "white", circle: "teal", polygon: "green", tex: "white", text: "white", grid: "blue", array: "yellow", code: "yellow", node: "blue", edge: "grey", map: "grey", region: "red", route: "gold", timeline: "gold" };
const DRAWN = ["axes", "plot", "dot", "vector", "line", "circle", "polygon", "tex", "text", "grid", "array", "code", "node", "edge", "map", "region", "route", "timeline"];
const NUMERIC = ["x", "y", "at", "from", "to", "r", "points", "samples", "size", "matrix", "center", "zoom", "span", "year"];
const LAYER = { map: 0, region: 1, timeline: 3 }; // drawing order; everything else is 2
let BG = TH.bg, INK = TH.ink;
const NODE_R = 42;

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2); // manim's "smooth"-ish
const lerp = (a, b, t) =>
  typeof a === "number" && typeof b === "number" ? a + (b - a) * t
  : Array.isArray(a) && Array.isArray(b) && a.length === b.length ? a.map((v, i) => lerp(v, b[i], t))
  : t < 1 ? a : b;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function sample(fn, domain) {
  // math.js evaluates in its own sandbox, so model-written expressions can't run arbitrary JS.
  let f;
  try { f = math.compile(fn); } catch { return []; }
  const [a, b] = domain;
  return Array.from({ length: SAMPLES }, (_, i) => {
    const x = a + ((b - a) * i) / (SAMPLES - 1);
    let y;
    try { y = Number(f.evaluate({ x })); } catch { y = NaN; }
    return [x, Number.isFinite(y) ? y : NaN];
  });
}

// ---------- geography data: today's countries (Natural Earth, via world-atlas) and historical borders by year
let modern = null, onData = () => {};
const borders = new Map(); // requested year -> features (null while loading)
fetch("/vendor/atlas/countries-110m.json").then((r) => r.json())
  .then((t) => { modern = topojson.feature(t, t.objects.countries).features; onData(); }).catch(() => {});
function featuresFor(year) {
  if (year == null) return modern;
  const k = String(Math.round(year));
  if (!borders.has(k)) {
    borders.set(k, null);
    fetch(`/api/borders/${k}`).then((r) => (r.ok ? r.json() : null))
      .then((g) => { borders.set(k, g?.features ?? modern); onData(); })
      .catch(() => { borders.set(k, modern); onData(); });
  }
  return borders.get(k);
}
const nameOf = (f) => f.properties.name ?? f.properties.NAME ?? "";
// "Han Dynasty" should find "Han", "United States" should find "United States of America".
const core = (n) => String(n).toLowerCase().replace(/\b(the|of|empire|kingdom|dynasty|sultanate|caliphate)\b/g, " ").replace(/[^a-z ]/g, "").replace(/\s+/g, " ").trim();
function edits(a, b) { // Levenshtein distance, for spelling variants like Khwarazm / Khwarezm
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
function sameName(a, b) {
  const x = core(a), y = core(b);
  if (!x || !y) return false;
  return x === y || x.startsWith(y + " ") || y.startsWith(x + " ") || (Math.min(x.length, y.length) >= 7 && edits(x, y) <= (Math.min(x.length, y.length) >= 10 ? 2 : 1));
}
const plain = (t) => String(t).replace(/\\(?:text|mathrm|textbf)\{([^}]*)\}/g, "$1").replace(/[{}$]/g, ""); // map labels are words
const yearText = (y) => (y < 0 ? `${Math.round(-y)} BC` : `${Math.round(y)}`);

function niceStep(span) {
  const raw = span / 10, p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw);
}

export class Scene {
  constructor(svg, overlay) {
    this.svg = svg;
    this.overlay = overlay;
    this.objs = new Map();
    this.frame = { x: [-8, 8], y: [-4.5, 4.5] };
    this.tweens = [];
    this.speed = 1;
    this.raf = 0;
    this.waiters = [];
    this.proj = null; // set while a map is on screen: positions are then [longitude, latitude]
    this.mapCache = {};
    onData = () => { this.mapCache = {}; this.draw(); };
  }

  sx = (x) => ((x - this.frame.x[0]) / (this.frame.x[1] - this.frame.x[0])) * W;
  sy = (y) => H - ((y - this.frame.y[0]) / (this.frame.y[1] - this.frame.y[0])) * H;
  pt = (p) => {
    if (!this.proj) return [this.sx(p[0]), this.sy(p[1])];
    const q = this.proj(p);
    return q ?? [NaN, NaN];
  };

  /** The map's projection: Natural Earth, centred on spec.center, zoom 1 = whole world. */
  projection() {
    const m = [...this.objs.values()].find((o) => o.op === "map");
    if (!m) return null;
    const { center = [0, 0], zoom = 1 } = m.spec;
    this.baseScale ??= d3.geoNaturalEarth1().fitExtent([[30, 30], [W - 30, H - 30]], { type: "Sphere" }).scale();
    return d3.geoNaturalEarth1().rotate([-center[0], 0]).center([0, center[1]]).scale(this.baseScale * zoom).translate([W / 2, H / 2]);
  }

  /** Apply one beat's actions; resolves when its animations finish. */
  run(actions = []) {
    for (const a of actions) {
      try { this.apply(a); } catch (e) { console.warn("skipped action", a, e); }
    }
    this.kick();
    return new Promise((res) => (this.tweens.length ? this.waiters.push(res) : res()));
  }

  apply(a) {
    const o = this.objs.get(a.id);
    if (a.op === "clear") return [...this.objs.values()].forEach((x) => this.fadeOut(x));
    if (a.op === "remove") return o && this.fadeOut(o);
    if (a.op === "highlight") return o && this.tween(o, "pulse", 0, 1, 900);
    if (a.op === "axes" || (a.op === "update" && o?.op === "axes" && (a.x || a.y))) {
      const to = { x: a.x ?? this.frame.x, y: a.y ?? this.frame.y };
      this.tween(this, "frame", this.frame, to, o ? MORPH_MS : 1);
    }
    if (o && (a.op === "update" || DRAWN.includes(a.op))) return this.morph(o, a);
    if (!DRAWN.includes(a.op)) return;
    const spec = { ...a, color: a.color ?? DEFAULT_COLOR[a.op] };
    if (a.op === "plot") spec.samples = sample(a.fn ?? "0", a.domain ?? this.frame.x);
    const obj = { id: a.id, op: a.op, spec, p: 0, alpha: 1, pulse: 0, ptr: {}, swap: null, swapT: 0 };
    for (const q of a.pointers ?? []) obj.ptr[q.label] = q.i;
    this.objs.set(a.id, obj);
    this.tween(obj, "p", 0, 1, CREATE_MS);
  }

  morph(o, a) {
    if (o.op === "array") {
      const commit = () => { // a finished (or superseded) swap becomes the real order
        if (!o.swap) return;
        const v = o.spec.values, [i, j] = o.swap;
        [v[i], v[j]] = [v[j], v[i]];
        o.swap = null;
        o.swapT = 0;
      };
      if (a.swap?.length === 2) {
        commit();
        o.swap = a.swap;
        this.tween(o, "swapT", 0, 1, MORPH_MS, commit);
        a = { ...a, values: undefined };
      }
      if (a.pointers) { // named arrows glide to their new cell
        const keep = new Set(a.pointers.map((q) => q.label));
        for (const k of Object.keys(o.ptr)) if (!keep.has(k)) delete o.ptr[k];
        for (const q of a.pointers) o.ptr[q.label] === undefined ? (o.ptr[q.label] = q.i) : this.tween(o.ptr, q.label, o.ptr[q.label], q.i, MORPH_MS);
      }
    }
    const next = { ...o.spec };
    for (const [k, v] of Object.entries(a)) if (k !== "op" && k !== "id" && k !== "swap" && v !== undefined) next[k] = v;
    if (o.op === "plot" && (a.fn || a.domain)) next.samples = sample(next.fn, next.domain ?? this.frame.x);
    for (const k of NUMERIC) if (next[k] !== undefined && o.spec[k] !== undefined && next[k] !== o.spec[k]) {
      if (k === "year" && o.op !== "timeline") continue; // a map's year switches borders at once
      this.tween(o.spec, k, o.spec[k], next[k], MORPH_MS);
      delete next[k];
    }
    Object.assign(o.spec, next); // non-numeric fields (colour, text, tex) switch at once
    if (o.html && (a.tex || a.text || a.label)) o.html.remove(), (o.html = null);
  }

  fadeOut(o) {
    this.tween(o, "alpha", o.alpha, 0, 500, () => { this.objs.delete(o.id); o.html?.remove(); });
  }

  tween(target, key, from, to, ms, done) {
    this.tweens = this.tweens.filter((t) => !(t.target === target && t.key === key));
    this.tweens.push({ target, key, from, to, ms, t0: performance.now(), done });
  }

  kick() {
    if (this.raf) return;
    this.raf = requestAnimationFrame((now) => this.tick(now));
    // Background tabs get no animation frames; a timer keeps the lesson moving there.
    this.timer = setTimeout(() => this.tick(performance.now()), 100);
  }

  tick(now) {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.timer);
    this.raf = 0;
    for (const t of [...this.tweens]) {
      const k = Math.min(1, Math.max(0, ((now - t.t0) * this.speed) / t.ms));
      t.target[t.key] = t.key === "pulse" ? Math.sin(Math.PI * k) : lerp(t.from, t.to, ease(k));
      if (k >= 1) {
        if (t.key === "pulse") t.target.pulse = 0;
        this.tweens.splice(this.tweens.indexOf(t), 1);
        t.done?.();
      }
    }
    this.draw();
    if (this.tweens.length) this.kick();
    else this.waiters.splice(0).forEach((r) => r());
  }

  /** Stop every animation where it is (used on stop / new lesson). */
  reset() {
    this.tweens = [];
    for (const o of this.objs.values()) o.html?.remove();
    this.objs.clear();
    this.frame = { x: [-8, 8], y: [-4.5, 4.5] };
    this.proj = null;
    this.draw();
    this.waiters.splice(0).forEach((r) => r());
  }

  /** What's on screen, compact, so the re-planner can reuse ids. */
  snapshot() {
    return {
      frame: this.frame,
      objects: [...this.objs.values()].map(({ spec }) => {
        const { samples, ...rest } = spec;
        return rest;
      }),
    };
  }

  draw() {
    TH = PALETTES[document.documentElement.dataset.theme === "sketch" ? "sketch" : "dark"];
    COLORS = TH.colors; BG = TH.bg; INK = TH.ink;
    let svg = "";
    this.proj = this.projection();
    const list = [...this.objs.values()].sort((a, b) => (LAYER[a.op] ?? 2) - (LAYER[b.op] ?? 2));
    for (const o of list) {
      const s = o.spec, c = COLORS[s.color] ?? COLORS.white, p = o.p;
      const sw = 4 * (1 + o.pulse * 1.2);
      const glow = o.pulse ? ` filter="url(#glow)"` : "";
      const stroke = `stroke="${c}" stroke-width="${sw}" fill="none" opacity="${o.alpha}"${glow}`;
      const drawOn = (d, extra = "") =>
        `<path d="${d}" ${stroke} pathLength="1" stroke-dasharray="1" stroke-dashoffset="${1 - p}" ${extra}/>`;
      const fill = s.fill ? `<path d="DPATH" fill="${c}" fill-opacity="${0.22 * p * o.alpha}" stroke="none"/>` : "";
      let label = null;

      if (o.op === "axes") svg += this.axesSvg(o);
      else if (o.op === "plot") {
        let d = "", pen = false;
        for (const [x, y] of s.samples ?? []) {
          const span = this.frame.y[1] - this.frame.y[0];
          if (!Number.isFinite(y) || y > this.frame.y[1] + span || y < this.frame.y[0] - span) { pen = false; continue; }
          d += `${pen ? "L" : "M"}${this.sx(x).toFixed(1)},${this.sy(y).toFixed(1)}`;
          pen = true;
        }
        if (d && s.fill) { // area under the curve, down to the x-axis
          const ok = (s.samples ?? []).filter(([, y]) => Number.isFinite(y));
          if (ok.length) svg += `<path d="M${this.sx(ok[0][0])},${this.sy(0)}${ok.map(([x, y]) => `L${this.sx(x).toFixed(1)},${this.sy(y).toFixed(1)}`).join("")}L${this.sx(ok.at(-1)[0])},${this.sy(0)}Z" fill="${c}" fill-opacity="${0.25 * p * o.alpha}"/>`;
        }
        if (d) svg += drawOn(d);
        // Label the curve ~80% of the way across the visible part, not at the clipped edge.
        const vis = (s.samples ?? []).filter(([x, y]) => Number.isFinite(y) && y <= this.frame.y[1] && y >= this.frame.y[0] && x >= this.frame.x[0] && x <= this.frame.x[1]);
        if (vis.length) label = [vis[Math.floor(vis.length * 0.8)], [10, -10]];
      } else if (o.op === "dot") {
        const [x, y] = this.pt(s.at ?? [0, 0]);
        svg += `<circle cx="${x}" cy="${y}" r="${10 * p * (1 + o.pulse)}" fill="${c}" opacity="${o.alpha}"${glow}/>`;
        label = [s.at ?? [0, 0], [14, -14]];
      } else if (o.op === "vector" || o.op === "line") {
        const a = this.pt(s.from ?? [0, 0]), b = this.pt(s.to ?? [1, 0]);
        const tip = [a[0] + (b[0] - a[0]) * p, a[1] + (b[1] - a[1]) * p];
        const dash = s.dashed ? `stroke-dasharray="14 10"` : "";
        svg += `<line x1="${a[0]}" y1="${a[1]}" x2="${tip[0]}" y2="${tip[1]}" stroke="${c}" stroke-width="${sw}" opacity="${o.alpha}" ${dash} stroke-linecap="round"${glow}/>`;
        if (o.op === "vector") {
          const ang = Math.atan2(b[1] - a[1], b[0] - a[0]), L = 26 * Math.min(1, p * 2);
          const h1 = [tip[0] - L * Math.cos(ang - 0.4), tip[1] - L * Math.sin(ang - 0.4)];
          const h2 = [tip[0] - L * Math.cos(ang + 0.4), tip[1] - L * Math.sin(ang + 0.4)];
          svg += `<path d="M${tip}L${h1}L${h2}Z" fill="${c}" opacity="${o.alpha}"/>`;
        }
        label = [s.to ?? [1, 0], [12, -12]];
      } else if (o.op === "circle") {
        const [cx, cy] = this.pt(s.at ?? [0, 0]), r = s.r ?? 1;
        const rx = Math.abs(this.sx(r) - this.sx(0)), ry = Math.abs(this.sy(r) - this.sy(0));
        const d = `M${cx + rx},${cy}A${rx},${ry} 0 1 1 ${cx - rx},${cy}A${rx},${ry} 0 1 1 ${cx + rx},${cy}`;
        svg += fill.replace("DPATH", d) + drawOn(d);
      } else if (o.op === "polygon" && s.points?.length) {
        const d = s.points.map((q, i) => `${i ? "L" : "M"}${this.pt(q)}`).join("") + "Z";
        svg += fill.replace("DPATH", d) + drawOn(d);
      }

      else if (o.op === "grid") { // the plane's grid lines pushed through a 2x2 matrix
        const M = s.matrix ?? [[1, 0], [0, 1]];
        const T = (x, y) => this.pt([M[0][0] * x + M[0][1] * y, M[1][0] * x + M[1][1] * y]);
        let d = "";
        for (let k = -12; k <= 12; k++) d += `M${T(k, -12)}L${T(k, 12)}M${T(-12, k)}L${T(12, k)}`;
        svg += `<path d="${d}" stroke="${c}" stroke-width="1.5" fill="none" opacity="${0.5 * p * o.alpha}"/>`;
      } else if (o.op === "array") svg += this.arraySvg(o, c);
      else if (o.op === "map") svg += this.mapSvg(o);
      else if (o.op === "timeline") svg += this.timelineSvg(o, c);
      else if (o.op === "region" && this.proj) {
        const m = list.find((x) => x.op === "map"), feats = (featuresFor(m?.spec.year) ?? []).filter((f) => (s.countries ?? []).some((n) => sameName(nameOf(f), n)));
        if (feats.length) {
          const fc = { type: "FeatureCollection", features: feats };
          svg += `<path d="${d3.geoPath(this.proj)(fc) ?? ""}" fill="${c}" fill-opacity="${0.45 * p * o.alpha}" stroke="${c}" stroke-width="${2 * (1 + o.pulse)}" stroke-opacity="${o.alpha}"${glow}/>`;
          label = [d3.geoCentroid(fc), [0, 0]];
        }
      } else if (o.op === "route" && s.points?.length > 1) svg += this.routeSvg(o, c, sw, glow);
      else if (o.op === "node") {
        const [x, y] = this.pt(s.at ?? [0, 0]);
        svg += `<g opacity="${o.alpha}"><circle cx="${x}" cy="${y}" r="${NODE_R * Math.min(1, p * 1.2)}" fill="${s.fill ? c : BG}" fill-opacity="${s.fill ? 0.35 : 1}" stroke="${c}" stroke-width="${sw}"${glow}/>` +
          `<text x="${x}" y="${y + 11}" text-anchor="middle" font-size="32" fill="${INK}" opacity="${p}">${esc(s.text ?? o.id)}</text></g>`;
      } else if (o.op === "edge") {
        const A = this.objs.get(s.a)?.spec.at, B = this.objs.get(s.b)?.spec.at;
        if (A && B) {
          const a = this.pt(A), b = this.pt(B), len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
          const u = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], gap = NODE_R + 4;
          const st = [a[0] + u[0] * gap, a[1] + u[1] * gap], en = [b[0] - u[0] * gap, b[1] - u[1] * gap];
          const tip = [st[0] + (en[0] - st[0]) * p, st[1] + (en[1] - st[1]) * p];
          svg += `<line x1="${st[0]}" y1="${st[1]}" x2="${tip[0]}" y2="${tip[1]}" stroke="${c}" stroke-width="${sw * 0.8}" opacity="${o.alpha}" ${s.dashed ? `stroke-dasharray="12 9"` : ""}${glow}/>`;
          if (s.directed) svg += `<path d="M${tip}L${[tip[0] - 20 * u[0] + 9 * u[1], tip[1] - 20 * u[1] - 9 * u[0]]}L${[tip[0] - 20 * u[0] - 9 * u[1], tip[1] - 20 * u[1] + 9 * u[0]]}Z" fill="${c}" opacity="${o.alpha * p}"/>`;
          if (s.label) svg += `<text x="${(st[0] + en[0]) / 2 + u[1] * 22}" y="${(st[1] + en[1]) / 2 - u[0] * 22 + 9}" text-anchor="middle" font-size="26" fill="${c === COLORS.grey ? INK : c}" opacity="${p * o.alpha}">${esc(s.label)}</text>`;
        }
      }

      if (o.op === "code") this.placeCode(o, c);
      else if (o.op === "edge") continue; // its label is drawn in the SVG
      if (o.op === "tex" || o.op === "text") this.placeHtml(o, s.at, s.pos, o.op === "tex" ? s.tex : null, s.text, c);
      else if (s.label && label) this.placeHtml(o, label[0], null, this.proj ? null : s.label, this.proj ? plain(s.label) : null, c, label[1]); // map labels are words, not maths
      else if (s.label && o.op === "route") this.placeHtml(o, s.points[Math.floor(s.points.length / 2)], null, null, plain(s.label), c, [12, -12]);
    }
    this.svg.querySelector("#content").innerHTML = svg;
  }

  arraySvg(o, c) {
    const s = o.spec, v = s.values ?? [], n = v.length, cell = Math.min(110, 1500 / Math.max(n, 1)), box = cell - 8;
    const [cx, cy] = this.pt(s.at ?? [0, 0]), left = (k) => cx - (n * cell) / 2 + k * cell + 4, top = cy - box / 2;
    let g = `<g opacity="${o.p * o.alpha}">`, moving = "";
    v.forEach((val, k) => {
      let x = left(k), y = top;
      const inSwap = o.swap && (k === o.swap[0] || k === o.swap[1]);
      if (inSwap) { // the two cells arc past each other
        const other = k === o.swap[0] ? o.swap[1] : o.swap[0];
        x += (left(other) - x) * o.swapT;
        y += Math.sin(Math.PI * o.swapT) * cell * 0.8 * (k === o.swap[0] ? -1 : 1);
      }
      const tint = s.done?.includes(k) ? COLORS.green : s.marks?.includes(k) ? c : null;
      const cellSvg = `<rect x="${x}" y="${y}" width="${box}" height="${box}" rx="8" fill="${BG}"/>` +
        `<rect x="${x}" y="${y}" width="${box}" height="${box}" rx="8" fill="${tint ?? BG}" fill-opacity="${tint ? 0.3 : 1}" stroke="${tint ?? INK}" stroke-width="${3 * (1 + o.pulse)}"/>` +
        `<text x="${x + box / 2}" y="${y + box / 2 + cell * 0.13}" text-anchor="middle" font-size="${cell * 0.38}" fill="${INK}">${esc(val)}</text>`;
      inSwap ? (moving += cellSvg) : (g += cellSvg);
      g += `<text x="${left(k) + box / 2}" y="${top + box + 26}" text-anchor="middle" font-size="20" fill="${TH.faint}">${k}</text>`;
    });
    for (const [label, i] of Object.entries(o.ptr)) { // named arrows under the index row
      const x = left(i) + box / 2, y = top + box + 40;
      g += `<path d="M${x},${y + 44}V${y + 8}M${x - 9},${y + 18}L${x},${y + 6}L${x + 9},${y + 18}" stroke="${COLORS.gold}" stroke-width="3.5" fill="none" stroke-linecap="round"/>` +
        `<text x="${x}" y="${y + 74}" text-anchor="middle" font-size="27" font-style="italic" fill="${COLORS.gold}">${esc(label)}</text>`;
    }
    return g + moving + "</g>";
  }

  mapSvg(o) {
    const s = o.spec, feats = featuresFor(s.year) ?? modern, path = d3.geoPath(this.proj);
    const key = `${s.center}|${s.zoom}|${s.year}|${!!feats}`; // country outlines are expensive: rebuild only when the view changes
    if (this.mapCache.key !== key) this.mapCache = {
      key, sphere: path({ type: "Sphere" }), grat: path(d3.geoGraticule10()),
      land: feats ? path({ type: "FeatureCollection", features: feats }) : "",
    };
    const m = this.mapCache, a = o.p * o.alpha;
    return `<g opacity="${a}"><path d="${m.sphere}" fill="${TH.sea}" stroke="${TH.seaEdge}" stroke-width="1.5"/>` +
      `<path d="${m.grat}" fill="none" stroke="${TH.grat}" stroke-width="1"/>` +
      `<path d="${m.land}" fill="${TH.land}" stroke="${TH.landEdge}" stroke-width="1" stroke-linejoin="round"/></g>`;
  }

  routeSvg(o, c, sw, glow) {
    const s = o.spec, pts = s.points.map(this.pt).filter((q) => Number.isFinite(q[0]) && Number.isFinite(q[1]));
    if (pts.length < 2) return "";
    const seg = pts.slice(1).map((q, i) => Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1])), total = seg.reduce((x, y) => x + y, 0) || 1;
    // the traveller: the point p of the way along the route, and the direction it is heading
    let left = total * o.p, i = 0;
    while (i < seg.length - 1 && left > seg[i]) left -= seg[i++];
    const f = seg[i] ? Math.min(1, left / seg[i]) : 1, A = pts[i], B = pts[i + 1];
    const tip = [A[0] + (B[0] - A[0]) * f, A[1] + (B[1] - A[1]) * f], ang = Math.atan2(B[1] - A[1], B[0] - A[0]);
    const w = sw * (s.size ?? 1), L = 14 + w * 2.5;
    const d = `M${pts[0]}` + pts.slice(1, i + 1).map((q) => `L${q}`).join("") + `L${tip}`;
    return `<g opacity="${o.alpha}"${glow}><path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${s.dashed ? `stroke-dasharray="${w * 3} ${w * 2.5}"` : ""}/>` +
      `<path d="M${tip}L${[tip[0] - L * Math.cos(ang - 0.45), tip[1] - L * Math.sin(ang - 0.45)]}L${[tip[0] - L * Math.cos(ang + 0.45), tip[1] - L * Math.sin(ang + 0.45)]}Z" fill="${c}"/></g>`;
  }

  /** A strip of years along the bottom of the canvas: events, and a cursor at `year` that glides. */
  timelineSvg(o, c) {
    const s = o.spec, [a, b] = s.span ?? [0, 100], x0 = W * 0.06, x1 = W * 0.94, y = H * 0.9, p = o.p;
    const X = (yr) => x0 + ((yr - a) / (b - a || 1)) * (x1 - x0), now = s.year;
    let g = `<g opacity="${o.alpha}"><rect x="0" y="${y - 70}" width="${W}" height="${H - y + 70}" fill="${BG}" opacity="${0.88 * p}"/>` +
      `<path d="M${x0},${y}H${x1}" stroke="${TH.axis}" stroke-width="2.5" pathLength="1" stroke-dasharray="1" stroke-dashoffset="${1 - p}"/>`;
    if (now != null) g += `<path d="M${x0},${y}H${Math.max(x0, Math.min(x1, X(now)))}" stroke="${c}" stroke-width="5" opacity="${p}"/>`;
    const step = niceStep(b - a) * 2;
    for (let t = Math.ceil(a / step) * step; t <= b; t += step)
      g += `<path d="M${X(t)},${y - 6}V${y + 6}" stroke="${TH.faint}" stroke-width="2" opacity="${p}"/><text x="${X(t)}" y="${y + 30}" text-anchor="middle" font-size="18" fill="${TH.faint}" opacity="${p}">${yearText(t)}</text>`;
    const rowEnd = [-Infinity, -Infinity]; // two rows of labels; each goes in the first row it fits without overlapping
    (s.events ?? []).filter((e) => e.year >= a && e.year <= b).sort((m, n) => m.year - n.year).forEach((e) => {
      const ex = X(e.year), half = String(e.label).length * 5.6 + 8, past = now == null || e.year <= now;
      const row = rowEnd[0] <= ex - half ? 0 : rowEnd[1] <= ex - half ? 1 : rowEnd[0] <= rowEnd[1] ? 0 : 1;
      rowEnd[row] = ex + half;
      g += `<circle cx="${ex}" cy="${y}" r="7" fill="${past ? c : BG}" stroke="${c}" stroke-width="2.5" opacity="${p}"/>` +
        `<text x="${ex}" y="${row ? y + 80 : y + 56}" text-anchor="middle" font-size="21" fill="${past ? INK : TH.future}" opacity="${p}">${esc(e.label)}</text>`;
    });
    if (now != null) {
      const cx = Math.max(x0, Math.min(x1, X(now)));
      g += `<path d="M${cx},${y - 10}l-10,-16h20z" fill="${c}" opacity="${p}"/>` +
        `<text x="${Math.min(W - 70, Math.max(70, cx))}" y="${y - 32}" text-anchor="middle" font-size="30" font-weight="bold" fill="${c}" opacity="${p}">${yearText(now)}</text>`;
    }
    return g + "</g>";
  }

  placeCode(o, c) {
    const s = o.spec;
    if (!o.html) {
      o.html = document.createElement("pre");
      o.html.className = "lbl code";
      o.html.innerHTML = String(s.text ?? "").split("\n").map((l) => `<div>${esc(l) || " "}</div>`).join("");
      this.overlay.append(o.html);
    }
    [...o.html.children].forEach((d, k) => d.classList.toggle("on", k + 1 === s.line));
    o.html.style.setProperty("--hl", c);
    o.html.style.opacity = String(Math.min(1, o.p * 1.5) * o.alpha);
    o.html.dataset.pos = s.pos ?? "left";
  }

  axesSvg(o) {
    const { x: [x0, x1], y: [y0, y1] } = this.frame, p = o.p, a = o.alpha;
    const ox = this.sx(Math.min(Math.max(0, x0), x1)), oy = this.sy(Math.min(Math.max(0, y0), y1));
    let g = "";
    const sx = niceStep(x1 - x0), sy = niceStep(y1 - y0);
    if (o.spec.grid) {
      for (let x = Math.ceil(x0 / sx) * sx; x <= x1; x += sx) g += `<line x1="${this.sx(x)}" y1="0" x2="${this.sx(x)}" y2="${H}" stroke="${TH.grid}" stroke-opacity="${0.25 * p * a}" stroke-width="1.5"/>`;
      for (let y = Math.ceil(y0 / sy) * sy; y <= y1; y += sy) g += `<line x1="0" y1="${this.sy(y)}" x2="${W}" y2="${this.sy(y)}" stroke="${TH.grid}" stroke-opacity="${0.25 * p * a}" stroke-width="1.5"/>`;
    }
    const axis = `stroke="${TH.axis}" stroke-width="2.5" pathLength="1" stroke-dasharray="1" stroke-dashoffset="${1 - p}" opacity="${a}"`;
    g += `<path d="M0,${oy}H${W}" ${axis}/><path d="M${ox},${H}V0" ${axis}/>`;
    const tick = (x, y, t) => `<text x="${x}" y="${y}" fill="${TH.axis}" opacity="${p * a}" font-size="22" text-anchor="middle">${esc(+t.toFixed(4))}</text>`;
    for (let x = Math.ceil(x0 / sx) * sx; x <= x1; x += sx) if (Math.abs(x) > 1e-9) g += `<line x1="${this.sx(x)}" y1="${oy - 7}" x2="${this.sx(x)}" y2="${oy + 7}" stroke="${TH.axis}" stroke-width="2" opacity="${p * a}"/>` + tick(this.sx(x), oy + 32, x);
    for (let y = Math.ceil(y0 / sy) * sy; y <= y1; y += sy) if (Math.abs(y) > 1e-9) g += `<line x1="${ox - 7}" y1="${this.sy(y)}" x2="${ox + 7}" y2="${this.sy(y)}" stroke="${TH.axis}" stroke-width="2" opacity="${p * a}"/>` + tick(ox - 30, this.sy(y) + 8, y);
    return g;
  }

  placeHtml(o, at, pos, tex, text, color, offset = [0, 0]) {
    if (!o.html) {
      o.html = document.createElement("div");
      o.html.className = "lbl";
      if (tex) katex.render(tex, o.html, { throwOnError: false });
      else o.html.textContent = text ?? "";
      this.overlay.append(o.html);
    }
    const el = o.html;
    el.style.color = color;
    el.style.opacity = String(Math.min(1, o.p * 1.5) * o.alpha);
    el.style.fontSize = `${2.4 * (o.spec.size ?? 1) * (tex && o.op !== "tex" ? 0.8 : 1)}cqw`;
    el.dataset.pos = pos ?? "";
    if (!pos) {
      const [x, y] = this.pt(at ?? [0, 0]);
      const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
      el.style.left = `${clamp(((x + offset[0]) / W) * 100, 2, 90)}%`;
      el.style.top = `${clamp(((y + offset[1]) / H) * 100, 8, 96)}%`;
      el.style.transform = offset[0] ? "translate(0, -100%)" : "translate(-50%, -50%)";
    } else el.style.left = el.style.top = el.style.transform = "";
  }
}
