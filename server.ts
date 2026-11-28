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

// ---------- narration. Gemini voices (the ones VoiceOS uses) if GEMINI_API_KEY is set, else ElevenLabs.
// Every line is saved under data/tts, so replays and rehearsals are instant and cost nothing.
const TTS_DIR = `${import.meta.dir}/data/tts`;
const ttsProvider = () => process.env.TTS_PROVIDER ?? (process.env.GEMINI_API_KEY ? "gemini" : process.env.ELEVENLABS_API_KEY ? "elevenlabs" : null);

function wavHeader(dataBytes: number) { // 24 kHz, mono, 16-bit PCM: what Gemini speech returns
  const h = new DataView(new ArrayBuffer(44)), str = (o: number, t: string) => [...t].forEach((ch, i) => h.setUint8(o + i, ch.charCodeAt(0)));
  str(0, "RIFF"); h.setUint32(4, Math.min(dataBytes + 36, 0xffffffff), true); str(8, "WAVEfmt ");
  h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true); h.setUint32(24, 24000, true);
  h.setUint32(28, 48000, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true); str(36, "data"); h.setUint32(40, Math.min(dataBytes, 0xffffffff), true);
  return new Uint8Array(h.buffer);
}

async function tts(text: string): Promise<Response> {
  const provider = ttsProvider();
  if (!provider) return new Response("no narrator key", { status: 501 });
  if (!text) return new Response(null, { status: 204 }); // the page's "is there a narrator?" probe
  const gemini = provider === "gemini";
  const voice = gemini ? process.env.GEMINI_VOICE ?? "Zephyr" : process.env.ELEVENLABS_VOICE_ID ?? "JBFqnCBsd6RMkjVDRZzb";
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

  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
    method: "POST",
    headers: { "x-goog-api-key": process.env.GEMINI_API_KEY!, "content-type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text }] }],
      generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!r.ok || !r.body) return console.error("[tts] gemini", r.status, (await r.text()).slice(0, 200)), new Response("tts failed", { status: 502 });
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

const STATIC: Record<string, string> = { "/": "index.html", "/app.js": "app.js", "/scene.js": "scene.js", "/style.css": "style.css", "/demo.json": "demo.json" };
const VENDOR: [string, string][] = [["/vendor/katex/", "katex/dist"], ["/vendor/mathjs/", "mathjs/lib/browser"], ["/vendor/fonts/", "latex.css/fonts"]];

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
    if (pathname === "/api/tts") return tts((new URL(req.url).searchParams.get("t") ?? "").slice(0, 2000));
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
