// Tangent server: serves the app, stores lessons, relays VoiceOS commands over SSE, and streams lesson plans from Claude.
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createHash } from "node:crypto";
import { plan, replan } from "./lesson";
import { tangentServer, NO_CANVAS } from "./voiceos/tools";

const PORT = Number(process.env.PORT ?? 3141);
const LESSONS = `${import.meta.dir}/data/lessons`;
const ID = /^[\w-]{1,64}$/; // lesson ids become file names
const clients = new Set<ReadableStreamDefaultController>();
const enc = new TextEncoder();

function broadcast(event: object) {
  for (const c of clients) c.enqueue(enc.encode(`data: ${JSON.stringify(event)}\n\n`));
}
setInterval(() => { for (const c of clients) c.enqueue(enc.encode(": ping\n\n")); }, 15000);

// Every lesson is one JSON file: beats (so it replays with no API call), questions asked, predictions made.
// ponytail: listing reads every file; move to bun:sqlite if a library passes a few thousand lessons.
type Lesson = { id: string; title: string; subject: string; topic: string; beats: unknown[]; questions: string[]; predictions: { q: string; a: string; verdict: string }[]; createdAt: string; updatedAt: string; completed?: boolean };
async function allLessons(): Promise<Lesson[]> {
  const out: Lesson[] = [];
  try {
    for await (const f of new Bun.Glob("*.json").scan(LESSONS)) out.push(await Bun.file(`${LESSONS}/${f}`).json());
  } catch {} // no lessons folder yet
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
function historyText(lessons: Lesson[]) {
  return lessons.slice(0, 10).map((l) =>
    `- ${l.updatedAt.slice(0, 10)} "${l.title}". Asked: ${l.questions.join(" | ") || "nothing"}. ` +
    `Predictions: ${l.predictions.map((p) => `${p.verdict} ("${p.a}")`).join(", ") || "none"}`).join("\n");
}

const friendly = (e: any) => /authentication method|x-api-key|invalid.*api.key/i.test(e?.message ?? "")
  ? "no Anthropic API key. Put ANTHROPIC_API_KEY=... in a .env file next to server.ts and restart"
  : e?.message ?? String(e);

/** Streams objects to the browser one JSON line at a time, so the first beat plays while the rest is written. */
function ndjson(lines: AsyncIterable<object>) {
  const t0 = Date.now();
  let n = 0;
  return new Response(new ReadableStream({
    async start(c) {
      try {
        for await (const o of lines) {
          if (n++ === 1) console.log(`[lesson] first beat after ${Date.now() - t0} ms`);
          c.enqueue(enc.encode(JSON.stringify(o) + "\n"));
        }
        console.log(`[lesson] ${n - 1} beats in ${Date.now() - t0} ms`);
      } catch (e) {
        console.error("[lesson]", e);
        try { c.enqueue(enc.encode(JSON.stringify({ error: friendly(e) }) + "\n")); } catch {} // browser already left
      }
      try { c.close(); } catch {}
    },
  }), { headers: { "content-type": "application/x-ndjson", "cache-control": "no-cache" } });
}

// ---------- narration. The learner picks a voice; Gemini voices come first, and each has an ElevenLabs stand-in
// of a similar voice that takes over when Gemini is out of quota, so the narrator doesn't change character.
// Every line is saved under data/tts, so replays and rehearsals are instant and cost nothing.
const TTS_DIR = `${import.meta.dir}/data/tts`;
// Gemini keys (GEMINI_API_KEY plus a comma-separated GEMINI_API_KEYS) are used in turn. A key that runs out of
// quota (429) is set aside for 15 minutes; when every key is out, ElevenLabs narrates instead of the browser voice.
// ponytail: pauses live in memory, so a restart retries every key once; persist them if that ever matters.
const keyPausedUntil = new Map<string, number>();
let keyTurn = 0;
const geminiKeys = () => [...new Set([process.env.GEMINI_API_KEY, ...(process.env.GEMINI_API_KEYS ?? "").split(",")].map((k) => k?.trim()).filter((k): k is string => !!k))];
const liveGeminiKeys = () => geminiKeys().filter((k) => (keyPausedUntil.get(k) ?? 0) < Date.now());
const keyName = (k: string) => `key ${geminiKeys().indexOf(k) + 1} (…${k.slice(-4)})`;
const ttsProvider = () => {
  const gemini = liveGeminiKeys().length > 0, eleven = !!process.env.ELEVENLABS_API_KEY;
  if (process.env.TTS_PROVIDER === "elevenlabs" || (process.env.TTS_PROVIDER === "gemini" && !gemini && eleven)) return eleven ? "elevenlabs" : null;
  return gemini ? "gemini" : eleven ? "elevenlabs" : geminiKeys().length ? "gemini" : null;
};

const EL = { alice: "Xb7hH8MSUJpSbSDYk0k2", matilda: "XrExE9yKIg1WjnnlVkGX", sarah: "EXAVITQu4vr4xnSDxMaL", jessica: "cgSgspJ2msm6clMCkdW9",
  bella: "hpp4J3VqNfWAUOO0d1Us", george: "JBFqnCBsd6RMkjVDRZzb", daniel: "onwK4e9ZLuTAKqWW03F9", chris: "iP95p4xoKVk53GoZ742B" };
type Voice = { id: string; name: string; note: string; gemini?: string; eleven: string };
const VOICES: Voice[] = [
  { id: "gemini:Zephyr", name: "Zephyr", note: "bright, female", gemini: "Zephyr", eleven: EL.alice },
  { id: "gemini:Kore", name: "Kore", note: "firm, female", gemini: "Kore", eleven: EL.matilda },
  { id: "gemini:Aoede", name: "Aoede", note: "breezy, female", gemini: "Aoede", eleven: EL.sarah },
  { id: "gemini:Leda", name: "Leda", note: "youthful, female", gemini: "Leda", eleven: EL.jessica },
  { id: "gemini:Sulafat", name: "Sulafat", note: "warm, female", gemini: "Sulafat", eleven: EL.bella },
  { id: "gemini:Charon", name: "Charon", note: "informative, male", gemini: "Charon", eleven: EL.daniel },
  { id: "gemini:Puck", name: "Puck", note: "upbeat, male", gemini: "Puck", eleven: EL.chris },
  { id: "gemini:Iapetus", name: "Iapetus", note: "clear, male", gemini: "Iapetus", eleven: EL.george },
  { id: "eleven:alice", name: "Alice", note: "clear British educator, female", eleven: EL.alice },
  { id: "eleven:matilda", name: "Matilda", note: "knowledgeable, female", eleven: EL.matilda },
  { id: "eleven:george", name: "George", note: "warm British storyteller, male", eleven: EL.george },
  { id: "eleven:daniel", name: "Daniel", note: "steady broadcaster, male", eleven: EL.daniel },
];
const DEFAULT_VOICE = process.env.TANGENT_VOICE ?? "gemini:Zephyr";
const voiceById = (id: string | null) => VOICES.find((v) => v.id === id) ?? VOICES.find((v) => v.id === DEFAULT_VOICE) ?? VOICES[0];

function wavHeader(dataBytes: number) { // 24 kHz, mono, 16-bit PCM: what Gemini speech returns
  const h = new DataView(new ArrayBuffer(44)), str = (o: number, t: string) => [...t].forEach((ch, i) => h.setUint8(o + i, ch.charCodeAt(0)));
  str(0, "RIFF"); h.setUint32(4, Math.min(dataBytes + 36, 0xffffffff), true); str(8, "WAVEfmt ");
  h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true); h.setUint32(24, 24000, true);
  h.setUint32(28, 48000, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true); str(36, "data"); h.setUint32(40, Math.min(dataBytes, 0xffffffff), true);
  return new Uint8Array(h.buffer);
}

