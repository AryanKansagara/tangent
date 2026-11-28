// A small 3Blue1Brown-style scene: objects live in math coordinates, every change is a tween,
// and the whole picture is redrawn from state each frame (cheap at lesson scale).
export const COLORS = {
  blue: "#58C4DD", teal: "#5CD0B3", green: "#83C167", yellow: "#F4D345", gold: "#F0AC5F", red: "#FC6255",
  maroon: "#C55F73", purple: "#9A72AC", pink: "#D147BD", white: "#ECECEC", grey: "#888888",
};
const W = 1600, H = 900, SAMPLES = 240, CREATE_MS = 1000, MORPH_MS = 900;
const DEFAULT_COLOR = { axes: "grey", plot: "blue", dot: "yellow", vector: "yellow", line: "white", circle: "teal", polygon: "green", tex: "white", text: "white", grid: "blue", array: "yellow", code: "yellow", node: "blue", edge: "grey" };
const DRAWN = ["axes", "plot", "dot", "vector", "line", "circle", "polygon", "tex", "text", "grid", "array", "code", "node", "edge"];
const NUMERIC = ["x", "y", "at", "from", "to", "r", "points", "samples", "size", "matrix"];
const BG = "#0b0b0e", INK = "#ECECEC", NODE_R = 42;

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
  }

  sx = (x) => ((x - this.frame.x[0]) / (this.frame.x[1] - this.frame.x[0])) * W;
  sy = (y) => H - ((y - this.frame.y[0]) / (this.frame.y[1] - this.frame.y[0])) * H;
  pt = (p) => [this.sx(p[0]), this.sy(p[1])];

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
    let svg = "";
    for (const o of this.objs.values()) {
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
      else if (s.label && label) this.placeHtml(o, label[0], null, s.label, null, c, label[1]);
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
      g += `<text x="${left(k) + box / 2}" y="${top + box + 26}" text-anchor="middle" font-size="20" fill="#888888">${k}</text>`;
    });
    for (const [label, i] of Object.entries(o.ptr)) { // named arrows under the index row
      const x = left(i) + box / 2, y = top + box + 40;
      g += `<path d="M${x},${y + 44}V${y + 8}M${x - 9},${y + 18}L${x},${y + 6}L${x + 9},${y + 18}" stroke="${COLORS.gold}" stroke-width="3.5" fill="none" stroke-linecap="round"/>` +
        `<text x="${x}" y="${y + 74}" text-anchor="middle" font-size="27" font-style="italic" fill="${COLORS.gold}">${esc(label)}</text>`;
    }
    return g + moving + "</g>";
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
      for (let x = Math.ceil(x0 / sx) * sx; x <= x1; x += sx) g += `<line x1="${this.sx(x)}" y1="0" x2="${this.sx(x)}" y2="${H}" stroke="#29ABCA" stroke-opacity="${0.25 * p * a}" stroke-width="1.5"/>`;
      for (let y = Math.ceil(y0 / sy) * sy; y <= y1; y += sy) g += `<line x1="0" y1="${this.sy(y)}" x2="${W}" y2="${this.sy(y)}" stroke="#29ABCA" stroke-opacity="${0.25 * p * a}" stroke-width="1.5"/>`;
    }
    const axis = `stroke="#BBBBBB" stroke-width="2.5" pathLength="1" stroke-dasharray="1" stroke-dashoffset="${1 - p}" opacity="${a}"`;
    g += `<path d="M0,${oy}H${W}" ${axis}/><path d="M${ox},${H}V0" ${axis}/>`;
    const tick = (x, y, t) => `<text x="${x}" y="${y}" fill="#BBBBBB" opacity="${p * a}" font-size="22" text-anchor="middle">${esc(+t.toFixed(4))}</text>`;
    for (let x = Math.ceil(x0 / sx) * sx; x <= x1; x += sx) if (Math.abs(x) > 1e-9) g += `<line x1="${this.sx(x)}" y1="${oy - 7}" x2="${this.sx(x)}" y2="${oy + 7}" stroke="#BBBBBB" stroke-width="2" opacity="${p * a}"/>` + tick(this.sx(x), oy + 32, x);
    for (let y = Math.ceil(y0 / sy) * sy; y <= y1; y += sy) if (Math.abs(y) > 1e-9) g += `<line x1="${ox - 7}" y1="${this.sy(y)}" x2="${ox + 7}" y2="${this.sy(y)}" stroke="#BBBBBB" stroke-width="2" opacity="${p * a}"/>` + tick(ox - 30, this.sy(y) + 8, y);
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
