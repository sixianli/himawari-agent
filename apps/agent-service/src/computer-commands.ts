export interface ComputerCommands {
  readonly available: readonly string[];
  readonly unavailable: readonly string[];
}

export const COMPUTER_COMMAND_CANDIDATES: readonly string[] = [
  "bash",
  "node",
  "rg",
  "fd",
  "awk",
  "sed",
  "grep",
  "egrep",
  "find",
  "xargs",
  "sort",
  "uniq",
  "cut",
  "tr",
  "head",
  "tail",
  "wc",
  "diff",
  "patch",
  "tee",
  "base64",
  "sha256sum",
  "which",
  "file",
  "column",
  "xxd",
  "tar",
  "gzip",
  "zip",
  "unzip",
  "jq",
  "git",
  "make",
  "python",
  "python3",
  "perl",
  "pandoc",
  "convert",
  "vi",
  "nano",
];

const READ_LIMIT_MS = 120_000;

export function createComputerCommands(options: {
  readonly read: (candidates: readonly string[], deadlineAt: string) => Promise<ComputerCommands>;
  readonly onFailed: (error: unknown) => void;
}): () => ComputerCommands | undefined {
  let known: ComputerCommands | undefined;
  let reading = false;
  const start = () => {
    if (known || reading) return;
    reading = true;
    void options
      .read(COMPUTER_COMMAND_CANDIDATES, new Date(Date.now() + READ_LIMIT_MS).toISOString())
      .then((commands) => {
        known = commands;
      }, options.onFailed)
      .finally(() => {
        reading = false;
      });
  };
  start();
  return () => {
    start();
    return known;
  };
}
