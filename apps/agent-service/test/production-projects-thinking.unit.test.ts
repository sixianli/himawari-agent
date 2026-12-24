import type {
  AgentRuntimePort,
  RuntimeEvent,
  RuntimeRequest,
} from "@himawari-agent/application/runtime-port";
import { expect, it } from "vitest";
import { ProductionProjects, type ProductionProjectsOptions } from "../src/production-projects.js";

async function levelsAskedOf(
  model: { reasoning: boolean; thinkingLevelMap?: Record<string, string | null> },
  thinkingLevel?: RuntimeRequest["thinkingLevel"],
) {
  const asked: (string | undefined)[] = [];
  const remote: AgentRuntimePort = {
    cancel: async () => undefined,
    async *run(request) {
      asked.push(request.thinkingLevel);
      yield { type: "runtime.model_started", runId: request.runId } as RuntimeEvent;
    },
  };
  const projects = new ProductionProjects({
    ownerId: "owner",
    agentId: "agent",
    store: { readLine: async () => ({ threadId: "line" }) },
    models: { resolve: async () => ({ model }) },
  } as unknown as ProductionProjectsOptions);
  const request = {
    runId: "run",
    threadId: "line",
    modelRef: "model",
    ...(thinkingLevel ? { thinkingLevel } : {}),
  } as RuntimeRequest;
  for await (const _ of projects.runtime(remote, remote).run(request));
  return asked;
}

it("starts a project at the lowest level the model has when nobody chose one", async () => {
  expect(
    await levelsAskedOf({ reasoning: true, thinkingLevelMap: { off: null, minimal: null } }),
  ).toEqual(["low"]);
  expect(await levelsAskedOf({ reasoning: true })).toEqual(["off"]);
});

it("keeps the level the owner chose for a project", async () => {
  expect(
    await levelsAskedOf({ reasoning: true, thinkingLevelMap: { off: null } }, "medium"),
  ).toEqual(["medium"]);
});
