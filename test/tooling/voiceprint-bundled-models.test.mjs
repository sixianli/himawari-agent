import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const apple = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../clients/apple");
const models = path.join(apple, "Sources/HimawariListenEngine/SpeakerModels");
const pinned = {
  "CamPlusPreprocessor_v2.mlmodelc/weights/weight.bin":
    "24c77ee75e17819622b3a69eeaccd57c6f6f05b0f5747c807a6540f032d3f1fb",
  "CamPlusPlus_v2.mlmodelc/weights/weight.bin":
    "42e26b373cfd9eb735313db1685c130c4c7200304f5c590d4cadcbd904c2bf08",
};

function swiftFiles(directory) {
  return readdirSync(directory).flatMap((name) => {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) return swiftFiles(full);
    return name.endsWith(".swift") ? [full] : [];
  });
}

function modelDownloadCalls(source) {
  return [
    ...source.matchAll(/\b(?:downloadIfNeeded|ModelHub\.\w+|DiarizerModels\.download)\s*\(/gu),
  ].map((match) => match[0]);
}

it("[I-261129-030c] the voiceprint models ship inside the app with the pinned weights", () => {
  for (const [file, sha256] of Object.entries(pinned)) {
    const digest = createHash("sha256")
      .update(readFileSync(path.join(models, file)))
      .digest("hex");
    expect(digest, file).toBe(sha256);
  }
  for (const bundle of ["CamPlusPreprocessor_v2.mlmodelc", "CamPlusPlus_v2.mlmodelc"]) {
    for (const part of ["coremldata.bin", "model.mil", "metadata.json"]) {
      expect(statSync(path.join(models, bundle, part)).size, `${bundle}/${part}`).toBeGreaterThan(
        0,
      );
    }
  }
  expect(readFileSync(path.join(models, "NOTICE.txt"), "utf8")).toMatch(/Apache License 2\.0/u);
  expect(readFileSync(path.join(apple, "Package.swift"), "utf8")).toContain(
    '.copy("SpeakerModels")',
  );
});

it("the voiceprint network carries its convolution weights at half precision", () => {
  const network = path.join(models, "CamPlusPlus_v2.mlmodelc");
  const program = readFileSync(path.join(network, "model.mil"), "utf8");
  expect(program.match(/tensor<fp32, \[\d+(?:, \d+){2,}\]> \w+ = const\(\)/gu)).toBeNull();
  expect(program.match(/= constexpr_cast\(\)/gu)).toHaveLength(225);
  expect(statSync(path.join(network, "weights/weight.bin")).size).toBeLessThan(15_000_000);
});

it("[I-261129-030c] no app code downloads a speech model while the owner waits", () => {
  const offenders = swiftFiles(path.join(apple, "Sources")).flatMap((file) =>
    modelDownloadCalls(readFileSync(file, "utf8")).map(
      (call) => `${path.relative(apple, file)}: ${call}`,
    ),
  );
  expect(offenders).toEqual([]);
});

it("[I-261129-030c] the old embedder that downloaded models at enrollment is caught", () => {
  expect(
    modelDownloadCalls("        let models = try await DiarizerModels.downloadIfNeeded()\n"),
  ).toEqual(["downloadIfNeeded("]);
});
