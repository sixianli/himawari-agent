import { describe, expect, it } from "vitest";

const { browserConfig } = (await import(
  new URL("../computer-image/project-tools/project-browser.mjs", import.meta.url).href
)) as {
  readonly browserConfig: (environment: Readonly<Record<string, string>>) => {
    readonly browser: { readonly launchOptions: object };
  };
};

const launched = (environment: Readonly<Record<string, string>>) =>
  browserConfig(environment).browser.launchOptions;

describe("项目电脑里的浏览器", () => {
  it("[ADR-0366] 带着这台电脑的账号走出口，看自己起的程序不绕出去", () => {
    expect(
      launched({
        HTTPS_PROXY: "http://line%2D1:p%40ss@egress.internal:3128",
        HTTP_PROXY: "http://other:1",
        HIMAWARI_BROWSER_EXECUTABLE: "/opt/browser/chrome",
      }),
    ).toMatchObject({
      headless: true,
      executablePath: "/opt/browser/chrome",
      proxy: {
        server: "http://egress.internal:3128",
        username: "line-1",
        password: "p@ss",
        bypass: "localhost,127.0.0.1,::1",
      },
    });
  });

  it("[ADR-0366] 反向：没有出口地址就不写代理", () => {
    expect(launched({})).not.toHaveProperty("proxy");
  });
});
