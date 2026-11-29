export async function load({ dimensions }) {
  return {
    tokenize: (text) => [...text].map((character) => character.codePointAt(0) ?? 0),
    async run(ids) {
      if (String.fromCodePoint(...ids) === "exit") process.exit(1);
      const busyMs = Number(String.fromCodePoint(...ids).replace(/\D/gu, "")) || 0;
      const until = Date.now() + busyMs;
      while (Date.now() < until);
      return new Float32Array(dimensions).fill(1);
    },
    async close() {},
  };
}
