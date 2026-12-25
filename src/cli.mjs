import fs from "node:fs";
import path from "node:path";
import { initSentry, Sentry } from "./sentry-init.mjs";
import { runTriageAgent } from "./agent.mjs";

function parseArgs(argv) {
  let mode = "baseline";
  let input = "sample-package.json";
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--mode" && argv[i + 1]) {
      mode = argv[++i];
    } else if (arg.startsWith("--mode=")) {
      mode = arg.slice("--mode=".length);
    } else if (arg === "--input" && argv[i + 1]) {
      input = argv[++i];
    } else if (arg.startsWith("--input=")) {
      input = arg.slice("--input=".length);
    }
  }
  return { mode, input };
}

async function main() {
  initSentry();
  const { mode, input } = parseArgs(process.argv);
  const pkgPath = path.resolve(process.cwd(), input);
  const pkgJson = JSON.parse(fs.readFileSync(pkgPath, "utf8"));

  const report = await runTriageAgent(pkgJson, { mode });

  const runsPath = path.resolve(process.cwd(), "docs/data/runs.json");
  fs.mkdirSync(path.dirname(runsPath), { recursive: true });
  let existing = {};
  if (fs.existsSync(runsPath)) {
    try {
      existing = JSON.parse(fs.readFileSync(runsPath, "utf8"));
    } catch {
      existing = {};
    }
  }
  existing[report.mode] = report;
  existing.updatedAt = new Date().toISOString();
  fs.writeFileSync(runsPath, JSON.stringify(existing, null, 2));

  await Sentry.flush(2000);
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
