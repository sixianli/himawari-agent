import { describe, expect, it } from "vitest";
import { type FileVersionEvidence, planFileDeletion } from "../src/services/chat-deletion-files.js";

const version = (given: Partial<FileVersionEvidence>): FileVersionEvidence => ({
  artifactId: "file",
  path: "报告.md",
  source: "write",
  kind: "document",
  uploadRef: null,
  copyRef: "copy",
  sha256: "a".repeat(64),
  sizeBytes: 10,
  live: true,
  inDeletedRound: true,
  foundAlreadyThere: false,
  ...given,
});

const upload = (given: Partial<FileVersionEvidence>) =>
  version({
    path: "体检.pdf",
    source: "upload",
    kind: "pdf",
    uploadRef: "card",
    copyRef: "original",
    sha256: null,
    ...given,
  });

describe("[ADR-0375] which files go with the deleted rounds", () => {
  it("takes a file made only in those rounds, with every version of it", () => {
    const { plan, files } = planFileDeletion(
      [version({ artifactId: "one" }), version({ artifactId: "two", sha256: "b".repeat(64) })],
      [],
    );
    expect(plan.artifactIds).toEqual(["one", "two"]);
    expect(plan.removals).toEqual([{ path: "报告.md", sha256: "b".repeat(64), sizeBytes: 10 }]);
    expect(files).toEqual([
      { artifactId: "two", name: "报告.md", kind: "document", sizeBytes: 10 },
    ]);
  });

  it("leaves a file that a later kept round changed, and drops only the older versions", () => {
    const { plan, files } = planFileDeletion(
      [version({ artifactId: "old" }), version({ artifactId: "later", inDeletedRound: false })],
      [],
    );
    expect(plan).toEqual({ artifactIds: ["old"], payloadRefs: [], removals: [] });
    expect(files).toEqual([]);
  });

  it("leaves a change that was made to a file from before", () => {
    const known = [
      version({ artifactId: "before", inDeletedRound: false }),
      version({ artifactId: "middle" }),
      version({ artifactId: "now" }),
    ];
    expect(planFileDeletion(known, []).plan).toEqual({
      artifactIds: ["middle"],
      payloadRefs: [],
      removals: [],
    });
    const unrecorded = [version({ artifactId: "now", foundAlreadyThere: true })];
    expect(planFileDeletion(unrecorded, []).plan.artifactIds).toEqual([]);
    expect(planFileDeletion(unrecorded, []).files).toEqual([]);
  });

  it("clears the copies of a file that is already gone without listing it", () => {
    const { plan, files } = planFileDeletion([version({ live: false })], []);
    expect(plan).toEqual({ artifactIds: ["file"], payloadRefs: [], removals: [] });
    expect(files).toEqual([]);
  });

  it("takes what the owner sent, once, also when it was never listed", () => {
    const attached = [
      { name: "体检.pdf", uploadRef: "card", copyRef: "original", kind: "pdf", sizeBytes: 10 },
      { name: "照片.png", uploadRef: "photo", copyRef: null, kind: "image", sizeBytes: 20 },
    ] as const;
    const { plan, files, uploadRefs } = planFileDeletion([upload({})], attached);
    expect(plan.payloadRefs).toEqual(["card", "original", "photo"]);
    expect(files.map(({ name, artifactId }) => [name, artifactId])).toEqual([
      ["体检.pdf", "file"],
      ["照片.png", null],
    ]);
    expect(uploadRefs).toEqual(["card", "photo"]);
  });

  it("keeps a sent file that a kept message uses too, and tells two with one name apart", () => {
    const { plan, files } = planFileDeletion(
      [
        upload({ artifactId: "shared" }),
        upload({ artifactId: "kept", inDeletedRound: false }),
        upload({ artifactId: "other", uploadRef: "card-2", copyRef: "original-2" }),
      ],
      [],
    );
    expect(plan.artifactIds).toEqual(["shared", "other"]);
    expect(plan.payloadRefs).toEqual(["card-2", "original-2"]);
    expect(files.map(({ artifactId }) => artifactId)).toEqual(["other"]);
  });
});
