import test from "node:test";
import assert from "node:assert/strict";
import { parsePackageDependencies, pruneOsvResponse, queryOsv } from "../src/tools.mjs";
import { runTriageAgent } from "../src/agent.mjs";

const SAMPLE_PKG = {
  dependencies: {
    lodash: "4.17.20",
    axios: "0.21.1",
  },
  extraChecks: [
    { name: "lodash", version: "4.17.20" },
    { name: "left-pad", version: "" },
  ],
};

function makeFakeOsv() {
  return {
    vulns: [
      {
        id: "GHSA-35jh-r3h4-6jhm",
        summary: "Command Injection in lodash",
        details: "A".repeat(1200),
        database_specific: { severity: "HIGH" },
        affected: [{ ranges: [{ events: [{ introduced: "0" }, { fixed: "4.17.21" }] }] }],
      },
    ],
  };
}

test("parsePackageDependencies preserves dependencies and extraChecks", () => {
  const deps = parsePackageDependencies(SAMPLE_PKG);
  assert.equal(deps.length, 4);
  assert.deepEqual(deps[2], { name: "lodash", version: "4.17.20" });
  assert.deepEqual(deps[3], { name: "left-pad", version: "" });
});

test("pruneOsvResponse compacts large OSV payloads to id, severity, and fixedIn", () => {
  const pruned = pruneOsvResponse(makeFakeOsv());
  assert.equal(pruned.vulnCount, 1);
  assert.deepEqual(pruned.vulns, [
    { id: "GHSA-35jh-r3h4-6jhm", severity: "HIGH", fixedIn: "4.17.21" },
  ]);
});

test("queryOsv rejects missing version", async () => {
  await assert.rejects(() => queryOsv("left-pad", ""), /Missing or malformed version/);
});

test("optimized mode caches duplicate packages, prunes payloads, and avoids baseline error", async () => {
  let osvCalls = 0;
  const mockOsv = async (pkg, ver) => {
    if (!ver) throw new Error("Missing version");
    osvCalls += 1;
    return makeFakeOsv();
  };
  const mockNpm = async (pkg) => ({ name: pkg, latestVersion: "9.9.9", license: "MIT" });
  const mockInfer = async (prompt) => ({
    model: "Xenova/distilgpt2",
    completion: "Upgrade recommended.",
    inputTokens: Math.ceil(prompt.length / 4),
    outputTokens: 4,
    totalTokens: Math.ceil(prompt.length / 4) + 4,
  });

  const baseline = await runTriageAgent(SAMPLE_PKG, {
    mode: "baseline",
    queryOsvFn: mockOsv,
    fetchNpmMetaFn: mockNpm,
    inferFn: mockInfer,
  });

  const baselineCalls = osvCalls;
  osvCalls = 0;

  const optimized = await runTriageAgent(SAMPLE_PKG, {
    mode: "optimized",
    queryOsvFn: mockOsv,
    fetchNpmMetaFn: mockNpm,
    inferFn: mockInfer,
  });

  assert.equal(baseline.errorCount, 1);
  assert.equal(baseline.cacheHits, 0);
  assert.equal(baselineCalls, 3);

  assert.equal(optimized.errorCount, 0);
  assert.equal(optimized.cacheHits, 1);
  assert.equal(osvCalls, 2);
  assert.ok(optimized.tokens.total < baseline.tokens.total);
});
