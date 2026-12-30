import Anthropic from "@anthropic-ai/sdk";
import { base64 } from "./base64";
import type { Ask } from "./models";
import { ask, SCHEMA, SYSTEM } from "./prompt";

/** Claude, through Anthropic's API. Needs an API key; a claude.ai subscription can't be used by an app. */
export const claude: Ask = async (ai, model, jpegs, signal) => {
  // The next model in line, or the 5-minute job, is the second try.
  const client = new Anthropic({ apiKey: ai.keys.Claude, maxRetries: 0 });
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
            ...jpegs.map((jpeg) => (
              { type: "image", source: { type: "base64", media_type: "image/jpeg", data: base64(jpeg) } } as const
            )),
            { type: "text", text: ask(jpegs.length) },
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

/** What a person has to fix before their key works, or null if that isn't why Claude failed. */
export function claudeKeyProblem(e: unknown): string | null {
  if (!(e instanceof Anthropic.APIError)) return null;
  if (e.status === 402 || /credit balance/i.test(e.message)) return "Your Anthropic account is out of credits.";
  if (e.status === 401 || e.status === 403) return "Anthropic didn't accept this key.";
  return null;
}

/** Asks Anthropic whether a key works, without spending anything. Says what is wrong, if anything. */
export async function checkClaudeKey(key: string): Promise<string | null> {
  try {
    await new Anthropic({ apiKey: key, maxRetries: 1, timeout: 10_000 }).models.list({ limit: 1 });
    return null;
  } catch (e) {
    return claudeKeyProblem(e) ?? "Anthropic isn't answering, so the key couldn't be checked. Try again in a minute.";
  }
}
