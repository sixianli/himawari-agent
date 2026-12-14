import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { uploadedFiles } from "../../apps/agent-service/src/production-uploaded-files.ts";

const fixture = JSON.parse(
  readFileSync(
    new URL(
      "../../clients/apple/Tests/HimawariCoreTests/Fixtures/attachment-vectors.json",
      import.meta.url,
    ),
    "utf8",
  ),
) as {
  vectors: {
    text: string;
    files: {
      name: string;
      ref: string;
      bytes: number;
      kind: string;
      original?: string | null;
    }[];
    joined: string;
  }[];
};

describe("苹果端拼出的文件标签，服务端读得回原样", () => {
  it("有样例", () => {
    expect(fixture.vectors.length).toBeGreaterThan(0);
  });

  it.each(fixture.vectors.map((vector, index) => [index, vector] as const))(
    "样例 %i：每个文件的名字、引用、大小、类型和原件都读回来",
    (_index, vector) => {
      expect(uploadedFiles(vector.joined)).toEqual(vector.files);
      expect(vector.joined).not.toContain("truncated");
    },
  );
});
