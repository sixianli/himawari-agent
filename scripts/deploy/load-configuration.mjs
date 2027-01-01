import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const [release, file] = process.argv.slice(2);
const { JsonFileConfigurationPort } = await import(
  pathToFileURL(
    path.join(
      release,
      "lib/himawari-agent/node_modules/@himawari-agent/platform-node/dist/index.js",
    ),
  )
);
await new JsonFileConfigurationPort(file).load();
