// 模型注册，接入 Gateway。
import {
  createModels,
  createProvider,
  envApiKeyAuth,
  type Model,
} from "@earendil-works/pi-ai";
import {
  openAICompletionsApi,
} from "@earendil-works/pi-ai/api/openai-completions.lazy";

export const gatewayModel: Model<"openai-completions"> = {
  id: "general",
  name: "General (llm-gateway)",
  provider: "llm-gateway",
  api: "openai-completions",
  baseUrl: process.env.GATEWAY_BASE_URL
    ?? "http://127.0.0.1:8090/v1",
  reasoning: false,
  input: ["text"],
  cost: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  },
  contextWindow: 128_000,
  maxTokens: 4096,
};

// The SDK requires a nonempty auth value even when the local dev gateway has auth disabled.
// An actual key always wins; never send a placeholder to remote providers.
if (!process.env.GATEWAY_API_KEY?.trim() && gatewayModel.baseUrl === "http://127.0.0.1:8090/v1") {
  process.env.GATEWAY_API_KEY = "local-sdk-no-auth";
}

const provider = createProvider({
  id: "llm-gateway",
  name: "llm-gateway",
  baseUrl: gatewayModel.baseUrl,
  auth: {
    apiKey: envApiKeyAuth(
      "Gateway API key",
      ["GATEWAY_API_KEY"],
    ),
  },
  models: [gatewayModel],
  api: openAICompletionsApi(),
});

export const models = createModels();
models.setProvider(provider);