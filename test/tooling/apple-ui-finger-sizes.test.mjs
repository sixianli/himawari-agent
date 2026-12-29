import { expect, it } from "vitest";
import {
  checkUiFingerSizes,
  findExactFingerSizes,
} from "../../clients/apple/scripts/check-ui-finger-sizes.mjs";

it("fails the 44-point comparison that a height of 43.99999999999994 turned red", () => {
  const source = `
    XCTAssertGreaterThanOrEqual(terms.frame.height, 44, "the terms link is too small to tap")
    XCTAssertTrue(button.frame.width >= 44, "small")
    XCTAssertTrue(DemoApp.isFingerSized(terms.frame.height), "small")
`;
  expect(findExactFingerSizes(source, "A.swift")).toEqual([
    "FINGER_SIZE_COMPARED_EXACTLY A.swift:2",
    "FINGER_SIZE_COMPARED_EXACTLY A.swift:3",
  ]);
});

it("finds none in the interface tests as they are", () => {
  expect(checkUiFingerSizes()).toEqual([]);
});
