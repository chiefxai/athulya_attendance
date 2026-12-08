"use strict";

// Only the exact configured Dev/QA mock origin may receive a Google identity
// token. Local Compose keeps its existing API-key-only transport.
function mockCloudRunAudience(env = process.env) {
  if (!["dev", "qa"].includes(env.ENVIRONMENT) || env.MOCK_PLATFORM_CLOUD_RUN_AUTH !== "true") return null;
  const url = new URL(env.MOCK_PLATFORM_UPSTREAM_URL || "");
  if (url.protocol !== "https:" || !url.hostname.endsWith(".run.app") ||
      url.username || url.password || url.port || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Invalid mock Cloud Run origin");
  }
  return url.origin;
}

async function mockCloudRunRequestOptions(target, options = {}, { env = process.env, metadataFetch = globalThis.fetch } = {}) {
  const audience = mockCloudRunAudience(env);
  if (!audience || new URL(target).origin !== audience) return options;
  const endpoint = new URL("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity");
  endpoint.searchParams.set("audience", audience);
  const response = await metadataFetch(endpoint, {
    headers: { "Metadata-Flavor": "Google" },
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error("Could not authenticate to the mock Cloud Run service");
  const token = (await response.text()).trim();
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error("Invalid mock Cloud Run identity token");
  return {
    ...options,
    redirect: "error",
    headers: { ...options.headers, "X-Serverless-Authorization": `Bearer ${token}` },
  };
}

module.exports = { mockCloudRunAudience, mockCloudRunRequestOptions };
