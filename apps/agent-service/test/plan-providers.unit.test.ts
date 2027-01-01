import { expect, it } from "vitest";
import { PlanProviders } from "../src/plan-providers.js";

function reading(answers: (() => unknown)[]) {
  const failures: unknown[] = [];
  let now = Date.parse("2026-12-31T14:00:00.000Z");
  let asked = 0;
  const providers = new PlanProviders({
    usage: async () => answers[Math.min(asked++, answers.length - 1)]?.(),
    now: () => new Date(now).toISOString(),
    onFailure: (error) => failures.push(error),
  });
  return {
    providers,
    failures,
    asked: () => asked,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

const plan = (provider: string) => ({
  data: [{ provider, windows: [{ name: "Month", used: 1 }] }],
});
const unreadable = () => {
  throw new Error("unreadable");
};

it("covers a provider that reports a plan and a route group, not one that is billed per token", async () => {
  const { providers } = reading([() => plan("in-a-plan")]);
  await providers.refresh();
  expect(["in-a-plan", null, "per-token"].map((one) => providers.covers(one))).toEqual([
    true,
    true,
    false,
  ]);
});

it("REVERSE: a later reading that fails keeps what was known", async () => {
  const { providers, failures } = reading([() => plan("in-a-plan"), unreadable]);
  await providers.refresh();
  await providers.refresh();
  expect(failures).toHaveLength(1);
  expect(providers.covers("in-a-plan")).toBe(true);
});

it("REVERSE: while no reading has worked nothing is covered, and it reads again after a minute", async () => {
  const { providers, asked, pass } = reading([unreadable, () => plan("in-a-plan")]);
  await providers.refresh();
  expect(providers.covers("in-a-plan")).toBe(false);
  expect(asked()).toBe(1);
  pass(60_000);
  expect(providers.covers("in-a-plan")).toBe(false);
  await Promise.resolve();
  await Promise.resolve();
  expect(asked()).toBe(2);
  expect(providers.covers("in-a-plan")).toBe(true);
});

it("covers every provider when the gateway cannot tell plans apart", async () => {
  const { providers } = reading([() => undefined]);
  await providers.refresh();
  expect(providers.covers("anything")).toBe(true);
});
