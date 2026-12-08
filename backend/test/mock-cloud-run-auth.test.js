"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { mockCloudRunAudience, mockCloudRunRequestOptions } = require("../src/infrastructure/integrations/mock-cloud-run-auth");
const env = { ENVIRONMENT: "dev", MOCK_PLATFORM_CLOUD_RUN_AUTH: "true", MOCK_PLATFORM_UPSTREAM_URL: "https://mock-example.run.app" };
test("Dev mock receives an audience-bound token and retains the API key", async () => {
  const result = await mockCloudRunRequestOptions("https://mock-example.run.app/api/caremanager/clients", { headers: { "x-api-key": "fixture" } }, {
    env, metadataFetch: async (url, options) => {
      assert.equal(url.searchParams.get("audience"), env.MOCK_PLATFORM_UPSTREAM_URL);
      assert.equal(options.headers["Metadata-Flavor"], "Google");
      return { ok: true, text: async () => "aaa.bbb.ccc" };
    }
  });
  assert.equal(result.headers["X-Serverless-Authorization"], "Bearer aaa.bbb.ccc");
  assert.equal(result.headers["x-api-key"], "fixture");
  assert.equal(result.redirect, "error");
});
test("Never request or send identity tokens for live hosts, local mocks, or prod", async () => {
  const options = { headers: { "x-api-key": "fixture" } };
  const metadataFetch = async () => { throw new Error("must not fetch"); };
  for (const [url, config] of [
    ["https://homecare.athulyaliving.net/api", env],
    ["https://mock-example.run.app.evil.example/api", env],
    ["http://localhost:4000/api", {}],
    ["https://mock-example.run.app/api", { ...env, ENVIRONMENT: "prod" }],
  ]) assert.equal(await mockCloudRunRequestOptions(url, options, { env: config, metadataFetch }), options);
});
test("Reject invalid cloud origins and metadata failure", async () => {
  assert.throws(() => mockCloudRunAudience({ ...env, MOCK_PLATFORM_UPSTREAM_URL: "https://mock-example.run.app/path" }));
  await assert.rejects(mockCloudRunRequestOptions("https://mock-example.run.app/api", {}, { env, metadataFetch: async () => ({ ok: false }) }), /authenticate/);
});

test("QA mock receives the same origin-bound identity protection as Dev", async () => {
  assert.equal(mockCloudRunAudience({ ...env, ENVIRONMENT: "qa" }), env.MOCK_PLATFORM_UPSTREAM_URL);
  assert.equal(mockCloudRunAudience({ ...env, ENVIRONMENT: "prod" }), null);
});
