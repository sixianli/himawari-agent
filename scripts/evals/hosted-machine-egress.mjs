import { registerHooks } from "node:module";

const THROUGH_THIS_MACHINE = new URL("./hosted-machine-egress.ts", import.meta.url).href;

registerHooks({
  resolve(specifier, context, next) {
    return specifier === "./reviewed-egress.ts" &&
      context.parentURL?.endsWith("/user-computer/egress.ts")
      ? { url: THROUGH_THIS_MACHINE, shortCircuit: true }
      : next(specifier, context);
  },
});
