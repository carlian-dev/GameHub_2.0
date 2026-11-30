const { URL } = require("node:url");

const input = process.argv.find((arg) => arg.startsWith("--url="))
  ?.slice("--url=".length)
  || process.env.SSL_CHECK_URL;

if (!input) {
  console.error("Usage: npm run verify:ssl -- --url=https://example.com");
  process.exit(2);
}

let host;
try {
  const parsed = new URL(input);
  if (parsed.protocol !== "https:") throw new Error("URL must use https");
  if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "::1") {
    throw new Error("localhost cannot be assessed by public SSL Labs");
  }
  host = parsed.hostname;
} catch (error) {
  console.error(`NOT PASSED: ${error.message}`);
  process.exit(2);
}

async function analyze(startNew) {
  const params = new URLSearchParams({
    host,
    publish: "off",
    all: "done",
    fromCache: "off",
    maxAge: "24",
    startNew: startNew ? "on" : "off",
  });
  const response = await fetch(`https://api.ssllabs.com/api/v3/analyze?${params}`);
  if (!response.ok) throw new Error(`SSL Labs returned HTTP ${response.status}`);
  return response.json();
}

function summarize(result) {
  if (result.status !== "READY") return null;
  const endpoints = result.endpoints || [];
  if (!endpoints.length) return null;

  const passing = endpoints.every((endpoint) => {
    const grade = endpoint.grade;
    const isTrusted = endpoint.details?.trustworthy === true;
    return ["A+", "A", "A-"].includes(grade) && isTrusted !== false;
  });

  return {
    passing,
    host: result.host,
    endpoints: endpoints.map((endpoint) => ({
      ipAddress: endpoint.ipAddress,
      grade: endpoint.grade || "unknown",
      hasWarnings: Boolean(endpoint.hasWarnings),
    })),
  };
}

(async () => {
  try {
    let result = await analyze(true);
    while (result.status === "IN_PROGRESS" || result.status === "DNS") {
      await new Promise((resolve) => setTimeout(resolve, 10000));
      result = await analyze(false);
    }

    const summary = summarize(result);
    if (!summary) {
      console.log(`NOT PASSED: SSL Labs did not return a complete READY report (${result.status || "unknown"}).`);
      process.exit(1);
    }

    console.log(JSON.stringify(summary, null, 2));
    process.exit(summary.passing ? 0 : 1);
  } catch (error) {
    console.error(`NOT PASSED: ${error.message}`);
    process.exit(1);
  }
})();
