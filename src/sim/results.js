// Result export helpers shared by the CLI and the browser UI.

export const RECORD_COLUMNS = [
  ['phase', ''], ['step', ''], ['iteration', ''], ['time', 's'], ['converged', ''],
  ['gaugePressure', 'Pa'], ['volume', 'm^3'], ['indenterDisplacement', 'm'], ['indenterForce', 'N'],
  ['appliedForce', 'N'], ['supportReaction', 'N'], ['maxVonMises', 'Pa'], ['maxPrincipalStrain', ''],
  ['wrinkledFraction', ''], ['slackFraction', ''], ['residual', ''], ['imbalance', ''],
];

export function recordsToCSV(records) {
  const head = RECORD_COLUMNS.map(([k, u]) => (u ? `${k} (${u})` : k)).join(',');
  const rows = records.map((r) => RECORD_COLUMNS.map(([k]) => r[k]).join(','));
  return [head, ...rows].join('\n') + '\n';
}

export function buildResults(sim) {
  return {
    generated: new Date().toISOString(),
    config: sim.config,
    model: sim.info(),
    analytic: sim.analytic,
    message: sim.message,
    records: sim.records,
  };
}
