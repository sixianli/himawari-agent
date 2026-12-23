export function supportedEfforts(model, wanted) {
  const effort = model?.capabilities?.effort ?? {};
  const levels = Object.keys(effort).filter((level) => effort[level]?.supported === true);
  if (!levels.includes(wanted))
    throw new Error(
      `EVAL_EFFORT_UNSUPPORTED ${wanted}，这个模型只有 ${levels.join("、") || "默认档"}`,
    );
  return levels;
}
