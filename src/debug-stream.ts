import { models, gatewayModel } from "./model.js";

const stream = models.streamSimple(
  gatewayModel,
  { messages: [{ role: "user", content: "say hi", timestamp: Date.now() }], tools: [] } as any,
  { maxTokens: 64 } as any,
);
for await (const ev of stream as any) {
  console.log("event:", ev.type, JSON.stringify(ev).slice(0, 600));
}
