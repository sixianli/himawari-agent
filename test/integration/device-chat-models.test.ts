import { createRunId } from "@himawari-agent/domain";
import { afterEach, describe, expect, it } from "vitest";
import {
  agentId,
  createThread,
  harness,
  ownerId,
  pairAndConfirm,
  removeDeviceHarnessDirectories,
  send,
  signedRequest,
} from "../fixtures/device-api-harness.ts";

afterEach(removeDeviceHarnessDirectories);

const LISTED = [
  {
    ref: "magpie-main",
    name: "himawari-main",
    provider: "magpie",
    thinkingLevels: ["off", "low", "medium", "high"],
    automatic: true,
  },
  {
    ref: "deepseek-flash",
    name: "DeepSeek V4.1 Flash",
    provider: "magpie",
    thinkingLevels: ["off", "high"],
    price: { input: 0.1, output: 0.4 },
    priceTier: "low" as const,
  },
  {
    ref: "public-only",
    name: "Public only",
    provider: "magpie",
    thinkingLevels: ["off"],
  },
];

const RAISABLE: Record<string, readonly string[]> = { "magpie-main": ["low", "medium"] };

const MODELS = {
  primaryRef: "magpie-main",
  catalog: LISTED.map((model) => ({
    ...model,
    raisableThinkingLevels: RAISABLE[model.ref] ?? [],
  })),
};

type H = Awaited<ReturnType<typeof harness>>;
type Client = Awaited<ReturnType<typeof pairAndConfirm>>;

async function config(h: H, client: Client) {
  const response = await send(
    h,
    signedRequest(h, client, { method: "GET", path: "/api/device/v1/config" }),
  );
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as Record<string, unknown>;
}

async function say(h: H, client: Client, threadId: string, messageId: string, revision: number) {
  const response = await send(
    h,
    signedRequest(h, client, {
      method: "POST",
      path: "/api/device/v1/messages",
      body: JSON.stringify({ messageId, threadId, expectedRevision: revision, text: "你好" }),
    }),
  );
  expect(response.statusCode, response.body).toBe(200);
  const detail = await send(
    h,
    signedRequest(h, client, { method: "GET", path: `/api/device/v1/threads/${threadId}` }),
  );
  const runs = (detail.json() as { payload: { runs: { runId: string }[] } }).payload.runs;
  const runId = runs.at(-1)?.runId;
  expect(runId).toBeTruthy();
  const source = await h.repository
    .runExecutionSource(ownerId, agentId)
    .read(createRunId(runId as string));
  return source?.modelSelection ?? null;
}

async function choose(h: H, modelRef: string | null, thinkingLevel: string | null) {
  const store = h.repository.ownerPreferences();
  const current = await store.read({ ownerId, agentId });
  await store.write({
    ownerId,
    agentId,
    name: current.name,
    locale: current.locale,
    accent: current.accent,
    theme: current.theme,
    modelRef,
    thinkingLevel: thinkingLevel as never,
    expectedRevision: current.revision,
    now: new Date().toISOString(),
  });
}

