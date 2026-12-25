import { EgressTrafficLog } from "../../src/user-computer/egress-traffic.ts";

export async function trafficLogClosedBy(
  cleanups: { push(cleanup: () => Promise<void>): unknown },
  file: string,
): Promise<EgressTrafficLog> {
  const log = await EgressTrafficLog.open(file);
  cleanups.push(() => log.close());
  return log;
}
