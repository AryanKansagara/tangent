# Tangent

*Point at anything. Go off on a tangent whenever you want.*

Live, interruptible 3Blue1Brown-style lessons from anything, driven by voice through VoiceOS.

Say "teach me this" while looking at an equation, paper or code. Claude plans the lesson as beats (one spoken sentence + animation each) and streams them, so the canvas starts drawing and narrating after a few seconds. Interrupt any time with a question and the answer is slotted in. Mid-lesson it asks you to predict what happens next; a wrong guess gets animated so you see where it breaks. Every lesson is saved to your library and replays instantly.

Built for maths and computer science: plots, vectors, grid transformations, arrays with pointers and swaps, code tracing, trees and graphs.

## Run

```sh
bun install
echo "ANTHROPIC_API_KEY=sk-ant-..." > .env
echo "GEMINI_API_KEY=AIza..." >> .env       # narrator: Google's Gemini voices (the ones VoiceOS uses)
# or ELEVENLABS_API_KEY=sk_... ; with neither, the browser's built-in voice is used
# optional knobs:
#   GEMINI_VOICE (default Zephyr), GEMINI_TTS_MODEL (default gemini-3.8-flash-lite-tts)
#   TTS_PROVIDER=elevenlabs to prefer ElevenLabs; ELEVENLABS_VOICE_ID, ELEVENLABS_MODEL
#   TANGENT_REPLY_MODEL (default claude-haiku-5-5; claude-opus-5-5 is more careful but ~4 s slower to answer)
#   TANGENT_SPEED=standard turns off Opus fast mode for lesson planning (fast is ~2.5x quicker at 2x price)
bun start                       # http://localhost:3141
```

`http://localhost:3141/?demo` plays a bundled lesson with no API call: an offline fallback for demos.

## Connect VoiceOS

1. With `bun start` running: VoiceOS → **Apps → Custom → Create**, paste `http://localhost:3141/mcp` into the box and press Generate. VoiceOS recognises an MCP URL and connects it directly. (VoiceOS 0.1.43 has no "Install from folder" button any more; `voiceos/` still works for versions that do.)
2. Keep `http://localhost:3141` open (the dot next to "VoiceOS" in the header turns green).
3. Hold fn and say things like:
   - "Teach me why the derivative of e to the x is itself" (or point at an equation and say "teach me this")
   - "Wait, why is that negative?" — interrupts and re-plans
   - "I think it goes to zero" — answers a prediction
   - "Pause the lesson" / "resume it" / "slower"

The tools (`teach`, `ask`, `control`, defined in `voiceos/tools.ts`) are served at `/mcp` and, for folder installs, by `voiceos/mcp.ts` over stdio. Either way they push to the open canvas.

## How it fits together

```
VoiceOS ──MCP──▶ voiceos/mcp.ts ──POST /api/voice──▶ server.ts ──SSE──▶ browser canvas
                                                       │                    │
                                            Claude (lesson.ts) ◀── /api/plan, /api/replan
```

- `lesson.ts` — prompts and the action schema; streams beats from Claude one JSON line at a time.
- `server.ts` — serves the app, stores lessons in `data/lessons/*.json` and narration audio in `data/tts/` (both git-ignored), relays VoiceOS.
- `public/scene.js` — the animation engine: objects in math coordinates, every change tweened.
- `public/app.js` — library, routing (`#/` and `#/l/<id>`), beat player, interruptions, predictions.

## Check

```sh
bun run check   # types + end-to-end VoiceOS test (MCP tool call → canvas event)
```
