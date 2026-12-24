// AS15-Rank-01 • no runtime dependencies, local scoring only.
// Inputs are aligned to a single market close and the same eligible universe.
function percentiles(rows, key) {
  const order = rows.map((row, i) => i).sort((a, b) => rows[a][key] - rows[b][key]);
  const result = Array(rows.length);
  for (let i = 0; i < order.length;) {
    let end = i + 1;
    while (end < order.length && rows[order[i]][key] === rows[order[end]][key]) ++end;
    // Work in doubled ranks to avoid floating point noise when breaking ties.
    for (let j = i; j < end; ++j) result[order[j]] = i + end;
    i = end;
  }
  return result;
}

export function rankBlend(rows) {
  if (!Array.isArray(rows)) throw new TypeError('EXPECTED_ROWS');
  const seen = new Set();
  const asOf = rows[0]?.day;
  for (const row of rows) {
    if (!row || typeof row.ticker !== 'string' || !/^[A-Z][A-Z0-9.-]{0,11}$/.test(row.ticker) ||
        seen.has(row.ticker) || !Number.isFinite(row.ridge) || !Number.isFinite(row.momentum) ||
        row.day !== asOf) throw new TypeError('INVALID_SNAPSHOT');
    seen.add(row.ticker);
  }
  const ridge = percentiles(rows, 'ridge'), momentum = percentiles(rows, 'momentum');
  const output = rows.map((row, i) => {
    const ridgePct = 50 * ridge[i] / rows.length;
    const momentumPct = 50 * momentum[i] / rows.length;
    const blendPct = 25 * (ridge[i] + momentum[i]) / rows.length;
    const eligible = row.ridge > 0 && row.momentum > 0;
    return {...row, ridgePct, momentumPct, blendPct, eligible, score: eligible ? blendPct : 0, rank:null};
  });
  output.filter(r => r.eligible)
    .sort((a,b) => b.score - a.score || a.ticker.localeCompare(b.ticker, 'en'))
    .forEach((row, i) => { row.rank = i + 1; });
  return output;
}
