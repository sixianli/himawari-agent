import { registerHooks } from "node:module";
import { load, resolve } from "./ts-load-hook.mjs";

registerHooks({ load, resolve });
