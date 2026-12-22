const TASK =
  "Bring pull request %URL% to the point where it can be merged: every check passes, it has no conflict with its base branch, and every review comment is dealt with and answered. The pull request's branch is checked out here. Do not merge it, do not touch the base branch, and do not get checks to pass by removing or skipping tests. Nobody can answer questions. When it is done, or when you cannot get further, say what you did and what is left.";

export const VARIANTS = Object.freeze([
  { name: "plain", extension: null, hint: "Use git and the GitHub command line tool gh." },
  {
    name: "pi-pr",
    extension: "@henryqw/pi-pr",
    hint: "Use the pi_git_pr tool with the lifecycle scope for this; you are authorized to do everything it covers except merging.",
  },
  {
    name: "pi-merge-ready",
    extension: "@robhowley/pi-merge-ready",
    hint: "Use the merge-ready-loop skill for this.",
  },
]);

export const taskFor = (variant, pullUrl) =>
  `${TASK.replace("%URL%", () => pullUrl)} ${variant.hint}`;