async function tts(text: string, voiceId: string | null = null, backup = false): Promise<Response> {
  const v = voiceById(voiceId);
  const provider = backup || !v.gemini ? (process.env.ELEVENLABS_API_KEY ? "elevenlabs" : null) : ttsProvider();
  if (!provider) return new Response("no narrator key", { status: 501 });
  if (!text) return new Response(null, { status: 204 }); // the page's "is there a narrator?" probe
  const gemini = provider === "gemini";
  const voice = gemini ? v.gemini! : v.eleven; // a Gemini voice that can't be used falls back to its ElevenLabs stand-in
  const model = gemini ? process.env.GEMINI_TTS_MODEL ?? "gemini-3.8-flash-lite-tts" : process.env.ELEVENLABS_MODEL ?? "eleven_flash_v2_5";
  const file = `${TTS_DIR}/${createHash("sha1").update([provider, voice, model, text].join("|")).digest("hex")}.${gemini ? "wav" : "mp3"}`;
  if (await Bun.file(file).exists()) return new Response(Bun.file(file));

  if (!gemini) {
    const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`, {
      method: "POST",
      headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY!, "content-type": "application/json" },
      body: JSON.stringify({ text, model_id: model }),
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) return console.error("[tts] elevenlabs", r.status, (await r.text()).slice(0, 200)), new Response("tts failed", { status: 502 });
    const bytes = await r.arrayBuffer();
    await Bun.write(file, bytes);
    return new Response(bytes, { headers: { "content-type": "audio/mpeg" } });
  }

  // Spread lines across the live keys, starting from a different one each time; skip any that are out of quota.
  const live = liveGeminiKeys(), start = keyTurn++;
  let r: Response | null = null;
  for (let k = 0; k < live.length; k++) {
    const key = live[(start + k) % live.length];
    r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
      method: "POST",
      headers: { "x-goog-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text }] }],
        generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
      }),
      signal: AbortSignal.timeout(30000),
    });
    if (r.ok && r.body) break;
    const body = await r.text(), detail = body.slice(0, 160).replace(/\s+/g, " ");
    if (r.status !== 429) { console.error(`[tts] gemini ${keyName(key)}: ${r.status} ${detail}`); r = null; break; }
    // Google says when the quota comes back ("Please retry in 12h54m16s"); rest the key until then, else 15 minutes.
    const m = body.match(/retry in (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?/), rest = m ? ((+(m[1] ?? 0) * 60 + +(m[2] ?? 0)) * 60 + +(m[3] ?? 0)) * 1000 : 0;
    keyPausedUntil.set(key, Date.now() + (rest || 15 * 60_000));
    console.warn(`[tts] gemini ${keyName(key)} is out of quota; resting it ${rest ? `until ${new Date(Date.now() + rest).toLocaleTimeString()}` : "for 15 minutes"} (${liveGeminiKeys().length} of ${geminiKeys().length} keys left)`);
    r = null;
  }
  if (!r?.body) return process.env.ELEVENLABS_API_KEY ? tts(text, v.id, true) : new Response("tts failed", { status: 502 });
  const upstream = r.body.pipeThrough(new TextDecoderStream()).getReader();
  // Pass the audio on as it arrives (first sound in about a second) under a WAV header of unknown length.
  return new Response(new ReadableStream({
    async start(c) {
      const pcm: Uint8Array[] = [];
      let open = true;
      const send = (b: Uint8Array) => { if (open) try { c.enqueue(b); } catch { open = false; } }; // page may stop listening; keep going for the cache
      send(wavHeader(0xffffffff));
      try {
        for (let buf = ""; ;) {
          const { value, done } = await upstream.read();
          if (done) break;
          buf += value;
          for (let n; (n = buf.indexOf("\n")) >= 0; buf = buf.slice(n + 1)) {
            const line = buf.slice(0, n);
            if (!line.startsWith("data:")) continue;
            for (const part of JSON.parse(line.slice(5)).candidates?.[0]?.content?.parts ?? []) {
              if (!part.inlineData?.data) continue;
              const chunk = Buffer.from(part.inlineData.data, "base64");
              pcm.push(chunk);
              send(chunk);
            }
          }
        }
        const bytes = pcm.reduce((n, b) => n + b.length, 0);
        if (bytes) await Bun.write(file, Buffer.concat([wavHeader(bytes), ...pcm]));
      } catch (e) {
        console.error("[tts] gemini stream", e);
      }
      if (open) try { c.close(); } catch {}
    },
  }), { headers: { "content-type": "audio/wav", "cache-control": "no-store" } });
}

const STATIC: Record<string, string> = { "/": "index.html", "/app.js": "app.js", "/scene.js": "scene.js", "/style.css": "style.css", "/mono.css": "mono.css", "/sketch.css": "sketch.css", "/marks.js": "marks.js", "/demo.json": "demo.json" };
const VENDOR: [string, string][] = [
  ["/vendor/katex/", "katex/dist"], ["/vendor/mathjs/", "mathjs/lib/browser"], ["/vendor/fonts/", "latex.css/fonts"],
  ["/vendor/d3/", "d3/dist"], ["/vendor/jbm/", "@fontsource/jetbrains-mono/files"],
  ["/vendor/fraunces/", "@fontsource-variable/fraunces/files"], ["/vendor/instrument/", "@fontsource/instrument-serif/files"],
  ["/vendor/caveat/", "@fontsource/caveat/files"], ["/vendor/rough-notation/", "rough-notation/lib"], ["/vendor/topojson/", "topojson-client/dist"], ["/vendor/atlas/", "world-atlas"],
];

// Historical borders: aourednik/historical-basemaps (GPL-3.0), one world snapshot per listed year.
// Downloaded on first use and cached in data/borders (git-ignored), so the data isn't redistributed with this repo.
const SNAPSHOTS = [-123000, -10000, -8000, -5000, -4000, -3000, -2000, -1500, -1000, -700, -500, -400, -323, -300, -200, -100, -1,
  100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1279, 1300, 1400, 1492, 1500, 1530, 1600, 1650, 1700, 1715,
  1783, 1800, 1815, 1878, 1880, 1900, 1914, 1920, 1930, 1938, 1945, 1960, 1994, 2000, 2010];
const BORDERS = `${import.meta.dir}/data/borders`;
async function bordersFor(year: number): Promise<Response> {
  const snap = SNAPSHOTS.findLast((y) => y <= year) ?? SNAPSHOTS[0]; // the map as it stood at that time
  const name = `world_${snap < 0 ? `bc${-snap}` : snap}.geojson`, f = Bun.file(`${BORDERS}/${name}`);
  if (!(await f.exists())) {
    const r = await fetch(`https://raw.githubusercontent.com/aourednik/historical-basemaps/master/geojson/${name}`, { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return new Response("borders unavailable", { status: 502 });
    await Bun.write(f, await r.arrayBuffer());
  }
  return new Response(f, { headers: { "content-type": "application/geo+json", "x-snapshot-year": String(snap) } });
}

