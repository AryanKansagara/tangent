// Tangent: a lesson library plus a player. Lessons stream in beat by beat (narration + animation), pause for
// predictions, take interruptions, and are saved so they replay later with no planning wait.
import { Scene } from "./scene.js";

const $ = (s) => document.querySelector(s);
const scene = new Scene($("#stage svg"), $("#overlay"));
const S = { lesson: null, i: 0, mode: "idle", speed: 1, gen: 0, hold: false, filter: "" };
const streams = new Set(); // AbortControllers of plans/replies still streaming in
let replyStream = null;
let wake = () => {}; // resolves the player's wait for the next streamed beat
const JSON_POST = { method: "POST", headers: { "content-type": "application/json" } };

// ---------- narration: /api/tts streams each line (Gemini or ElevenLabs voice); browser speech is the fallback.
// VoiceOS is the ears, this is the voice.
const audio = new Map(); // text -> <audio>, created ahead of time so the browser is already buffering it
let narrator = true, playing = null;
fetch("/api/tts").then((r) => (narrator = r.status !== 501)).catch(() => {});

// The narrator's voice, chosen in the player bar and remembered per browser ("" = the server's default).
let voiceId = "";
try { voiceId = localStorage.getItem("tangent.voice") ?? ""; } catch {}

function audioFor(text) {
  if (!narrator || !text) return null;
  const key = `${voiceId}|${text}`;
  let a = audio.get(key);
  if (!a || a.error || a.ended || a.currentTime > 0) { // fresh element per playthrough; repeats come from the server's cache
    a = new Audio(`/api/tts?t=${encodeURIComponent(text)}${voiceId ? `&v=${encodeURIComponent(voiceId)}` : ""}`);
    a.preload = "auto";
    audio.set(key, a);
  }
  return a;
}

async function loadVoices() {
  let list;
  try { list = await (await fetch("/api/voices")).json(); } catch { return; }
  if (!list.voices?.length) return void ($("#voice").hidden = true);
  if (!list.voices.some((v) => v.id === voiceId)) voiceId = list.default;
  const opt = (v) => `<option value="${esc(v.id)}"${v.id === voiceId ? " selected" : ""}>${esc(v.name)} · ${esc(v.note)}</option>`;
  const g = list.voices.filter((v) => v.provider === "gemini"), e = list.voices.filter((v) => v.provider === "elevenlabs");
  $("#voice").innerHTML =
    (g.length ? `<optgroup label="Gemini${list.geminiReady ? "" : " (out of quota for now: a similar ElevenLabs voice stands in)"}">${g.map(opt).join("")}</optgroup>` : "") +
    (e.length ? `<optgroup label="ElevenLabs">${e.map(opt).join("")}</optgroup>` : "");
}
$("#voice").onchange = () => {
  voiceId = $("#voice").value;
  try { localStorage.setItem("tangent.voice", voiceId); } catch {}
  const t = S.lesson?.beats[S.i];
  prefetch(t?.say, t?.predict, S.lesson?.beats[S.i + 1]?.say); // upcoming lines in the new voice
  if (S.mode !== "playing") speak("Hi. This is how I'll sound."); // a short preview
};
loadVoices();
const prefetch = (...texts) => texts.forEach((t) => audioFor(t));

function speak(text) {
  const a = audioFor(text);
  if (!a) return speakBrowser(text);
  return new Promise((done) => {
    const fallback = () => { audio.delete(text); playing = null; speakBrowser(text).then(done); };
    a.playbackRate = S.speed;
    playing = { a, done };
    a.onended = () => { playing = null; done(); };
    a.onerror = fallback;
    a.play().catch(fallback);
  });
}

let voice = null;
function pickVoice() {
  const vs = speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en"));
  voice = vs.find((v) => /premium|enhanced/i.test(v.name)) ?? vs.find((v) => /daniel|samantha|google us english/i.test(v.name)) ?? vs[0] ?? null;
}
speechSynthesis.onvoiceschanged = pickVoice;
pickVoice();

