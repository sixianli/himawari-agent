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
