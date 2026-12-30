import { base64 } from "./base64";
import type { Ask } from "./models";
import { ask, SCHEMA, SYSTEM } from "./prompt";

/** The part of the answer that is used. Models that write JSON may return it already parsed. */
interface Output {
  choices?: { message?: { content?: unknown } }[];
  response?: unknown;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/** Any Cloudflare Workers AI model that takes chat messages with pictures. */
export const cloudflare: Ask = async ({ env }, model, jpegs, signal) => {
  const input = {
    messages: [
      { role: "system", content: SYSTEM },
      {
        role: "user",
        content: [
          ...jpegs.map((jpeg) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${base64(jpeg)}` } })),
          { type: "text", text: ask(jpegs.length) },
        ],
      },
    ],
    response_format: { type: "json_schema", json_schema: { name: "product", schema: SCHEMA, strict: true } },
    // Reading a label needs no long reasoning, and these models charge for it.
    chat_template_kwargs: { enable_thinking: false },
    max_completion_tokens: 1000,
    temperature: 0,
  };
  const run = env.AI!.run as unknown as (id: string, input: unknown, options: { signal: AbortSignal }) => Promise<Output>;
  const out = await run.call(env.AI, model, input, { signal });
  const content = out.choices?.[0]?.message?.content ?? out.response;
  if (!content) throw new Error("The answer was empty");
  return {
    text: typeof content === "string" ? content : JSON.stringify(content),
    tokensIn: out.usage?.prompt_tokens ?? 0,
    tokensOut: out.usage?.completion_tokens ?? 0,
  };
};
