import { EgressTrafficLog } from "../src/user-computer/egress-traffic.ts";

export async function trafficLogClosedAfterTest(
  file: string,
  cleanups: (() => Promise<unknown>)[] | (() => Promise<unknown> | unknown)[],
): Promise<EgressTrafficLog> {
  const log = await EgressTrafficLog.open(file);
  cleanups.push(() => log.close());
  return log;
}
