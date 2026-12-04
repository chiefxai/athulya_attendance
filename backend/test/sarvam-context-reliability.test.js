"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeIndianMobile } = require("../src/domain/attendance/phone-number");
const { PostgresRepository } = require("../src/infrastructure/database/postgres-repository");

test("normalizes Indian mobile trunk prefix without accepting invalid numbers", () => {
  for (const input of ["6000000001", "06000000001", "916000000001", "+916000000001", "0 60000 00001"]) {
    assert.equal(normalizeIndianMobile(input), "+916000000001");
  }
  for (const input of ["+06000000001", "006000000001", "05000000001", "0600000000", "user@example.com", "1234567890", "a".repeat(64)]) {
    assert.equal(normalizeIndianMobile(input), null);
  }
});

test("context lookup does not choose among multiple active attempts", async () => {
  const repository = new PostgresRepository({
    connect: async () => assert.fail("Context lookup should use pool.query"),
    query: async (sql, params) => {
      assert.match(sql, /LIMIT 2/);
      assert.deepEqual(params, ["+916000000001"]);
      return { rows: [{ attempt_id: "one" }, { attempt_id: "two" }] };
    },
  });
  assert.equal(await repository.getSarvamCallContextForPhone("+916000000001"), null);
});
