import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export function workerExits(directory, root = process.cwd()) {
  if (!existsSync(directory)) return [];
  const exits = [];
  for (const name of readdirSync(directory)
    .filter((entry) => entry.endsWith(".log"))
    .sort()) {
    const open = new Set();
    let code = null;
    for (const line of readFileSync(path.join(directory, name), "utf8").split("\n")) {
      const [kind, ...rest] = line.split(" ");
      const value = rest.join(" ");
      if (kind === "start") open.add(value);
      else if (kind === "done") open.delete(value);
      else if (kind === "exit") code = value;
    }
    for (const file of open)
      exits.push({
        file: path.relative(root, file).split(path.sep).join("/"),
        exit: code ?? "none",
      });
  }
  return exits;
}
