import Anthropic from "@anthropic-ai/sdk";
import { base64 } from "./base64";
import type { Ask } from "./models";
import { ASK, SCHEMA, SYSTEM } from "./prompt";

/** Claude, through Anthropic's API. Needs an API key; a claude.ai subscription can't be used by an app. */
export const claude: Ask = async (env, model, jpeg, signal) => {
  // The next model in line, or the 5-minute job, is the second try.
  const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 0 });
  const message = await client.messages.create(
    {
      model,
      max_tokens: 4000,
      system: SYSTEM,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: base64(jpeg) } },
            { type: "text", text: ASK },
          ],
        },
      ],
    },
    { signal },
  );
  if (message.stop_reason !== "end_turn") throw new Error(`Claude stopped early: ${message.stop_reason}`);
  return {
    text: message.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
    tokensIn: message.usage.input_tokens,
    tokensOut: message.usage.output_tokens,
  };
};
