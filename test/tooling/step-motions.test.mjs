import { describe, expect, it } from "vitest";
import {
  checkStepMotions,
  drawnInSwift,
  stepMotionProblems,
} from "../../scripts/check-step-motions.mjs";

const swift = `
public enum AvatarThing: String, CaseIterable, Sendable {
    case paper, globe
    case pollen
    var tint: Int { switch self { case .paper: 1; default: 2 } }
}
public enum AvatarDeed: String, CaseIterable, Sendable {
    case read, find
    case run
}
`;
const drawn = drawnInSwift(swift);

describe("[ADR-0413] a step without a motion of its own is caught before it ships", () => {
  it("reads what the App can draw from its two lists", () => {
    expect(drawn).toEqual({ things: ["paper", "globe", "pollen"], deeds: ["read", "find", "run"] });
  });

  it("lets through steps that each have their own drawable motion", () => {
    expect(
      stepMotionProblems(
        [
          ["read", "paper.read"],
          ["web_search", "globe.find"],
        ],
        drawn,
      ),
    ).toEqual([]);
  });

  it("names both steps when two of them move the same", () => {
    expect(
      stepMotionProblems(
        [
          ["read", "paper.read"],
          ["mail_read", "paper.read"],
        ],
        drawn,
      ),
    ).toEqual(["STEP_MOTION_REPEATED mail_read 和 read 都是 paper.read，换一样东西或一个动作"]);
  });

  it("refuses a thing or a deed the App has no drawing for", () => {
    expect(
      stepMotionProblems(
        [
          ["mail_read", "letter.read"],
          ["read", "paper.throw"],
        ],
        drawn,
      ),
    ).toEqual([
      "STEP_MOTION_NOT_DRAWN mail_read 的 letter 在 App 里没有画（AvatarStep.swift 的 AvatarThing）",
      "STEP_MOTION_NOT_DRAWN read 的 throw 在 App 里没有画（AvatarStep.swift 的 AvatarDeed）",
    ]);
  });

  it("refuses the ball of pollen, which is kept for steps nobody listed", () => {
    expect(stepMotionProblems([["read", "pollen.run"]], drawn)).toEqual([
      "STEP_MOTION_KEPT_FOR_UNKNOWN read 用了 pollen，它只留给没登记的步骤",
    ]);
  });

  it("passes on the real list and the real App", async () => {
    expect(await checkStepMotions()).toEqual([]);
  });
});
