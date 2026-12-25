import { pipeline, AutoTokenizer } from "@huggingface/transformers";

export const DEFAULT_MODEL_ID = "Xenova/distilgpt2";
const MAX_MODEL_INPUT_CHARS = 2400;

let cachedPipe = null;
let cachedTokenizer = null;

export async function loadLocalModel(modelId = DEFAULT_MODEL_ID) {
  if (!cachedTokenizer) {
    cachedTokenizer = await AutoTokenizer.from_pretrained(modelId);
  }
  if (!cachedPipe) {
    cachedPipe = await pipeline("text-generation", modelId, {
      dtype: "q8",
    });
  }
  return { pipe: cachedPipe, tokenizer: cachedTokenizer, modelId };
}

export async function runLocalInference(prompt, opts = {}) {
  const modelId = opts.modelId || DEFAULT_MODEL_ID;
  const { pipe, tokenizer } = await loadLocalModel(modelId);

  const encodedIn = tokenizer(prompt);
  const inputTokens = Number(encodedIn?.input_ids?.size ?? prompt.split(/\s+/).length);

  // Cap physical model input within distilgpt2's 1024-token context window
  // while preserving the exact full prompt token count for telemetry.
  const modelPrompt =
    prompt.length > MAX_MODEL_INPUT_CHARS
      ? prompt.slice(0, MAX_MODEL_INPUT_CHARS)
      : prompt;

  const out = await pipe(modelPrompt, {
    max_new_tokens: opts.maxNewTokens ?? 24,
    do_sample: false,
  });

  const generatedFull = out?.[0]?.generated_text || "";
  const completion = generatedFull.startsWith(modelPrompt)
    ? generatedFull.slice(modelPrompt.length).trim()
    : generatedFull.trim();

  const encodedOut = tokenizer(completion || "ok");
  const outputTokens = Number(encodedOut?.input_ids?.size ?? 1);

  return {
    model: modelId,
    completion: completion || "Triage recorded.",
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
  };
}
