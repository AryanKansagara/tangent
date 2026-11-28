// Lesson planning: Claude turns a topic (plus whatever you were looking at) into "beats",
// each one spoken sentence + a few scene actions. Beats are streamed one JSON object per line,
// so the canvas starts playing the first beat while Claude is still writing the rest.
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";

const client = new Anthropic();
const MODEL = "claude-opus-5-5";
// Replies to interruptions are short and the learner is waiting on them, so they can use a quicker model.
const REPLY_MODEL = process.env.TANGENT_REPLY_MODEL ?? "claude-haiku-5-5";
// Fast mode: same model, ~2.5x output speed at 2x price. TANGENT_SPEED=standard turns it off.
let fast = process.env.TANGENT_SPEED !== "standard";
// Lesson plans may look facts up (history and geography); TANGENT_WEB_SEARCH=off disables it.
let search = process.env.TANGENT_WEB_SEARCH !== "off";

const Color = z.enum(["blue", "teal", "green", "yellow", "gold", "red", "maroon", "purple", "pink", "white", "grey"]);
const Pos = z.enum(["top", "bottom", "left", "right", "center", "top-left", "top-right", "bottom-left", "bottom-right"]);
const Pt = z.array(z.number()).describe("[x, y] in the current coordinate frame");

// One flat action shape; the renderer ignores fields an op doesn't use.
const Action = z.object({
  op: z.enum(["axes", "plot", "dot", "vector", "line", "circle", "polygon", "grid", "array", "code", "node", "edge", "map", "region", "route", "timeline", "tex", "text", "update", "highlight", "remove", "clear"]),
  id: z.string().describe("Stable name. Reusing an existing id with a drawing op, or op=update, morphs it smoothly."),
  x: z.array(z.number()).optional().describe("axes: [xmin, xmax]"),
  y: z.array(z.number()).optional().describe("axes: [ymin, ymax]"),
  grid: z.boolean().optional().describe("axes: draw grid lines"),
  fn: z.string().optional().describe("plot: math.js expression in x, e.g. 'sin(x)', 'x^2/4', 'exp(-x^2)'"),
  domain: z.array(z.number()).optional().describe("plot: [xmin, xmax] to draw over"),
  matrix: z.array(z.array(z.number())).optional().describe("grid: 2x2 matrix [[a,b],[c,d]] applied to the grid lines; update it to animate a linear transformation"),
  at: Pt.optional().describe("position of dot/tex/text/node, centre of circle/array"),
  from: Pt.optional(),
  to: Pt.optional(),
  r: z.number().optional().describe("circle radius in x units"),
  points: z.array(Pt).optional().describe("polygon vertices; route waypoints in travel order"),
  center: Pt.optional().describe("map: [longitude, latitude] at the middle of the view; update it to pan"),
  zoom: z.number().optional().describe("map: 1 = whole world, ~2.5 a continent, ~5 a large country, ~10 a small region; update it to zoom"),
  countries: z.array(z.string()).optional().describe("region: names of countries (today) or polities (in the map's year) to shade"),
  span: z.array(z.number()).optional().describe("timeline: [first year, last year]; negative years are BC; update it to zoom in time"),
  events: z.array(z.object({ year: z.number(), label: z.string() })).optional().describe("timeline: up to 6 events, labels of 1-3 words"),
  year: z.number().optional().describe("timeline: where the 'now' marker sits (it glides when updated); map: show borders as they were in this year"),
  values: z.array(z.union([z.number(), z.string()])).optional().describe("array: cell contents"),
  marks: z.array(z.number()).optional().describe("array: cell indices highlighted in `color` (e.g. being compared)"),
  done: z.array(z.number()).optional().describe("array: cell indices shown green (sorted / settled / found)"),
  pointers: z.array(z.object({ i: z.number(), label: z.string() })).optional().describe("array: labelled arrows under cells, e.g. lo/mid/hi; they glide when updated"),
  swap: z.array(z.number()).optional().describe("update on an array: [i, j] animates the two cells trading places"),
  line: z.number().optional().describe("code: 1-based line to highlight"),
  a: z.string().optional().describe("edge: id of the start node"),
  b: z.string().optional().describe("edge: id of the end node"),
  directed: z.boolean().optional().describe("edge: draw an arrowhead at b"),
  tex: z.string().optional().describe("KaTeX source, no $ delimiters"),
  text: z.string().optional().describe("text content; code: the source (newline separated, max ~10 lines); node: its label"),
  label: z.string().optional().describe("short KaTeX label next to a dot/vector/plot; edge: plain-text weight"),
  pos: Pos.optional().describe("tex/text/code: anchor on screen instead of at"),
  size: z.number().optional().describe("tex/text scale, 1 = normal; route: line thickness, 1 = normal, up to 4 for big flows"),
  color: Color.optional(),
  fill: z.boolean().optional().describe("shade the inside of circle/polygon/node, or the area under a plot"),
  dashed: z.boolean().optional(),
});

