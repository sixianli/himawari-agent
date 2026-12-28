import { describe, expect, it } from "vitest";
import { parseServiceArguments } from "../src/service-runtime.js";

const config = ["--config", "/etc/himawari/config.json"];
const production = ["--profile", "production"];
const token = ["--worker-token-file", "/var/lib/himawari/worker-token.json"];

describe("service arguments", () => {
  it("[ADR 0411] starts without a worker token, and still starts when an older supervisor passes one", () => {
    const expected = { configurationPath: "/etc/himawari/config.json", profile: "production" };
    expect(parseServiceArguments([...config, ...production])).toEqual(expected);
    expect(parseServiceArguments([...config, ...token, ...production])).toEqual(expected);
  });

  it.each([
    [[...production]],
    [[...config]],
    [[...config, ...production, "--unknown", "value"]],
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
