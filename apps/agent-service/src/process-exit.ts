import { writeServiceDiagnostic } from "@himawari-agent/platform-node";

export function exitAfterStop(
  target: Pick<NodeJS.Process, "exit" | "getActiveResourcesInfo">,
  output: NodeJS.WritableStream,
  code: number,
): void {
  const counts = new Map<string, number>();
  for (const name of target.getActiveResourcesInfo()) counts.set(name, (counts.get(name) ?? 0) + 1);
  if (counts.size > 0) {
    try {
      writeServiceDiagnostic(output, {
        component: "agent-service",
        event: "service.exit_with_live_resources",
        resources: [...counts].map(([name, count]) => `${name}:${count}`).sort(),
      });
    } catch {}
  }
  target.exit(code);
}