const Beat = z.object({
  say: z.string().describe("What the narrator says during this beat: 1-2 short spoken sentences, no LaTeX."),
  actions: z.array(z.unknown()),
  predict: z.string().optional().describe("If set, after narrating, the lesson pauses and asks the learner this prediction question out loud."),
});
const PlanMeta = z.object({
  title: z.string(),
  subject: z.enum(["math", "cs", "history", "geography", "other"]),
  sources: z.array(z.object({ title: z.string(), url: z.string() })).max(4).default([]),
});
const ReplanMeta = z.object({ verdict: z.enum(["correct", "partly", "wrong", "not_a_prediction"]), skip: z.number().int().min(0).max(3).default(0) });

const SYSTEM = `You are Tangent, a teacher of mathematics, computer science, history and geography who explains ideas the way 3Blue1Brown does: visual intuition first, symbols and names second, one idea at a time, building on what is already on screen.

You produce a lesson as BEATS. Each beat has narration ("say") and scene actions that play while it is spoken.

OUTPUT FORMAT: one JSON object per line and nothing else. No prose, no code fences, no blank lines, no line breaks inside an object. The first line is a header object (described in the request). Every later line is one beat: {"say": string, "actions": [action, ...], "predict"?: string}. Each action matches this JSON Schema:
${JSON.stringify(z.toJSONSchema(Action))}

THE SCENE is a 16:9 dark canvas. The default frame is x in [-8, 8], y in [-4.5, 4.5], origin at the centre. An "axes" action redefines the frame to its x and y ranges (keep roughly 16:9, e.g. x [-4,4] y [-2.25,2.25]); later coordinates are in that frame, and changing the ranges zooms smoothly.

Maths ops: axes, plot (fill:true shades the area under it over its domain), dot, vector (arrow from "from", default origin, to "to"), line, circle, polygon, grid (a plane of grid lines under a 2x2 matrix; update the matrix to show a linear transformation acting on space), tex, text.

Computer-science ops (stay in the default frame, do not use axes):
- array: a row of cells centred at "at". Cells are 1.1 units wide, so cell k of n is centred at x = at.x + (k - (n-1)/2) * 1.1. Indices are drawn under the cells automatically. Use marks for the cells being looked at, done for settled cells, pointers for named indices (lo, mid, hi, i, j), and update with swap:[i,j] to exchange two cells. At most 12 cells.
- code: a short code block; update its "line" as you trace execution. It is about 6 units wide and sits at the screen edge named by pos ("left" or "right"), so keep everything else in the other half: e.g. code at pos "right" with the array centred at x = -3.5 and at most 7 cells.
- node / edge: circles with labels and connections between node ids, for trees, graphs, linked lists, call stacks. Recolour nodes with update as an algorithm visits them; keep nodes at least 1.6 units apart.

Geography and history ops:
- map: a world map. While a map is on screen every position (at, from, to, points) is [longitude, latitude], east and north positive; do not use axes with a map. Set center and zoom to frame the story, and update them to fly somewhere else. Set year to show the borders of that time (snapshots exist for many years from 3000 BC to 2010; leave year out for today's borders).
- region: shade countries by name. Without a map year use today's country names in English (e.g. "France", "United States of America", "Democratic Republic of the Congo"); with a map year use the polities of that time (e.g. "Roman Empire", "Han", "Mongol Empire", "Ottoman Empire", "Inca Empire"); names are matched loosely. If unsure the name exists, draw a polygon with fill:true in [lon, lat] instead.
- dot with a label: a city, battle, port or mountain at [lon, lat]. On maps, labels are plain words (no LaTeX) of 1-3 words.
- route: a path along waypoints that draws itself with an arrowhead moving along it: trade routes, voyages, campaigns, migrations, rivers. Use 4-12 waypoints that follow real geography (around coasts, through passes). size for thickness when it represents an amount; dashed for sea routes if you want to tell them apart.
- timeline: a strip of years along the bottom of the canvas with labelled events and a "now" marker at year. Update year to move time forward; when a map with year is also shown, update the map's year in the same beat so the borders follow. Keep the bottom fifth of the map free of important labels when a timeline is showing.

Any op: update (change fields of an existing id; positions, matrices, pointers, plots, map views and timeline years glide), highlight (pulse an id), remove, clear.

STYLE
- 6 to 10 beats for a new lesson. Narration is spoken aloud: short, warm, concrete; never read formulas or code symbol by symbol.
- Every beat changes the picture. Prefer updating existing objects over drawing new ones; the motion is where the intuition lives.
- For algorithms and data structures, trace one small concrete example step by step (6-8 elements), one step per beat, and only then state the general rule or complexity.
- For history, tell a story of causes and consequences, still in 1-2 spoken sentences per beat: one event per beat, moving the timeline and the map together, with people and places named. The predict beat asks "what do you think happened next?" at a turning point.
- For geography, start zoomed out to show where something is, then fly in; show why (rivers, mountains, climate, trade) rather than listing facts.
- Facts must be right. For history and geography you may use web_search (at most 2 searches) to check dates, places and numbers before writing; never search for maths or computer science. List what you used in the header's sources.
- Keep the canvas uncluttered: about 8 objects at most; remove what is no longer needed. Put equations at pos "top" or "bottom" and code at the side so nothing covers the drawing.
- Colour has meaning: one colour per concept, kept throughout.
- Include exactly one "predict" beat around the middle: ask the learner to guess what happens next before you show it. The beat after it should reveal the answer.
- If learner history is given, connect to what they already learned and go gently on what they got wrong before.
- When source material is given (a page, paper, equation or code the learner pointed at), teach that specific thing using its notation.`;

