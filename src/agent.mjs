import crypto from "node:crypto";
import { Sentry } from "./sentry-init.mjs";
import {
  fetchNpmMeta,
  parsePackageDependencies,
  pruneOsvResponse,
  queryOsv,
} from "./tools.mjs";
import { DEFAULT_MODEL_ID, runLocalInference } from "./llm.mjs";

export async function runTriageAgent(pkgJson, options = {}) {
  const mode = options.mode === "optimized" ? "optimized" : "baseline";
  const conversationId = options.conversationId || `triage-${mode}-${crypto.randomUUID().slice(0, 8)}`;
  const modelId = options.modelId || DEFAULT_MODEL_ID;
  const inferFn = options.inferFn || runLocalInference;
  const osvFn = options.queryOsvFn || queryOsv;
  const npmFn = options.fetchNpmMetaFn || fetchNpmMeta;

  const deps = parsePackageDependencies(pkgJson);
  const runStart = Date.now();
  const traceSpans = [];
  const findings = [];
  const errors = [];
  const cache = new Map();

  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let toolCalls = 0;
  let cacheHits = 0;

  async function recordToolSpan(toolName, args, fn) {
    const startOffset = Date.now() - runStart;
    return Sentry.startSpan(
      {
        op: "gen_ai.execute_tool",
        name: `execute_tool ${toolName}`,
        attributes: {
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.conversation.id": conversationId,
          "gen_ai.tool.name": toolName,
          "gen_ai.tool.call.arguments": JSON.stringify(args),
        },
      },
      async (span) => {
        toolCalls += 1;
        try {
          const output = await fn();
          const outJson = JSON.stringify(output);
          span?.setAttribute("gen_ai.tool.output", outJson.slice(0, 2000));
          traceSpans.push({
            op: "gen_ai.execute_tool",
            name: `execute_tool ${toolName}`,
            startMs: startOffset,
            durationMs: Math.max(1, Date.now() - runStart - startOffset),
            status: "ok",
            attributes: {
              "gen_ai.tool.name": toolName,
              "gen_ai.tool.call.arguments": args,
              outputBytes: outJson.length,
            },
          });
          return output;
        } catch (err) {
          span?.setStatus({ code: 2, message: "internal_error" });
          Sentry.captureException(err);
          traceSpans.push({
            op: "gen_ai.execute_tool",
            name: `execute_tool ${toolName}`,
            startMs: startOffset,
            durationMs: Math.max(1, Date.now() - runStart - startOffset),
            status: "error",
            attributes: {
              "gen_ai.tool.name": toolName,
              "gen_ai.tool.call.arguments": args,
              error: err instanceof Error ? err.message : String(err),
            },
          });
          throw err;
        }
      }
    );
  }

  async function recordChatSpan(pkgLabel, prompt) {
    const startOffset = Date.now() - runStart;
    return Sentry.startSpan(
      {
        op: "gen_ai.chat",
        name: `chat ${modelId}`,
        attributes: {
          "gen_ai.operation.name": "chat",
          "gen_ai.conversation.id": conversationId,
          "gen_ai.request.model": modelId,
          "gen_ai.request.messages": JSON.stringify([{ role: "user", content: prompt.slice(0, 4000) }]),
        },
      },
      async (span) => {
        const res = await inferFn(prompt, { modelId });
        totalInputTokens += res.inputTokens;
        totalOutputTokens += res.outputTokens;
        span?.setAttributes({
          "gen_ai.response.model": res.model,
          "gen_ai.usage.input_tokens": res.inputTokens,
          "gen_ai.usage.output_tokens": res.outputTokens,
          "gen_ai.usage.total_tokens": res.totalTokens,
          "gen_ai.response.completions": JSON.stringify([{ role: "assistant", content: res.completion }]),
        });
        traceSpans.push({
          op: "gen_ai.chat",
          name: `chat ${modelId} (${pkgLabel})`,
          startMs: startOffset,
          durationMs: Math.max(1, Date.now() - runStart - startOffset),
          status: "ok",
          attributes: {
            "gen_ai.request.model": res.model,
            "gen_ai.usage.input_tokens": res.inputTokens,
            "gen_ai.usage.output_tokens": res.outputTokens,
            "gen_ai.usage.total_tokens": res.totalTokens,
          },
        });
        return res;
      }
    );
  }

  await Sentry.startSpan(
    {
      op: "gen_ai.invoke_agent",
      name: "invoke_agent SentinelTriage",
      attributes: {
        "gen_ai.operation.name": "invoke_agent",
        "gen_ai.agent.name": "SentinelTriage",
        "gen_ai.conversation.id": conversationId,
        "triage.mode": mode,
        "triage.package_count": deps.length,
      },
    },
    async () => {
      for (const dep of deps) {
        const key = `${dep.name}@${dep.version}`;

        if (mode === "optimized" && (!dep.name.trim() || !dep.version.trim())) {
          findings.push({
            package: dep.name || "unknown",
            version: dep.version || "missing",
            status: "skipped_invalid_version",
            vulnCount: 0,
          });
          continue;
        }

        if (mode === "optimized" && cache.has(key)) {
          cacheHits += 1;
          findings.push({ ...cache.get(key), cached: true });
          continue;
        }

        try {
          const rawOsv = await recordToolSpan("query_osv", { pkg: dep.name, version: dep.version }, () =>
            osvFn(dep.name, dep.version)
          );
          const npmMeta = await recordToolSpan("fetch_npm_meta", { pkg: dep.name }, () =>
            npmFn(dep.name)
          );

          const osvPayload = mode === "optimized" ? pruneOsvResponse(rawOsv) : rawOsv;
          const prompt =
            mode === "optimized"
              ? `Triage ${dep.name}@${dep.version} (latest ${npmMeta.latestVersion}): ${JSON.stringify(osvPayload)}. Output risk level and upgrade advice.`
              : `Security triage for npm package ${dep.name}@${dep.version}. Registry metadata: ${JSON.stringify(npmMeta)}. Full OSV vulnerability payload: ${JSON.stringify(osvPayload)}. Summarize risks.`;

          const llmRes = await recordChatSpan(key, prompt);
          const entry = {
            package: dep.name,
            version: dep.version,
            latestVersion: npmMeta.latestVersion,
            vulnCount: Array.isArray(rawOsv?.vulns) ? rawOsv.vulns.length : 0,
            summary: llmRes.completion,
            status: "triaged",
          };
          findings.push(entry);
          if (mode === "optimized") {
            cache.set(key, entry);
          }
        } catch (err) {
          errors.push({
            package: dep.name || "unknown",
            version: dep.version || "",
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
  );

  const durationMs = Math.max(1, Date.now() - runStart);
  const totalTokens = totalInputTokens + totalOutputTokens;

  return {
    mode,
    conversationId,
    modelId,
    timestamp: new Date().toISOString(),
    durationMs,
    packagesChecked: deps.length,
    toolCalls,
    cacheHits,
    errorCount: errors.length,
    tokens: {
      input: totalInputTokens,
      output: totalOutputTokens,
      total: totalTokens,
    },
    findings,
    errors,
    spans: traceSpans,
  };
}