describe("[MODELS] the model the owner picks on the phone", () => {
  it("[I-129] lists every chat model the server has, whatever data it was once limited to, in /config", async () => {
    const h = await harness({ chatModels: MODELS });
    const client = await pairAndConfirm(h);
    expect((await config(h, client))["chatModels"]).toEqual({
      defaultRef: "magpie-main",
      options: LISTED,
    });
    await h.repository.close();
  });

  describe("[I-261219-ejql] the App already on the phone and the Mac, which reads the list from /config", () => {
    const listedRefs = async (h: H, client: Client) =>
      ((await config(h, client))["chatModels"] as { options: { ref: string }[] }).options.map(
        ({ ref }) => ref,
      );

    it("sees the models of a new provider the next time it asks, without a new App or a restart", async () => {
      const newProvider = {
        ref: "new-provider-large",
        name: "New provider large",
        provider: "magpie",
        thinkingLevels: ["off", "high"],
        raisableThinkingLevels: [],
      };
      let switched = false;
      const probed: string[] = [];
      const chatModels = {
        ...MODELS,
        catalog: [...MODELS.catalog] as (typeof MODELS.catalog)[number][],
        probe: async (modelRef: string) => {
          probed.push(modelRef);
        },
        refreshCatalog: async () => {
          if (switched) chatModels.catalog.splice(1, chatModels.catalog.length, newProvider);
        },
      };
      const h = await harness({ chatModels });
      const client = await pairAndConfirm(h);
      expect(await listedRefs(h, client)).toEqual(["magpie-main", "deepseek-flash", "public-only"]);

      switched = true;
      expect(await listedRefs(h, client)).toEqual(["magpie-main", "new-provider-large"]);
      expect(probed).toEqual([]);
      await h.repository.close();
    });

    it("REVERSE: a Magpie that never answers delays /config by the wait at most and keeps the list there was", async () => {
      const h = await harness({
        chatModels: {
          ...MODELS,
          catalogWaitMs: 20,
          refreshCatalog: () => new Promise<void>(() => undefined),
        },
      });
      const client = await pairAndConfirm(h);
      expect(await listedRefs(h, client)).toEqual(["magpie-main", "deepseek-flash", "public-only"]);
      await h.repository.close();
    });
  });

  it("answers with the saved model and depth, and with the server default when nothing is saved", async () => {
    const h = await harness({ chatModels: MODELS });
    const client = await pairAndConfirm(h);
    await createThread(h, "thread-device-models");

    expect(await say(h, client, "thread-device-models", "device-message-models-01", 1)).toBeNull();

    await choose(h, "deepseek-flash", "high");
    const revision = (
      await send(
        h,
        signedRequest(h, client, {
          method: "GET",
          path: "/api/device/v1/threads/thread-device-models",
        }),
      )
    ).json() as { payload: { thread: { revision: number } } };
    expect(
      await say(
        h,
        client,
        "thread-device-models",
        "device-message-models-02",
        revision.payload.thread.revision,
      ),
    ).toEqual({ modelRef: "deepseek-flash", thinkingLevel: "high" });
    await h.repository.close();
  });

  it("falls back to the server default when the saved model is no longer offered", async () => {
    const h = await harness({ chatModels: MODELS });
    const client = await pairAndConfirm(h);
    await createThread(h, "thread-device-models-gone");
    await choose(h, "retired-model", "off");
    expect(
      await say(h, client, "thread-device-models-gone", "device-message-models-03", 1),
    ).toBeNull();
    await h.repository.close();
  });

  it("[ADR-0396] uses the closest depth not above the saved one, and leaves “自动” to the server", async () => {
    const h = await harness({ chatModels: MODELS });
    const client = await pairAndConfirm(h);
    await createThread(h, "thread-device-models-depth");
    await choose(h, "deepseek-flash", "medium");
    expect(
      await say(h, client, "thread-device-models-depth", "device-message-models-04", 1),
    ).toEqual({ modelRef: "deepseek-flash", thinkingLevel: "off" });

    for (const [chosen, level, sent] of [
      ["deepseek-flash", null, { modelRef: "deepseek-flash", thinkingLevel: null }],
      ["magpie-main", null, { modelRef: "magpie-main", thinkingLevel: null }],
      ["magpie-main", "high", { modelRef: "magpie-main", thinkingLevel: "high" }],
      [null, "high", { modelRef: "magpie-main", thinkingLevel: "high" }],
    ] as const) {
      const threadId = `thread-device-models-${chosen}-${level}`;
      await createThread(h, threadId);
      await choose(h, chosen, level);
      expect(await say(h, client, threadId, `device-message-${chosen}-${level}`, 1)).toEqual(sent);
    }
    await h.repository.close();
  });

  it("offers no model list on a server without one", async () => {
    const h = await harness();
    const client = await pairAndConfirm(h);
    expect(await config(h, client)).not.toHaveProperty("chatModels");
    await h.repository.close();
  });

  describe("[ADR-0396] 哪种活用哪个模型", () => {
    const exam = {
      questions: 8,
      finishedAt: "2027-01-05T03:00:00.000Z",
      reason: "as_right_and_cheaper" as const,
      standings: [
        { modelRef: "deepseek-flash", thinkingLevel: null, passed: 8, medianMs: 600 },
        { modelRef: "public-only", thinkingLevel: "low", passed: 7, medianMs: 1_400 },
      ],
    };
    const asked: string[] = [];
    const jobs = {
      hardMessagesJudged: true,
      main: async () => ({
        modelRef: "magpie-main",
        thinkingLevel: null,
        answeredBy: "public-only",
        since: null,
        examined: false,
      }),
      overview: async (mainModelRef: string) => {
        asked.push(mainModelRef);
        return [
          {
            job: "thread-title",
            modelRef: "deepseek-flash",
            followsMain: false,
            since: null,
            exam,
          },
          { job: "acceptance", modelRef: mainModelRef, followsMain: true, since: null, exam: null },
        ] as const;
      },
    };

    async function read(h: H, client: Client) {
      return send(
        h,
        signedRequest(h, client, { method: "GET", path: "/api/device/v1/models/jobs" }),
      );
    }

    it("写出“自动”现在真正用的是谁，考过的活带成绩，没考过的不带成绩和模型名", async () => {
      const h = await harness({ chatModels: { ...MODELS, jobs } });
      const response = await read(h, await pairAndConfirm(h));
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({
        automatic: {
          name: "Public only",
          thinkingLevel: "medium",
          hardMessagesThinkMore: true,
          since: null,
          examined: false,
        },
        jobs: [
          {
            job: "thread-title",
            name: "DeepSeek V4.1 Flash",
            exam: {
              questions: 8,
              finishedAt: "2027-01-05T03:00:00.000Z",
              reason: "as_right_and_cheaper",
              standings: [
                { name: "DeepSeek V4.1 Flash", passed: 8, medianMs: 600 },
                { name: "Public only", passed: 7, medianMs: 1_400 },
              ],
            },
          },
          { job: "acceptance", name: null, exam: null },
        ],
      });
      expect(asked).toEqual(["magpie-main"]);
      await h.repository.close();
    });

    it("REVERSE: 判断开着，但“自动”用的型号中途换不了档，就不说难的那句会多想", async () => {
      const catalog = MODELS.catalog.map((model) => ({ ...model, raisableThinkingLevels: [] }));
      const h = await harness({ chatModels: { ...MODELS, catalog, jobs } });
      const response = await read(h, await pairAndConfirm(h));
      expect(response.json().automatic).toMatchObject({
        thinkingLevel: "medium",
        hardMessagesThinkMore: false,
      });
      await h.repository.close();
    });

    it("反向：还不知道是谁答的就不写名字；没接上这一页的服务器回拒绝", async () => {
      const unknown = { ...jobs, main: async () => ({ ...(await jobs.main()), answeredBy: null }) };
      const h = await harness({ chatModels: { ...MODELS, jobs: unknown } });
      expect((await read(h, await pairAndConfirm(h))).json()).toMatchObject({
        automatic: { name: null },
      });
      await h.repository.close();
      const without = await harness({ chatModels: MODELS });
      expect((await read(without, await pairAndConfirm(without))).statusCode).toBe(404);
      await without.repository.close();
    });
  });

  describe("[ADR-0363] models a provider refuses", () => {
    const REFUSAL =
      "The OpenCode Go subscription for this API key's workspace has ended. An owner or admin can get it back at https://opencode.ai/console/acme/go.";
    const owners = { "deepseek-flash": "opencode-go", "public-only": "opencode-go" };

    async function models(h: H, client: Client) {
      const response = await send(
        h,
        signedRequest(h, client, { method: "GET", path: "/api/device/v1/models" }),
      );
      expect(response.statusCode, response.body).toBe(200);
      return response.json() as {
        defaultRef: string;
        options: { ref: string; unavailable?: Record<string, unknown> }[];
      };
    }

    async function recheck(h: H, client: Client, modelRef: string) {
      const response = await send(
        h,
        signedRequest(h, client, {
          method: "POST",
          path: "/api/device/v1/models/recheck",
          body: JSON.stringify({ modelRef }),
        }),
      );
      expect(response.statusCode, response.body).toBe(200);
      return response.json() as { options: { ref: string; unavailable?: unknown }[] };
    }

    const unavailableRefs = (list: { options: { ref: string; unavailable?: unknown }[] }) =>
      list.options.filter((option) => option.unavailable).map(({ ref }) => ref);

    it("records the refusal with the provider's words, checks the rest of that provider once and lists both as unavailable", async () => {
      const probed: string[] = [];
      const answers = new Map<string, number>([
        ["deepseek-flash", 403],
        ["public-only", 403],
      ]);
      const h: H = await harness({
        chatModels: {
          ...MODELS,
          owners,
          probe: async (modelRef) => {
            probed.push(modelRef);
            await h.modelAvailability?.observe({
              modelRef,
              status: answers.get(modelRef) ?? 200,
              provider: null,
              refusal: answers.has(modelRef) ? { reason: "refused", words: REFUSAL } : null,
            });
          },
        },
      });
      const client = await pairAndConfirm(h);
      const availability = h.modelAvailability;
      if (!availability) throw new Error("availability missing");
      expect(unavailableRefs(await models(h, client))).toEqual([]);

      await availability.observe({
        modelRef: "deepseek-flash",
        status: 403,
        provider: "opencode-go",
        refusal: { reason: "refused", words: REFUSAL },
      });
      await availability.idle();
      expect(probed).toEqual(["public-only"]);
      const listed = await models(h, client);
      probed.length = 0;
      expect(unavailableRefs(listed)).toEqual(["deepseek-flash", "public-only"]);
      expect(listed.options.find(({ ref }) => ref === "deepseek-flash")?.unavailable).toEqual({
        provider: "opencode-go",
        reason: "refused",
        httpStatus: 403,
        detail: REFUSAL,
        foundAt: "2026-11-12T00:00:00.000Z",
        checkedAt: "2026-11-12T00:00:00.000Z",
      });
      expect((await config(h, client))["chatModels"]).toMatchObject({
        options: expect.arrayContaining([
          expect.objectContaining({ ref: "public-only", unavailable: expect.any(Object) }),
        ]),
      });

      h.clock.advance(60_000);
      probed.length = 0;
      const rechecked = await models(h, client);
      expect(probed.sort()).toEqual(["deepseek-flash", "public-only"]);
      expect(rechecked.options.find(({ ref }) => ref === "deepseek-flash")?.unavailable).toEqual(
        expect.objectContaining({
          foundAt: "2026-11-12T00:00:00.000Z",
          checkedAt: "2026-11-12T00:01:00.000Z",
        }),
      );

      answers.delete("deepseek-flash");
      expect(unavailableRefs(await recheck(h, client, "deepseek-flash"))).toEqual(["public-only"]);
      await availability.observe({
        modelRef: "public-only",
        status: 200,
        provider: "opencode-go",
        refusal: null,
      });
      expect(unavailableRefs(await models(h, client))).toEqual([]);
      expect(await h.repository.modelAvailability().list({ ownerId, agentId })).toEqual([]);
      await h.repository.close();
    });

    it("REVERSE: a rate limit or a provider outage never greys a model out and checks nothing, and a malformed request is checked once and stays available", async () => {
      const probed: string[] = [];
      const h: H = await harness({
        chatModels: {
          ...MODELS,
          owners,
          probe: async (modelRef) => {
            probed.push(modelRef);
            await h.modelAvailability?.observe({
              modelRef,
              status: 200,
              provider: null,
              refusal: null,
              smallestRequest: true,
            });
          },
        },
      });
      const client = await pairAndConfirm(h);
      const availability = h.modelAvailability;
      if (!availability) throw new Error("availability missing");
      const answered = (status: number) =>
        availability.observe({
          modelRef: "deepseek-flash",
          status,
          provider: "opencode-go",
          refusal: {
            reason: null,
            words: "messages.1.content.0.type: Input should be 'thinking'",
          },
        });
      for (const status of [408, 429, 500, 503]) await answered(status);
      await availability.idle();
      expect(probed).toEqual([]);
      await answered(400);
      await availability.idle();
      expect(probed).toEqual(["deepseek-flash"]);
      expect(unavailableRefs(await models(h, client))).toEqual([]);
      expect(unavailableRefs(await recheck(h, client, "not-offered"))).toEqual([]);
      expect(probed).toEqual(["deepseek-flash"]);
      await h.repository.close();
    });

    it("lists a model as unavailable with the provider's words when an unexplained 400 also comes back for the smallest request", async () => {
      const words = "Every provider serving this model trains on request data.";
      const h: H = await harness({
        chatModels: {
          ...MODELS,
          owners: { "deepseek-flash": "opencode-go" },
          probe: async (modelRef) => {
            await h.modelAvailability?.observe({
              modelRef,
              status: 400,
              provider: "opencode-go",
              refusal: { reason: null, words },
              smallestRequest: true,
            });
          },
        },
      });
      const client = await pairAndConfirm(h);
      const availability = h.modelAvailability;
      if (!availability) throw new Error("availability missing");
      await availability.observe({
        modelRef: "deepseek-flash",
        status: 400,
        provider: "opencode-go",
        refusal: { reason: null, words },
      });
      await availability.idle();
      const listed = await models(h, client);
      expect(unavailableRefs(listed)).toEqual(["deepseek-flash"]);
      expect(listed.options.find(({ ref }) => ref === "deepseek-flash")?.unavailable).toMatchObject(
        { provider: "opencode-go", reason: "refused", httpStatus: 400, detail: words },
      );
      await h.repository.close();
    });
  });
});
