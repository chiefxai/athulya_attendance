"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { sarvamWebhook } = require("../src/functions/sarvam-webhook");

for (const path of ["/webhook/%ZZ/token", "/webhook/id/%E0%A4%A", "/webhook/id/token"]) {
  test("rejects invalid callback path: " + path, async () => {
    let status;
    let body;
    const req = { method: "POST", path, get: () => undefined };
    const res = {
      status(code) { status = code; return this; },
      json(value) { body = value; return this; },
    };
    await sarvamWebhook(req, res);
    assert.equal(status, 404);
    assert.deepEqual(body, { error: "Not found" });
  });
}
