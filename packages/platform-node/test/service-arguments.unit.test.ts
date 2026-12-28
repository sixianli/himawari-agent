import { describe, expect, it } from "vitest";
import { parseServiceArguments } from "../src/service-runtime.js";

const config = ["--config", "/etc/himawari/config.json"];
const production = ["--profile", "production"];

describe("service arguments", () => {
  it("reads the configuration path and the production profile", () => {
    expect(parseServiceArguments([...config, ...production])).toEqual({
      configurationPath: "/etc/himawari/config.json",
      profile: "production",
    });
  });

  it.each([
    [[...production]],
    [[...config]],
    [[...config, ...production, "--unknown", "value"]],
    [[...config, ...production, "--worker-token-file", "/var/lib/himawari/token.json"]],
    [[...config, ...config, ...production]],
    [[...config, "--profile"]],
  ])("refuses %j", (given) => {
    expect(() => parseServiceArguments(given)).toThrow("SERVICE_ARGUMENT_INVALID");
  });

  it("refuses any profile but production", () => {
    expect(() => parseServiceArguments([...config, "--profile", "development"])).toThrow(
      "SERVICE_PROFILE_FORBIDDEN",
    );
  });
});
