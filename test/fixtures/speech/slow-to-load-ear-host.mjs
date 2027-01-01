const LOADS_FOR_MS = 1_500;

Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, LOADS_FOR_MS);
await import("../../../packages/platform-node/src/speech/speech-ear-host.ts");
