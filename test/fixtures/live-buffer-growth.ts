import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

export async function peakLiveBufferGrowth(operation: () => Promise<unknown>): Promise<number> {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;
  const liveBuffers = () => {
    collect();
    return process.memoryUsage().arrayBuffers;
  };
  const baseline = liveBuffers();
  let peak = baseline;
  const sampler = setInterval(() => {
    peak = Math.max(peak, liveBuffers());
  }, 2);
  try {
    await operation();
  } finally {
    clearInterval(sampler);
  }
  return Math.max(peak, liveBuffers()) - baseline;
}
