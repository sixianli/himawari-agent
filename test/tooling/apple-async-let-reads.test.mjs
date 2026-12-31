import { expect, it } from "vitest";
import {
  findReadsOnTheSide,
  structsThatStayPut,
} from "../../clients/apple/scripts/check-async-let-reads.mjs";

const doors = `public struct HerDoors {
    let actions: DeviceActionsModel?
    let openChat: () -> Void
}
struct Names: Sendable {
    let read: @Sendable () -> Void
}
struct Steps {
    let next: @MainActor () -> Void
}
struct Plain {
    let title: String
    func say(_ word: (String) -> Void) {}
}
`;
const page = (line) => `struct HerPage: View {
    private let doors: HerDoors
    let plain: Plain
    let store: Store?
    func load() async {
        ${line}
    }
}
`;

it("counts only structs that keep an ordinary closure", () => {
  expect([...structsThatStayPut([doors])]).toEqual(["HerDoors"]);
});

it("reports the read of the doors that the Mac refused to compile", () => {
  const stayPut = structsThatStayPut([doors]);
  const found = (line) => findReadsOnTheSide(page(line), stayPut);
  expect(found("async let actions: Void? = doors.actions?.refresh()")).toEqual([6]);
  expect(found("async let actions = await self.doors.actions?.refresh()")).toEqual([6]);
  expect(found("async let actions: Void = refreshActions()")).toEqual([]);
  expect(found("async let read: Void? = store?.load()")).toEqual([]);
  expect(found("await doors.actions?.refresh()")).toEqual([]);
});