export type Line = Record<string, unknown>;

export function plan(topic: string, context: string, file: { name: string; type: string; data: string } | null, history: string) {
  const content: Anthropic.Beta.BetaContentBlockParam[] = [];
  if (file?.type === "application/pdf") content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: file.data } });
  else if (file && /^image\/(png|jpeg|gif|webp)$/.test(file.type))
    content.push({ type: "image", source: { type: "base64", media_type: file.type as "image/png", data: file.data } });
  content.push({
    type: "text",
    text: `Teach: ${topic || "the main idea of the attached material"}\n\n` +
      (context ? `What the learner was looking at:\n${context}\n\n` : "") +
      (history ? `Learner history:\n${history}\n\n` : "") +
      `Header line: {"title": short lesson title, "subject": "math" | "cs" | "history" | "geography" | "other", "sources": [{"title", "url"}] (pages you searched, else [])}. Then the beats.`,
  });
  return stream(PlanMeta, content, "medium", MODEL, true);
}

export function replan(args: {
  title: string; done: string[]; current: string; next: unknown[]; scene: unknown; kind: "question" | "answer"; text: string; predict?: string;
}) {
  const what = args.kind === "answer"
    ? `The lesson asked the learner to predict: "${args.predict}". They answered: "${args.text}". Judge it (verdict: correct | partly | wrong). If it is wrong or partly wrong, first animate THEIR version so they can see where it breaks, then show the real behaviour. If right, confirm briefly and show it.`
    : `The learner interrupted with: "${args.text}". Answer it directly using the current scene. verdict is "not_a_prediction".`;
  return stream(ReplanMeta, [{
    type: "text",
    text: `Lesson: ${args.title}\nAlready narrated:\n${args.done.map((s, i) => `${i + 1}. ${s}`).join("\n")}\n` +
      `Interrupted during: ${args.current}\n\nObjects currently on screen (reuse these ids):\n${JSON.stringify(args.scene)}\n\n` +
      `The lesson's next beats, which will play unchanged after yours:\n${JSON.stringify(args.next)}\n\n${what}\n\n` +
      `Reply with 1 to 3 beats, as few as do the job; the learner is waiting. Leave the scene in a state the next beats can continue from: remove anything you add that they don't expect.\n` +
      `Header line: {"verdict": ..., "skip": n} where skip is how many of the next beats your answer makes redundant (usually 0; 1 if the next beat only reveals what you just showed). Then the beats.`,
  }], "low", REPLY_MODEL);
}

