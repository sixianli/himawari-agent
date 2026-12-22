import { createHash } from "node:crypto";

const ADDRESSES_PER_LINE = 16;
const LINES_PER_POOL = 65_536 / ADDRESSES_PER_LINE;

export interface ProjectSubnet {
  readonly subnet: string;
  readonly gateway: string;
}

export function* projectSubnets(pool: string, key: string): Generator<ProjectSubnet> {
  const [first, second] = pool.split(".");
  const start = createHash("sha256").update(key).digest().readUInt32BE(0) % LINES_PER_POOL;
  for (let step = 0; step < LINES_PER_POOL; step++) {
    const address = ((start + step) % LINES_PER_POOL) * ADDRESSES_PER_LINE;
    const at = (offset: number) => `${first}.${second}.${address >> 8}.${(address & 255) + offset}`;
    yield { subnet: `${at(0)}/28`, gateway: at(1) };
  }
}
