// A masked standing loses its representation code. Count from the entry
// snapshots on the ranked rows, keeping the association off the public row.
function medalTable(standings, publicStandings) {
  const visibleCodes = new Set(publicStandings.map((row) => row.country_code));
  const groups = new Map();
  for (const { country_code: code, rank, total } of standings) {
    if (!code) continue;
    // PostgreSQL returns RANK() as a bigint string. It already accounts
    // for ties and counts each pair or team as one result.
    const place = Number(rank);
    if (!groups.has(code)) {
      groups.set(code, { code, gold: 0, silver: 0, bronze: 0, points: 0 });
    }
    const row = groups.get(code);
    if (place === 1) row.gold++;
    if (place === 2) row.silver++;
    if (place === 3) row.bronze++;
    row.points += Math.round(Number(total) * 100);
  }

  return [...groups.values()]
    // Never reveal a hidden affiliation just to show a row of zeroes.
    .filter((r) => r.gold || r.silver || r.bronze || visibleCodes.has(r.code))
    .sort((a, b) => b.gold - a.gold || b.silver - a.silver || b.bronze - a.bronze ||
      b.points - a.points || a.code.localeCompare(b.code))
    .map(({ code, gold, silver, bronze }) => ({ code, gold, silver, bronze }));
}

module.exports = { medalTable };
