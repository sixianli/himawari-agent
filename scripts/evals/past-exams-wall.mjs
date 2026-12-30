import { registerHooks } from "node:module";

const WALLED = new URL("./past-exams-wall.ts", import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    return specifier === "./github-egress.ts" &&
      context.parentURL?.endsWith("/user-computer/reviewed-egress.ts")
      ? { url: WALLED, shortCircuit: true }
      : next(specifier, context);
  },
});