function speakBrowser(text) {
  return new Promise((done) => {
    if (!text) return done();
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.rate = 0.98 * S.speed;
    u.onend = u.onerror = () => done();
    // Chrome sometimes never fires onend (or has no voices); don't let the lesson hang on it.
    setTimeout(done, (text.split(/\s+/).length / 2.5 / S.speed) * 1000 + 2500);
    speechSynthesis.speak(u);
  });
}
function hush() {
  speechSynthesis.cancel();
  if (playing) { playing.a.pause(); const { done } = playing; playing = null; done(); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- the page's own ears, for answering predictions (VoiceOS's agent tends to answer those itself)
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null;
function stopListening() {
  if (!rec) return;
  rec.onend = rec.onresult = null;
  rec.abort();
  rec = null;
  $("#mic").classList.remove("on");
}
function listen() {
  if (!SR || rec || S.mode === "planning" || S.mode === "asking") return;
  if (S.mode === "playing") { S.gen++; hush(); setMode("paused"); } // listening mid-lesson = interrupting
  let heard = "";
  rec = new SR();
  rec.lang = "en-US";
  rec.interimResults = true;
  rec.onresult = (e) => {
    heard = [...e.results].map((r) => r[0].transcript).join("");
    caption(`<span class="you">You:</span> ${esc(heard)}`);
    if (e.results[e.results.length - 1].isFinal && heard.trim()) interrupt(heard.trim()); // don't wait for the mic to wind down
  };
  rec.onend = () => {
    rec = null;
    $("#mic").classList.remove("on");
    if (heard.trim()) interrupt(heard.trim());
    else if (S.mode === "waiting" || S.mode === "paused") $("#status").textContent = "Didn't catch that. Click Speak, or type below.";
  };
  rec.onerror = (e) => { if (e.error === "not-allowed") $("#status").textContent = "Allow the microphone for this page to answer by voice."; };
  rec.start();
  $("#mic").classList.add("on");
  $("#status").textContent = "Listening… say your answer.";
}

// ---------- UI helpers
function setMode(mode, status = "") {
  S.mode = mode;
  document.body.dataset.mode = mode;
  $("#status").textContent = status;
  $("#play").textContent = mode === "playing" ? "Pause" : "Play";
}
const caption = (html) => ($("#caption").innerHTML = html ? `<span class="line">${html}</span>` : ""); // inline, so pencil marks follow the words
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

function dots() {
  const beats = S.lesson?.beats ?? [];
  $("#dots").innerHTML = beats.map((b, i) => b.skipped ? "" :
    `<span class="${[i < S.i ? "done" : "", i === S.i ? "now" : "", b.aside ? "aside" : "", b.predict ? "predict" : ""].join(" ")}"></span>`).join("");
  const live = beats.filter((b) => !b.skipped).length, at = beats.slice(0, S.i + 1).filter((b) => !b.skipped).length;
  $("#progress").textContent = live ? `Step ${Math.min(at, live)} of ${live}${streams.size ? "+" : ""}` : "";
}

// ---------- focus view: only the canvas, a large caption and progress, ideally full screen
function setFocus(on) {
  document.body.dataset.focus = on ? "1" : "";
  $("#focus").setAttribute("aria-pressed", String(on));
  try { localStorage.setItem("tangent.focus", on ? "1" : ""); } catch {} // remembered per browser
  if (on && !document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {}); // needs a click or key press
  if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
// Esc in full screen is handled by the browser: leaving full screen leaves focus view too.
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && document.body.dataset.focus) setFocus(false); });

/** POSTs and feeds each streamed JSON line to onLine as it arrives. */
async function stream(path, body, onLine, signal) {
  const r = await fetch(path, { ...JSON_POST, body: JSON.stringify(body), signal });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? r.statusText);
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  for (let buf = ""; ;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += value;
    for (let n; (n = buf.indexOf("\n")) >= 0; buf = buf.slice(n + 1)) {
      const line = buf.slice(0, n).trim();
      if (!line) continue;
      const o = JSON.parse(line);
      if (o.error) throw new Error(o.error);
      onLine(o);
    }
  }
}

function addBeat(lesson, at, beat) {
  lesson.beats.splice(at, 0, beat);
  if (at <= S.i + 1) prefetch(beat.say); // only what's about to play: one request every few seconds, not ten at once
  dots();
  wake();
}

function save(lesson) {
  if (!lesson?.id) return;
  const { beats, ...rest } = lesson;
  fetch(`/api/lessons/${lesson.id}`, { method: "PUT", headers: JSON_POST.headers, body: JSON.stringify({ ...rest, beats: beats.map(({ _applied, ...b }) => b) }) }).catch(() => {});
}

