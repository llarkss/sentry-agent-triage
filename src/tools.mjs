export function parsePackageDependencies(pkgJson) {
  const list = [];
  const deps = pkgJson?.dependencies || {};
  for (const [name, version] of Object.entries(deps)) {
    list.push({ name, version: String(version ?? "") });
  }
  if (Array.isArray(pkgJson?.extraChecks)) {
    for (const item of pkgJson.extraChecks) {
      list.push({
        name: String(item?.name ?? ""),
        version: String(item?.version ?? ""),
      });
    }
  }
  return list;
}

export function pruneOsvResponse(raw) {
  const vulns = Array.isArray(raw?.vulns) ? raw.vulns : [];
  return {
    vulnCount: vulns.length,
    vulns: vulns.slice(0, 5).map((v) => {
      const severity =
        v?.database_specific?.severity ||
        v?.severity?.[0]?.type ||
        "UNKNOWN";
      let fixedIn = null;
      for (const aff of v?.affected || []) {
        for (const range of aff?.ranges || []) {
          for (const ev of range?.events || []) {
            if (ev?.fixed) {
              fixedIn = ev.fixed;
              break;
            }
          }
          if (fixedIn) break;
        }
        if (fixedIn) break;
      }
      return {
        id: v?.id || "UNKNOWN",
        severity,
        fixedIn,
      };
    }),
  };
}

export async function queryOsv(pkg, version, fetchImpl = fetch) {
  if (!pkg || !version || !version.trim()) {
    throw new Error(`Missing or malformed version for package "${pkg || "unknown"}"`);
  }

  const res = await fetchImpl("https://api.osv.dev/v1/query", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      package: { name: pkg, ecosystem: "npm" },
      version,
    }),
  });

  if (!res.ok) {
    throw new Error(`OSV API error ${res.status} for ${pkg}@${version}`);
  }
  return res.json();
}

export async function fetchNpmMeta(pkg, fetchImpl = fetch) {
  if (!pkg || !pkg.trim()) {
    throw new Error("Missing package name for npm registry lookup");
  }

  const res = await fetchImpl(
    `https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`
  );
  if (!res.ok) {
    throw new Error(`npm registry error ${res.status} for ${pkg}`);
  }
  const data = await res.json();
  return {
    name: data?.name || pkg,
    latestVersion: data?.version || "unknown",
    license: typeof data?.license === "string" ? data.license : "UNKNOWN",
  };
}
