import type { RuntimeToolDescriptor } from "@himawari-agent/application";
import { describe, expect, it } from "vitest";
import {
  mainSubthreadDescriptors,
  subthreadSideDescriptors,
} from "../src/production-subthreads.ts";
import { threadTaskDescriptors } from "../src/production-thread-tasks.ts";

const kept = (descriptors: readonly { readonly name: string }[]) =>
  descriptors
    .filter(
      (descriptor) => "contextRetention" in descriptor && descriptor.contextRetention === "keep",
    )
    .map(({ name }) => name)
    .sort();

describe("results that old-tool-result clearing never removes", () => {
  it("keeps every plan tool's result", () => {
    const descriptors = threadTaskDescriptors();
    expect(descriptors.length).toBeGreaterThan(0);
    expect(kept(descriptors)).toEqual(descriptors.map(({ name }) => name).sort());
  });

  it("keeps what a subthread handed back and what the main thread read of it", () => {
    expect(kept(subthreadSideDescriptors())).toEqual(["subthread_return"]);
    expect(kept(mainSubthreadDescriptors())).toEqual(["subthread_view"]);
  });

  it("REVERSE: does not keep the results of tools that only act", () => {
    const names = [...mainSubthreadDescriptors(), ...subthreadSideDescriptors()].map(
      ({ name }) => name,
    );
    expect(names).toEqual(expect.arrayContaining(["subthread_open", "main_thread_notify"]));
    expect(kept(mainSubthreadDescriptors())).not.toContain("subthread_open");
    expect(kept(subthreadSideDescriptors())).not.toContain("main_thread_notify");
  });
});

describe("[ADR-0369] opening a background copy that carries the whole main conversation", () => {
  const open = (descriptors: readonly RuntimeToolDescriptor[]) => {
    const tool = descriptors.find(({ name }) => name === "subthread_open");
    if (!tool || !("parameters" in tool)) throw new Error("subthread_open is not offered");
    return {
      required: (tool.parameters as { required: readonly string[] }).required,
      description: tool.description,
    };
  };

  it("asks only for what to do, when it is done and a short name", () => {
    const { required, description } = open(mainSubthreadDescriptors(false, true));
    expect(required).toEqual(["objective", "done_when", "title"]);
    expect(description).toContain("全部内容");
    expect(description).not.toContain("看不到主对话的全文");
  });

  it("REVERSE: a subthread that starts blank still needs the whole brief", () => {
    const { required, description } = open(mainSubthreadDescriptors());
    expect(required).toEqual(
      expect.arrayContaining(["objective", "background", "done_when", "avoid", "deliver"]),
    );
    expect(description).toContain("看不到主对话的全文");
  });
});

describe("tools a conversation cannot finish without are in its opening list", () => {
  const usedEveryRun = (descriptors: readonly { readonly name: string }[]) =>
    descriptors
      .filter((descriptor) => "usedEveryRun" in descriptor && descriptor.usedEveryRun === true)
      .map(({ name }) => name);

  it("[I-261223-cpcw] a subthread can hand its result back without searching for the tool first", () => {
    expect(usedEveryRun(subthreadSideDescriptors())).toEqual(["subthread_return"]);
  });

  it("REVERSE: tools a conversation may or may not need are still chosen by how often they are used", () => {
    expect(usedEveryRun(mainSubthreadDescriptors())).toEqual([]);
    expect(usedEveryRun(threadTaskDescriptors())).toEqual([]);
  });
});
