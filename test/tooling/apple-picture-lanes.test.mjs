import { expect, it } from "vitest";
import {
  checkPictureLanes,
  findLooksOutsideALane,
} from "../../clients/apple/scripts/check-picture-lanes.mjs";

const finder = (line) => `import Foundation
import Vision

actor SystemLookFinder {
    func hasFace(_ image: CGImage) throws -> Bool {
        let faces = VNDetectFaceRectanglesRequest()
        ${line}
        return !(faces.results ?? []).isEmpty
    }
}
`;

it("reports the two calls that hung the Mac unit tests", () => {
  expect(
    findLooksOutsideALane(
      finder("try VNImageRequestHandler(cgImage: image, options: [:]).perform([faces])"),
    ),
  ).toEqual([7]);
  expect(findLooksOutsideALane(finder("try handler.perform([words, scenes])"))).toEqual([7]);
});

it("lets a lane, an asynchronous request and other kinds of perform through", () => {
  expect(findLooksOutsideALane(finder("try lane.look(with: handler, for: [faces])"))).toEqual([]);
  expect(findLooksOutsideALane(finder("try await request.perform(on: image)"))).toEqual([]);
  expect(findLooksOutsideALane("import UIKit\nlink.perform(action)\n")).toEqual([]);
});

it("finds no such call in the app", () => {
  expect(checkPictureLanes()).toEqual([]);
});