// ---------- lesson flow
async function teach(topic, context = "", file = null) {
  leave();
  const lesson = S.lesson = {
    id: crypto.randomUUID(), title: topic || file?.name || "New lesson", subject: "", topic: topic || file?.name || "", context,
    beats: [], questions: [], predictions: [], createdAt: new Date().toISOString(),
  };
  location.hash = `#/l/${lesson.id}`;
  show("player");
  $("#title").textContent = lesson.title;
  $("#stage").classList.remove("vanish");
  S.i = 0;
  setMode("planning", "Planning the lesson…");
  caption(`<em>${esc(lesson.title)}</em>`);
  const ac = new AbortController();
  streams.add(ac);
  play(); // starts on the first beat, while the rest are still being written
  try {
    await stream("/api/plan", { topic, context, file }, (o) => {
      if (S.lesson !== lesson) return;
      if (o.title) { lesson.title = o.title; lesson.subject = o.subject; lesson.sources = o.sources ?? []; $("#title").textContent = o.title; }
      else if (o.say) addBeat(lesson, lesson.beats.length, o);
    }, ac.signal);
    save(lesson);
  } catch (e) {
    if (ac.signal.aborted) return;
    if (!lesson.beats.length) { S.gen++; setMode("idle", `Couldn't plan that: ${e.message}`); }
  } finally {
    streams.delete(ac);
    wake();
  }
}

/** Play a stored lesson from the top: no planning call, so it starts at once. */
function start(lesson) {
  // Replies to old guesses are dropped so the prediction can be answered afresh; tangents you asked for stay.
  lesson.beats = lesson.beats.filter((b) => b.aside !== "answer");
  lesson.beats.forEach((b) => { delete b.skipped; delete b._applied; });
  lesson.questions ??= []; // the bundled demo and older saved lessons don't have these
  lesson.predictions ??= [];
  S.lesson = lesson;
  S.i = 0;
  $("#title").textContent = lesson.title;
  $("#stage").classList.remove("vanish");
  caption("");
  play();
}

async function play() {
  if (!S.lesson) return;
  const g = ++S.gen, lesson = S.lesson;
  for (;;) {
    const beat = lesson.beats[S.i];
    if (S.hold || !beat) { // waiting on Claude: a reply, or the next beat of a plan still streaming
      if (!S.hold && !streams.size) break;
      await new Promise((r) => (wake = r));
      if (g !== S.gen) return;
      continue;
    }
    if (beat.skipped) { S.i++; continue; }
    setMode("playing");
    prefetch(beat.say, beat.predict, lesson.beats[S.i + 1]?.say);
    dots();
    const anim = beat._applied ? Promise.resolve() : scene.run(beat.actions);
    beat._applied = true;
    caption(esc(beat.say));
    await Promise.all([speak(beat.say), anim]);
    if (g !== S.gen) return;
    if (beat.predict) {
      caption(`<strong>Your turn:</strong> ${esc(beat.predict)}`);
      setMode("waiting", "Your guess? Just say it, or type it below.");
      await speak(beat.predict);
      if (g === S.gen) listen(); // the page hears the answer directly; no shortcut needed
      return; // resumes when an answer arrives
    }
    S.i++;
    await sleep(350 / S.speed);
    if (g !== S.gen) return;
  }
  finish();
}

async function interrupt(text) {
  stopListening(); // VoiceOS may have answered first
  if (!S.lesson || S.mode === "idle" || S.mode === "done") return teach(text);
  if (S.mode === "planning" || S.mode === "asking") return;
  if (/^\s*(continue|go on|keep going|resume|carry on|next)\b/i.test(text)) { // not a question: just move on
    if (S.mode === "waiting") S.i++;
    return play();
  }
  const lesson = S.lesson, beat = lesson.beats[S.i], kind = S.mode === "waiting" ? "answer" : "question";
  if (!beat) return;
  hush();
  replyStream?.abort(); // a newer tangent replaces one still streaming in
  const ac = replyStream = new AbortController();
  streams.add(ac);
  let at = S.i + 1; // reply beats go in right after the current one; the lesson then carries on
  S.i = at;
  S.hold = true;
  setMode("asking", kind === "answer" ? "Checking your guess…" : "Thinking about your question…");
  caption(`<span class="you">You:</span> ${esc(text)}`);
  play();
  try {
    await stream("/api/replan", {
      kind, text, predict: beat.predict,
      title: lesson.title,
      done: lesson.beats.slice(0, at - 1).filter((b) => !b.skipped).map((b) => b.say),
      current: beat.say,
      next: lesson.beats.slice(at, at + 2).map(({ _applied, aside, skipped, ...b }) => b),
      scene: scene.snapshot(),
    }, (o) => {
      if (S.lesson !== lesson) return;
      if (o.verdict) {
        if (kind === "answer") {
          lesson.predictions.push({ q: beat.predict, a: text, verdict: o.verdict });
          dispatchEvent(new CustomEvent("tangent:verdict", { detail: o.verdict })); // the sketch theme marks it
        }
        for (let k = 0; k < (o.skip ?? 0); k++) if (lesson.beats[at + k]) lesson.beats[at + k].skipped = true;
      } else if (o.say) {
        addBeat(lesson, at++, { ...o, aside: kind });
        S.hold = false;
        wake();
      }
    }, ac.signal);
    if (kind === "question") lesson.questions.push(text);
    save(lesson);
  } catch (e) {
    if (!ac.signal.aborted) $("#status").textContent = `Couldn't answer that (${e.message}). Carrying on.`;
  } finally {
    streams.delete(ac);
    if (replyStream === ac) { replyStream = null; S.hold = false; }
    wake();
  }
}