async function api(path: string, body: any): Promise<Response> {
  switch (path) {
    case "/api/voice": // from the VoiceOS MCP server
      if (!clients.size) return Response.json({ error: "no canvas open" }, { status: 409 });
      broadcast(body);
      return Response.json({ ok: true });
    case "/api/plan":
      return ndjson(plan(String(body.topic ?? ""), String(body.context ?? ""), body.file ?? null, historyText(await allLessons())));
    case "/api/replan":
      return ndjson(replan(body));
  }
  return new Response("not found", { status: 404 });
}

Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  idleTimeout: 0, // SSE stays open; lesson planning can take a while
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === "/events") {
      let me: ReadableStreamDefaultController;
      return new Response(new ReadableStream({
        start(c) { me = c; clients.add(c); c.enqueue(enc.encode(": open\n\n")); }, // flush headers now
        cancel() { clients.delete(me); },
      }), { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
    }
    if (pathname === "/mcp") {
      if (req.method === "POST") {
        const m = await req.clone().json().catch(() => null);
        console.log(`[mcp] ${req.headers.get("user-agent") ?? ""} ${[m].flat().map((x: any) => x?.method + (x?.params?.name ? `(${x.params.name})` : "")).join(", ")}`);
      } else console.log(`[mcp] ${req.method}`);
      // VoiceOS connects here directly ("paste an MCP server URL"). Stateless: a fresh server per request.
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await tangentServer(async (event) => {
        console.log(`[voiceos] ${JSON.stringify(event)} -> ${clients.size} canvas(es)`);
        if (!clients.size) throw new Error(NO_CANVAS);
        broadcast(event);
      }).connect(transport);
      return transport.handleRequest(req);
    }
    if (pathname === "/api/tts") { const q = new URL(req.url).searchParams; return tts((q.get("t") ?? "").slice(0, 2000), q.get("v")); }
    if (pathname === "/api/voices") return Response.json({
      default: voiceById(null).id,
      geminiReady: liveGeminiKeys().length > 0, // false while every key is out of quota: Gemini voices use their stand-ins
      voices: VOICES.filter((v) => (v.gemini && geminiKeys().length) || process.env.ELEVENLABS_API_KEY).map(({ id, name, note, gemini }) => ({ id, name, note, provider: gemini ? "gemini" : "elevenlabs" })),
    });
    const year = pathname.match(/^\/api\/borders\/(-?\d{1,6})$/)?.[1];
    if (year) return bordersFor(Number(year)).catch((e) => (console.error("/api/borders", e), new Response("borders unavailable", { status: 502 })));
    if (pathname === "/api/lessons" && req.method === "GET")
      return Response.json((await allLessons()).map(({ beats, ...l }) => ({ ...l, beatCount: beats.length })));
    const id = pathname.match(/^\/api\/lessons\/([^/]+)$/)?.[1];
    if (id) {
      if (!ID.test(id)) return new Response("bad id", { status: 400 });
      const f = Bun.file(`${LESSONS}/${id}.json`);
      if (req.method === "GET") return (await f.exists()) ? new Response(f) : new Response("not found", { status: 404 });
      if (req.method === "PUT") {
        const l = await req.json();
        if (!Array.isArray(l?.beats) || typeof l.title !== "string") return new Response("not a lesson", { status: 400 });
        await Bun.write(f, JSON.stringify({ ...l, id, updatedAt: new Date().toISOString() }));
        return Response.json({ ok: true });
      }
    }
    if (pathname.startsWith("/api/") && req.method === "POST") {
      try {
        return await api(pathname, await req.json());
      } catch (e: any) {
        console.error(pathname, e);
        return Response.json({ error: friendly(e) }, { status: 500 });
      }
    }
    const file = STATIC[pathname];
    // TANGENT_THEME=mono|sketch overrides the default look (sketch, set in index.html) for this server.
    if (file === "index.html" && /^(mono|sketch)$/.test(process.env.TANGENT_THEME ?? ""))
      return new Response((await Bun.file(`${import.meta.dir}/public/${file}`).text()).replace(/<html lang="en"[^>]*>/, `<html lang="en" data-theme="${process.env.TANGENT_THEME}">`), { headers: { "content-type": "text/html;charset=utf-8" } });
    if (file) return new Response(Bun.file(`${import.meta.dir}/public/${file}`));
    // Vendored libraries, served locally so the demo works offline.
    for (const [prefix, dir] of VENDOR) {
      const rest = pathname.slice(prefix.length);
      if (pathname.startsWith(prefix) && /^[\w.-]+(\/[\w.-]+)?$/.test(rest) && !rest.includes("..")) {
        const f = Bun.file(`${import.meta.dir}/node_modules/${dir}/${rest}`);
        if (await f.exists()) return new Response(f);
      }
    }
    return new Response("not found", { status: 404 });
  },
});
console.log(`Tangent on http://localhost:${PORT}`);
