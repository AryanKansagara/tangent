# Tangent - CANTutor Hackathon

<div align="center">
  <br />
  <img width="180" alt="Tangent logo: a line touching a circle and heading off" src="assets/logo.svg" />
  <h3><em>Point at anything. Go off on a tangent whenever you want.</em></h3>
  <a href="https://www.youtube.com/watch?v=wHohSrjJxdU">
    <img src="https://img.shields.io/badge/▶️_Watch_Demo_Video-FF0000?style=for-the-badge&logo=youtube&logoColor=white" alt="Demo Video"/>
  </a>
</div>

<p align="center">
Tangent turns anything you are looking at into a live, narrated, 3Blue1Brown-style lesson, driven entirely by your voice through VoiceOS. Say "teach me this" at an equation, a paper or a piece of code, and a canvas starts drawing and talking within seconds. Interrupt it with a question at any point and it answers on the same drawing, then picks the lesson back up.
</p>

---

## The Problem

The best explanations are visual and animated, but they are videos: fixed, one pace, one path. The moment you think "wait, why is that negative?", the video keeps going. Chat assistants answer the question, but with a wall of text, and you have to stop what you are doing, switch windows and type.

So learners are left choosing between an explanation that shows but cannot listen, and one that listens but cannot show.

Tangent is both. It draws the idea as it explains it, it stops when you speak, and the tangent you go off on becomes part of the lesson.

---

## What It Does

- **Voice from anywhere.** VoiceOS hears "teach me Dijkstra's algorithm" in any app and calls Tangent's MCP tools. No typing, no window switching.
- **Lessons that start in seconds.** Claude plans the lesson as beats (one spoken sentence plus one animation) and streams them, so the canvas starts drawing while the rest is still being written.
- **Interrupt any time.** Ask a question mid-lesson and the answer is animated on the drawing already on screen, then the lesson continues.
- **It makes you predict.** Mid-lesson it stops and asks what happens next. A wrong guess is animated so you see exactly where it breaks, and it is remembered for later lessons.
- **Start from a file.** Drop in a PDF, a screenshot or code and the lesson is built from it.
- **A library that replays instantly.** Every lesson and its narration is saved, so replays cost no API calls and no waiting.
- **Four subjects, one canvas.**

| Subject | What it can draw |
|---------|------------------|
| Maths | Plots, shaded areas, vectors, grid transformations, typeset equations |
| Computer science | Arrays with pointers and swaps, code tracing, trees and graphs |
| Geography | A world map that pans and zooms, shaded countries, cities, routes that draw themselves |
| History | A timeline with a moving "now" marker and borders as they stood that year, fact-checked with web search and sourced |

- **Three looks.** Sketch (paper and pencil marks that draw themselves, the default), serif and mono, plus a full-screen focus view.

---

## How It Works

```mermaid
flowchart LR
    subgraph voice [Voice]
        USER[You, speaking]
        VOICEOS[VoiceOS]
        USER --> VOICEOS
    end

    subgraph server [Tangent server · Bun]
        MCP[MCP tools<br/>teach · ask · control]
        RELAY[Event relay]
        PLAN[Lesson planner]
        TTS[Narration + cache]
        STORE[(Lesson library)]
        MCP --> RELAY
    end

    subgraph models [Models]
        OPUS[Claude Opus 5.5<br/>lesson plans]
        HAIKU[Claude Haiku 5.5<br/>interruption replies]
        GEMINI[Gemini TTS<br/>narrator voices]
    end

    subgraph browser [Browser canvas]
        PLAYER[Beat player]
        SCENE[Animation engine]
        PLAYER --> SCENE
    end

    VOICEOS -->|MCP| MCP
    RELAY -->|SSE| PLAYER
    PLAYER -->|plan / replan| PLAN
    PLAN --> OPUS
    PLAN --> HAIKU
    PLAN -->|beats, one JSON line at a time| PLAYER
    PLAYER --> TTS --> GEMINI
    PLAYER --> STORE
```

### Lesson Pipeline

A lesson is a list of **beats**. Each beat is one sentence of narration and a handful of drawing actions (`plot`, `vector`, `array`, `node`, `route`, `timeline`, ...). Claude Opus 5.5 writes the plan as one JSON line per beat, and the server forwards each line the moment it arrives. The browser plays beat one while beat five is still being generated, which is why a lesson begins in seconds rather than after the whole plan is done.

For history and geography the planner may run up to two web searches to check dates, places and numbers, and lists its sources at the end of the lesson.

### Interruptions