async function finish() {
  const lesson = S.lesson;
  if (!lesson?.beats.length) return setMode("idle");
  setMode("done", "Lesson complete. It's saved in your library.");
  dots();
  const src = (lesson.sources ?? []).filter((x) => /^https?:\/\//.test(x.url)); // facts it looked up, so you can check them
  caption("<em>That's the idea.</em>" + (src.length ? `<small class="sources">Sources: ${src.map((x) => `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>`).join(" · ")}</small>` : ""));
  lesson.completed = true;
  save(lesson);
  const g = S.gen;
  await sleep(4000);
  if (g !== S.gen || S.mode !== "done") return;
  $("#stage").classList.add("vanish"); // the canvas disappears; the lesson stays in the library
  await sleep(1200);
  if (g !== S.gen || S.mode !== "done") return;
  location.hash = "#/";
}

function stop() {
  S.gen++;
  hush();
  stopListening();
  streams.forEach((ac) => ac.abort());
  streams.clear();
  replyStream = null;
  S.hold = false;
  wake();
  scene.reset();
  setMode("idle");
}

function control(action) {
  if (!S.lesson) return;
  if (action === "pause" && S.mode === "playing") { S.gen++; hush(); setMode("paused", "Paused."); }
  else if (action === "resume" && S.mode === "paused") play();
  else if (action === "replay" && S.mode !== "planning" && S.mode !== "asking") {
    S.gen++;
    hush();
    if (S.i >= S.lesson.beats.length || S.mode === "idle") { // whole lesson again
      scene.reset();
      $("#stage").classList.remove("vanish");
      S.lesson.beats.forEach((b) => (b._applied = false));
      S.i = 0;
    }
    play();
  }
  else if (action === "slower" || action === "faster") {
    S.speed = Math.min(2, Math.max(0.5, S.speed * (action === "faster" ? 1.25 : 0.8)));
    scene.speed = S.speed;
    if (playing) playing.a.playbackRate = S.speed;
    $("#speed").textContent = `${S.speed.toFixed(2)}×`;
  } else if (action === "stop") location.hash = "#/";
}

// ---------- library and routing (#/ = library, #/l/<id> = a lesson)
const SUBJECT = { math: "Maths", cs: "Computer science", history: "History", geography: "Geography", other: "Other" };
const STARTERS = [
  "Why is e^(iπ) = −1?", "What does a determinant really measure?", "Why does the chain rule work?",
  "How does binary search work?", "Why is merge sort O(n log n)?", "How does Dijkstra's algorithm find shortest paths?",
  "Why did the Silk Road matter?", "How did the Mongol Empire get so big?", "What started World War I?",
  "Why is the Nile so important to Egypt?", "Why are there deserts at 30° latitude?",
];
$("#starters").innerHTML = STARTERS.map((t) => `<button type="button" data-topic="${esc(t)}">${esc(t)}</button>`).join("");
$("#starters").onclick = (e) => { const b = e.target.closest("[data-topic]"); if (b) teach(b.dataset.topic); };
$("#filter").onclick = (e) => {
  const b = e.target.closest("[data-subject]");
  if (!b) return;
  S.filter = b.dataset.subject;
  document.querySelectorAll("#filter button").forEach((x) => x.classList.toggle("on", x === b));
  loadLibrary();
};

const show = (view) => (document.body.dataset.view = view);

async function loadLibrary() {
  let all = [];
  try { all = await (await fetch("/api/lessons")).json(); } catch {}
  const shown = all.filter((l) => !S.filter || l.subject === S.filter);
  $("#lessons").innerHTML = shown.map((l) => {
    const wrong = l.predictions.filter((p) => p.verdict !== "correct").length, q = l.questions.length;
    const when = new Date(l.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    return `<li><a href="#/l/${l.id}"><span class="tag ${esc(l.subject)}">${SUBJECT[l.subject] ?? "Other"}</span><h3>${esc(l.title)}</h3>` +
      `<small>${when} · ${l.beatCount} steps${q ? ` · ${q} tangent${q > 1 ? "s" : ""}` : ""}${wrong ? ` · ${wrong} to revisit` : ""}</small></a></li>`;
  }).join("") || `<li class="empty">${all.length ? "No lessons in this subject yet." : "Nothing yet. Every lesson you take is saved here to replay."}</li>`;
}

/** Save and close whatever lesson is open. */
function leave() {
  if (!S.lesson) return;
  if (S.lesson.beats.length) save(S.lesson);
  stop();
  S.lesson = null;
}

async function route() {
  const id = location.hash.match(/^#\/l\/([\w-]+)/)?.[1];
  if (!id) { leave(); show("library"); return loadLibrary(); }
  show("player");
  if (S.lesson?.id === id) return;
  leave();
  const r = await fetch(`/api/lessons/${id}`);
  if (!r.ok) return void (location.hash = "#/");
  start(await r.json());
}
addEventListener("hashchange", route);

// ---------- VoiceOS events (via the MCP server -> /api/voice -> SSE)
const es = new EventSource("/events");
es.onopen = () => ($("#voiceos").dataset.on = "1");
es.onerror = () => ($("#voiceos").dataset.on = "");
// A brief notice so it's visible that a command came from VoiceOS, not the page.
function voiceToast(text) {
  const t = Object.assign(document.createElement("div"), { className: "voice-toast", textContent: text });
  t.setAttribute("role", "status");
  document.body.append(t);
  setTimeout(() => t.classList.add("out"), 2600);
  setTimeout(() => t.remove(), 3200);
}
es.onmessage = (m) => {
  const ev = JSON.parse(m.data);
  voiceToast(`VoiceOS → ${ev.type === "teach" ? `teach: ${ev.topic}` : ev.type === "ask" ? `“${ev.text}”` : ev.action}`);
  if (ev.type === "teach") teach(ev.topic, ev.context);
  else if (ev.type === "ask") interrupt(ev.text);
  else if (ev.type === "control") control(ev.action);
};

// ---------- forms and keys
$("#teachForm").onsubmit = async (e) => {
  e.preventDefault();
  const f = $("#file").files[0], topic = $("#topic").value.trim();
  let file = null;
  if (f) {
    if (f.size > 20e6) return void ($("#libStatus").textContent = "That file is over 20 MB.");
    const data = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(",")[1]); fr.readAsDataURL(f); });
    file = { name: f.name, type: f.type, data };
  }
  if (!topic && !file) return void ($("#libStatus").textContent = "Type a topic or choose a file first.");
  e.target.reset();
  $("#libStatus").textContent = "";
  teach(topic, "", file);
};
$("#askForm").onsubmit = (e) => {
  e.preventDefault();
  const t = $("#ask").value.trim();
  if (t) interrupt(t), ($("#ask").value = "");
};
$("#play").onclick = () => control(S.mode === "playing" ? "pause" : S.mode === "paused" ? "resume" : "replay");
$("#mic").onclick = () => (rec ? rec.stop() : listen());
$("#slower").onclick = () => control("slower");
$("#faster").onclick = () => control("faster");
$("#focus").onclick = () => setFocus(!document.body.dataset.focus);
document.addEventListener("keydown", (e) => {
  if (e.target.closest?.("input") || document.body.dataset.view !== "player" || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.code === "Space") { e.preventDefault(); $("#play").click(); }
  else if (e.code === "KeyF") setFocus(!document.body.dataset.focus);
  else if (e.code === "Escape" && document.body.dataset.focus) setFocus(false);
});
try { if (localStorage.getItem("tangent.focus")) setFocus(true); } catch {}

// ---------- look: serif (default), mono or sketch, remembered per browser; the button shows the current one
const THEMES = ["sketch", "serif", "mono"], themeNow = () => document.documentElement.dataset.theme || "serif"; // sketch is the default (set in index.html)
const syncTheme = () => ($("#theme").textContent = `Look: ${themeNow()}`);
$("#theme").onclick = () => {
  const next = THEMES[(THEMES.indexOf(themeNow()) + 1) % THEMES.length];
  if (next === "serif") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = next;
  try { localStorage.setItem("tangent.theme", next); } catch {}
  syncTheme();
  scene.draw(); // the canvas has its own palette per look
};
syncTheme();

setMode("idle");
window.tangent = { S, scene, teach, interrupt, control }; // handy from the console
// /?demo plays a bundled lesson with no API call (offline fallback for demos).
if (new URLSearchParams(location.search).has("demo")) fetch("/demo.json").then((r) => r.json()).then((l) => { show("player"); start(l); });
else route();
