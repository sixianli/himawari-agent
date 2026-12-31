export const spentCostMicros = (account: string) =>
  `${account}.spent_cost_micros + CASE ${account}.status WHEN 'reconcile_required' THEN ${account}.reserved_cost_micros ELSE 0 END`;
