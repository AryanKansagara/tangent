// Stdio MCP server for VoiceOS folder installs. Tools forward to the Tangent server, which pushes them to the canvas.
// (VoiceOS can also connect straight to http://localhost:3141/mcp, which skips this process.)
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { tangentServer, NO_CANVAS } from "./tools";

const BASE = process.env.TANGENT_URL ?? "http://localhost:3141";

const server = tangentServer(async (event) => {
  let res: Response;
  try {
    res = await fetch(`${BASE}/api/voice`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(event),
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error("Tangent isn't running. Start it with `bun start` in the project folder.");
  }
  if (res.status === 409) throw new Error(NO_CANVAS);
  if (!res.ok) throw new Error(`Tangent returned ${res.status}.`);
});

await server.connect(new StdioServerTransport());