/** Yields the validated header object, then each beat, as Claude writes them. */
async function* stream(meta: z.ZodType, content: Anthropic.Beta.BetaContentBlockParam[], effort: "low" | "medium", model = MODEL, lookup = false): AsyncGenerator<Line> {
  const opus = model === MODEL;
  for (let attempt = 0; attempt < 3; attempt++) {
    const speed = fast && opus ? "fast" : "standard", web = lookup && search;
    let started = false, first = true, buf = "";
    const parse = function* (line: string): Generator<Line> {
      line = line.trim();
      if (!line.startsWith("{")) return;
      let obj: unknown;
      try { obj = JSON.parse(line); } catch { return console.warn("[lesson] skipped unparseable line:", line.slice(0, 120)); }
      if (first) {
        first = false;
        const m = meta.safeParse(obj);
        if (m.success) return yield m.data as Line;
        yield meta.parse(meta === PlanMeta ? { title: "Lesson", subject: "other" } : { verdict: "not_a_prediction" }) as Line; // header missing: default it
      }
      const beat = Beat.safeParse(obj);
      if (!beat.success) return console.warn("[lesson] skipped invalid beat:", line.slice(0, 120));
      // Drop individual bad actions rather than the whole beat.
      yield { ...beat.data, actions: beat.data.actions.flatMap((a) => { const r = Action.safeParse(a); return r.success ? [r.data] : []; }) };
    };
    try {
      const s = client.beta.messages.stream({
        model,
        max_tokens: 16000,
        // Opus: fast mode, or server-side refusal fallbacks at standard speed. Haiku has neither, but can skip thinking.
        ...(!opus ? { thinking: { type: "disabled" as const } } : speed === "fast" ? { speed: "fast" as const } : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
        ...(web ? { tools: [{ type: "web_search_20260209" as const, name: "web_search" as const, max_uses: 2 }] } : {}),
        system: SYSTEM,
        output_config: { effort },
        messages: [{ role: "user", content }],
      });
      for await (const ev of s) {
        if (ev.type !== "content_block_delta" || ev.delta.type !== "text_delta") continue;
        started = true;
        buf += ev.delta.text;
        for (let n; (n = buf.indexOf("\n")) >= 0; buf = buf.slice(n + 1)) yield* parse(buf.slice(0, n));
      }
      yield* parse(buf);
      const final = await s.finalMessage();
      if (final.stop_reason === "refusal") throw new Error("Claude declined to make this lesson.");
      return;
    } catch (e) {
      // Fast mode (own rate limit) and web search may not be enabled for every account: drop them, quietly.
      const declined = !started && e instanceof Anthropic.APIError && (e.status === 429 || e.status === 400 || e.status === 403);
      if (declined && speed === "fast") { console.warn(`[lesson] fast mode unavailable (${e.status}); using standard speed`); fast = false; continue; }
      if (declined && web) { console.warn(`[lesson] web search unavailable (${e.status}); planning without it`); search = false; continue; }
      throw e;
    }
  }
}