When you speak mid-lesson, VoiceOS calls the `ask` tool. The canvas pauses, sends the question along with the lesson so far and what is currently drawn, and gets back a short set of beats that act on the existing objects. Replies use Claude Haiku 5.5 with thinking off, because the learner is waiting: an answer lands in about a second. The original lesson then resumes.

### Predictions

Some beats are questions. The lesson stops and waits for a spoken or typed guess. The reply marks the answer, animates the reasoning, and records wrong guesses so later lessons can come back to them.

### VoiceOS Integration

Tangent exposes three MCP tools, defined once in `voiceos/tools.ts`:

| Tool | Triggered by | Effect |
|------|--------------|--------|
| `teach` | "Teach me why the derivative of e to the x is itself" | Starts a new lesson, with whatever you are pointing at as context |
| `ask` | "Wait, why is that negative?" / "I think it goes to zero" | Interrupts with a question, or answers a prediction |
| `control` | "Pause the lesson" / "resume" / "slower" / "faster" | Playback control |

They are served over HTTP at `/mcp` and over stdio by `voiceos/mcp.ts`. Either way the tool call is pushed to the open canvas as a server-sent event. Since the canvas narrates itself, each tool tells VoiceOS to keep its own spoken reply to a couple of words so the two voices never talk over each other.

### Narration

Each beat's sentence is spoken in a Gemini voice (the same family VoiceOS uses), with ElevenLabs and the browser's built-in voice as fallbacks. Audio is cached on disk by text and voice, so replays are free. Multiple Gemini keys are rotated, and a key that runs out of quota is rested until it recovers.

---

## System Architecture

```mermaid
flowchart TB
    subgraph client [Browser · no framework, no build step]
        APP[app.js<br/>library, routing, beat player,<br/>interruptions, predictions]
        SCENE[scene.js<br/>animation engine]
        MARKS[marks.js<br/>pencil marks]
        APP --> SCENE --> MARKS
    end

    subgraph server [server.ts · Bun]
        HTTP[Static files + REST]
        SSE["/events · SSE"]
        MCPH["/mcp · MCP over HTTP"]
        LESSON[lesson.ts<br/>prompts + action schema]
    end

    subgraph voiceos [voiceos/]
        TOOLS[tools.ts]
        STDIO[mcp.ts · stdio]
    end

    subgraph external [External APIs]
        CLAUDE[Anthropic API]
        GEM[Gemini TTS]
        ELEVEN[ElevenLabs]
    end

    subgraph data [data/ · git-ignored]
        LESSONS[(lessons/*.json)]
        AUDIO[(tts/)]
        BORDERS[(borders/)]
    end

    APP <-->|REST + SSE| HTTP
    SSE --> APP
    MCPH --> TOOLS
    STDIO --> TOOLS
    STDIO -->|POST /api/voice| HTTP
    HTTP --> LESSON --> CLAUDE
    HTTP --> GEM
    HTTP --> ELEVEN
    HTTP --> LESSONS
    HTTP --> AUDIO
    HTTP --> BORDERS
```

### Frontend

Plain JavaScript modules served as-is: no framework, no bundler. `scene.js` is the animation engine. Objects live in maths coordinates, and every change (positions, matrices, pointers, plots, map views, timeline years) is tweened rather than snapped, so an `update` action always glides. Equations are typeset with KaTeX, plots are evaluated with mathjs, maps are projected with d3-geo, and the sketch look draws its strokes with rough-notation.

### Backend

A single Bun server. It serves the app, streams lesson plans, proxies and caches narration, stores lessons as JSON files, and relays VoiceOS tool calls to the canvas over SSE. `lesson.ts` holds the prompts and the zod schema for drawing actions, so anything the model emits is validated before it reaches the canvas.

### Data

Everything is flat files under `data/`: lessons as JSON, narration as audio keyed by a hash of text and voice, and historical borders downloaded on first use. There is no database to set up.

---

## Tech Stack

| Layer | Technology | Purpose |
|-------|------------|---------|
| Voice | VoiceOS | Speech in from any app, tool calls out |
| Integration | Model Context Protocol SDK | `teach` / `ask` / `control` tools over HTTP and stdio |
| Runtime | Bun, TypeScript | Server, tests, no build step |
| Lesson planning | Claude Opus 5.5 (fast mode) | Streams lessons beat by beat |
| Interruption replies | Claude Haiku 5.5 | About one second to an answer |
| Fact checking | Anthropic web search tool | Dates, places and numbers for history and geography |
| Narration | Gemini TTS, ElevenLabs, Web Speech | Narrator voices with fallbacks |
| Validation | zod | Schema for every drawing action |
| Maths | KaTeX, mathjs | Typesetting and plot evaluation |
| Maps | d3, topojson-client, world-atlas | Projection, today's borders |
| Historical borders | historical-basemaps | Borders as they stood in a given year |
| Sketch look | rough-notation | Hand-drawn strokes |
| Realtime | Server-sent events | Voice commands and streamed beats to the canvas |

