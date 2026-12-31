import { expect, it } from "vitest";
import { sayWhenReady } from "../../scripts/evals/say-when-ready.ts";

const sent = async (settled: string, stopped: boolean) => {
  const said: string[] = [];
  const goesOn = await sayWhenReady(
    { say: "改要求", readyWhen: () => true },
    {
      settle: async () => settled,
      stopped: () => stopped,
      send: async (say) => {
        said.push(say);
      },
    },
  );
  return { goesOn, said };
};

it("额度到线停下，或者时间到了，剩下的改要求不再发出去", async () => {
  expect(await sent("stopped", true)).toEqual({ goesOn: false, said: [] });
  expect(await sent("timeout", false)).toEqual({ goesOn: false, said: [] });
});

it("反向：轮到这一句了，或者它先做完歇下来了，照样发", async () => {
  expect(await sent("stopped", false)).toEqual({ goesOn: true, said: ["改要求"] });
  expect(await sent("quiet", false)).toEqual({ goesOn: true, said: ["改要求"] });
});
