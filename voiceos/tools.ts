// Tangent's voice tools, shared by the stdio server (mcp.ts) and the HTTP endpoint (/mcp in server.ts).
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import manifest from "./voiceos.integration.json";

export type Send = (event: object) => Promise<void>;
const describe = (name: string) => manifest.tools.find((t) => t.name === name)!.description;

// VoiceOS shows `_voiceos_glance` as a notch card and hides it from the model. The model speaks a reply
// from the rest, which would talk over the lesson's own narration, so it's told to keep it to a word or two.
const reply = (data: object, trailing: string) => ({
  content: [{ type: "text" as const, text: JSON.stringify({
    ...data,
    spoken_reply: "The Tangent canvas is narrating this itself. Reply with at most two words, e.g. \"On it.\", and nothing else.",
    _voiceos_glance: { blocks: [{ type: "header", title: "Tangent", icon: "sparkle", trailing }] },
  }) }],
});

export function tangentServer(send: Send) {
  const server = new McpServer({ name: "Tangent", version: manifest.version });

  server.registerTool("teach", {
    description: describe("teach"),
    inputSchema: {
      topic: z.string().describe("The concept to teach"),
      context: z.string().optional().describe("Verbatim text, equation (LaTeX) or description of what the user is pointing at on screen"),
    },
  }, async ({ topic, context }) => {
    await send({ type: "teach", topic, context: context ?? "" });
    return reply({ status: "Lesson is being built on the Tangent canvas; it will narrate itself.", topic }, "Building lesson");
  });

  server.registerTool("ask", {
    description: describe("ask"),
    inputSchema: { text: z.string().describe("The user's question or answer, verbatim") },
  }, async ({ text }) => {
    await send({ type: "ask", text });
    return reply({ status: "The lesson paused and is answering on the canvas." }, "Answering");
  });

  server.registerTool("control", {
    description: describe("control"),
    inputSchema: { action: z.enum(["pause", "resume", "replay", "slower", "faster", "stop"]) },
  }, async ({ action }) => {
    await send({ type: "control", action });
    return reply({ status: `Lesson: ${action}` }, action);
  });

  return server;
}

export const NO_CANVAS = "Open http://localhost:3141 in your browser first, then ask again.";