---

## API Design

| Endpoint | Purpose |
|----------|---------|
| `POST /mcp` | MCP over HTTP: what VoiceOS connects to |
| `POST /api/voice` | Tool calls from the stdio MCP server |
| `GET /events` | SSE stream that pushes voice commands to the open canvas |
| `POST /api/plan` | Plan a lesson from a topic, context or file; streams beats |
| `POST /api/replan` | Answer an interruption or prediction; streams beats |
| `GET /api/tts` | Narrate a sentence in a chosen voice (cached) |
| `GET /api/voices` | Available narrator voices |
| `GET /api/lessons` | The lesson library |
| `GET /api/borders` | World borders for a given year |

---

## Project Structure

```
tangent/
├── server.ts            # Bun server: app, lesson streaming, narration, library, VoiceOS relay
├── lesson.ts            # Prompts and the drawing-action schema; streams beats from Claude
├── assets/logo.svg
├── public/
│   ├── index.html
│   ├── app.js           # Library, routing, beat player, interruptions, predictions
│   ├── scene.js         # Animation engine
│   ├── marks.js         # Pencil marks for the sketch look
│   ├── style.css        # Base (serif) look
│   ├── sketch.css       # Sketch look (default)
│   ├── mono.css         # Mono look
│   └── demo.json        # Bundled lesson for offline demos
└── voiceos/
    ├── tools.ts         # The three MCP tools, shared by both transports
    ├── mcp.ts           # stdio MCP server
    ├── mcp.test.ts      # End-to-end test: MCP tool call → canvas event
    └── voiceos.integration.json
```

---

## Getting Started

**Prerequisites:**

- [Bun](https://bun.sh)
- Anthropic API key
- Gemini API key (optional, for narrator voices; ElevenLabs also works, and with neither the browser's built-in voice is used)
- VoiceOS (optional; the app also works by typing)

**Quick Start:**

```sh
bun install
echo "ANTHROPIC_API_KEY=sk-ant-..." > .env
echo "GEMINI_API_KEY=AIza..." >> .env
bun start                       # http://localhost:3141
```

`http://localhost:3141/?demo` plays a bundled lesson with no API call.

**Connect VoiceOS:**

1. With `bun start` running, open VoiceOS → **Apps → Custom → Create**, paste `http://localhost:3141/mcp` and press Generate.
2. Keep `http://localhost:3141` open in one tab. The dot next to "VoiceOS" in the header turns green.
3. Hold fn and say "teach me why the derivative of e to the x is itself".

**Optional settings (`.env`):**

| Variable | Default | Effect |
|----------|---------|--------|
| `GEMINI_VOICE` | `Zephyr` | Narrator voice |
| `GEMINI_API_KEYS` | | Extra comma-separated keys, used in rotation |
| `GEMINI_TTS_MODEL` | `gemini-3.8-flash-lite-tts` | Speech model |
| `TTS_PROVIDER` | | `elevenlabs` to prefer ElevenLabs (`ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL`) |
| `TANGENT_REPLY_MODEL` | `claude-haiku-5-5` | Model for interruption replies |
| `TANGENT_SPEED` | fast | `standard` turns off Opus fast mode |
| `TANGENT_WEB_SEARCH` | on | `off` skips fact lookups for a faster start |

The look can also be set with `?theme=sketch`, `?theme=serif` or `?theme=mono`.

---

## Engineering Practices

- **One definition per thing.** The MCP tools are defined once and served over two transports; the action schema is defined once and used for both the prompt and validation.
- **Validated model output.** Every drawing action is checked against a zod schema before it reaches the canvas.
- **Degrades gracefully.** Narration falls back from Gemini to ElevenLabs to the browser voice; fast mode falls back to standard speed; `?demo` works with no network at all.
- **Tested end to end.** `bun run check` runs the type checker and a test that makes a real MCP tool call and asserts the event arrives at the canvas.
- **Small on purpose.** About 1,700 lines, no framework, no build step, no database.

---

## Acknowledgements

Historical borders come from [historical-basemaps](https://github.com/aourednik/historical-basemaps) (GPL-3.0). They are downloaded on first use into `data/borders` and are not part of this repo. Today's borders are Natural Earth via `world-atlas`.

---

## Team

Built for the Can Tutor Hackathon by:
- Aryan Kansagara
- [Ritu Raj Sharma](https://github.com/Ritu-Raj-Sharma)
- Fares Islam

---

## License

MIT License - see [LICENSE](LICENSE) for details.
