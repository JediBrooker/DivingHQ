// The public medal table is an aggregate. Only individual results carry
// a name, event pseudonym or points.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { medalTable } = require("../lib/medal-table");

test("ties share gold and skip silver, with points breaking tied medal counts", () => {
  const standings = [
    { country_code: "A", rank: "1", total: "85.50", full_name: "Hidden" },
    { country_code: "B", rank: "1", total: "85.50" },
    { country_code: "C", rank: "3", total: "82.20" },
    { country_code: "B", rank: "4", total: "79.80" },
  ];
  assert.deepEqual(medalTable(standings, []), [
    { code: "B", gold: 1, silver: 0, bronze: 0 },
    { code: "A", gold: 1, silver: 0, bronze: 0 },
    { code: "C", gold: 0, silver: 0, bronze: 1 },
  ]);
});

test("a hidden medal joins the same group without disclosing unrelated hidden affiliations", () => {
  const standings = ["A", "B", "B", "C", "D"].map((country_code, i) => ({
    country_code, rank: i + 1, total: 100 - i,
  }));
  const published = standings.map((row, i) => i === 1 || i === 3 ? { country_code: null } : row);
  assert.deepEqual(medalTable(standings, published), [
    { code: "A", gold: 1, silver: 0, bronze: 0 },
    { code: "B", gold: 0, silver: 1, bronze: 1 },
    { code: "D", gold: 0, silver: 0, bronze: 0 },
  ]);
  assert.deepEqual(medalTable([], []), []);
});
