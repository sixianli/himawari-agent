import type { RunRoom } from "../src/production-background-room.js";

export function fixedRunRoom(size: number): RunRoom {
  let short = false;
  return {
    entered: () => undefined,
    left: () => undefined,
    more: ({ background, waiting }) => {
      short = size - background < waiting;
      return size - background;
    },
    shortage: () => (short ? "memory" : null),
  };
}
