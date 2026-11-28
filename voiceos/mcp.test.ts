// End-to-end check of the VoiceOS path: MCP tool call -> mcp.ts -> server -> canvas event stream.
import { test, expect, afterAll } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const PORT = "3199";
const server = Bun.spawn(["bun", "server.ts"], { cwd: `${import.meta.dir}/..`, env: { ...process.env, PORT }, stdout: "ignore" });
afterAll(() => server.kill());
await Bun.sleep(400);

const client = new Client({ name: "voiceos-test", version: "0" });
await client.connect(new StdioClientTransport({
  command: "bun", args: ["mcp.ts"], cwd: import.meta.dir,
  env: { ...process.env, TANGENT_URL: `http://localhost:${PORT}` } as Record<string, string>,
}));

test("manifest tools match the MCP server", async () => {
  const manifest = await Bun.file(`${import.meta.dir}/voiceos.integration.json`).json();
  const served = (await client.listTools()).tools.map((t) => t.name).sort();
  expect(served).toEqual(manifest.tools.map((t: any) => t.name).sort());
});

test("tool call without an open canvas tells the user what to do", async () => {
  const r: any = await client.callTool({ name: "teach", arguments: { topic: "x" } });
  expect(r.isError).toBe(true);
  expect(r.content[0].text).toContain("Open http://localhost:3141");
});

test("the /mcp URL VoiceOS connects to serves the same tools and reaches the canvas", async () => {
  const http = new Client({ name: "voiceos-url-test", version: "0" });
  await http.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${PORT}/mcp`)));
  expect((await http.listTools()).tools.map((t) => t.name).sort()).toEqual(["ask", "control", "teach"]);
  const noCanvas: any = await http.callTool({ name: "control", arguments: { action: "pause" } });
  expect(noCanvas.isError).toBe(true);

  const res = await fetch(`http://localhost:${PORT}/events`);
  const reader = res.body!.getReader();
  await reader.read(); // ": open"
  const ok: any = await http.callTool({ name: "ask", arguments: { text: "why?" } });
  expect(ok.isError).toBeFalsy();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('"type":"ask"');
  reader.cancel();
  await http.close();
});

test("teach, ask and control reach the canvas", async () => {
  const res = await fetch(`http://localhost:${PORT}/events`);
  const reader = res.body!.getReader();
  const got: any[] = [];
  const reading = (async () => {
    let buf = "";
    while (got.length < 3) {
      buf += new TextDecoder().decode((await reader.read()).value);
      for (const m of buf.matchAll(/^data: (.*)$/gm)) got.push(JSON.parse(m[1]));
      buf = buf.slice(buf.lastIndexOf("\n\n") + 2);
    }
  })();
  const teach: any = await client.callTool({ name: "teach", arguments: { topic: "eigenvectors", context: "A v = \\lambda v" } });
  expect(JSON.parse(teach.content[0].text)._voiceos_glance.blocks[0].type).toBe("header");
  await client.callTool({ name: "ask", arguments: { text: "why does it not rotate?" } });
  await client.callTool({ name: "control", arguments: { action: "pause" } });
  await reading;
  expect(got).toEqual([
    { type: "teach", topic: "eigenvectors", context: "A v = \\lambda v" },
    { type: "ask", text: "why does it not rotate?" },
    { type: "control", action: "pause" },
  ]);
  reader.cancel();
});
