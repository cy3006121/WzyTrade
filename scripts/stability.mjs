// A full fit and exactly one omission per historical year. These scores are
// changes in direction under refitting, not independent probabilities.
export function stability(scores, years) {
  if (!Number.isInteger(years) || years<3 || scores.length!==years+1 ||
      !scores.every(Number.isFinite)) throw Error("MISSING_YEAR_OR_SCORE");
  const [base,...retrained]=scores;
  const votes=retrained.filter(x=>x>0).length;
  const retained=base>0 && votes===years;
  return {retained, score:retained?base:0, votes,years};
}
