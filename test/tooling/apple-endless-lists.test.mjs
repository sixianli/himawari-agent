import { expect, it } from "vitest";
import {
  checkEndlessLists,
  findRowsBelowEndlessLists,
} from "../../clients/apple/scripts/check-endless-lists.mjs";

const healthPageOfPullRequest1582 = `
    var body: some View {
        GroupedPage(item.name) {
            Section { switchRow }
            if collecting {
                earlier
            }
            Section { copy }
        }
    }

    private var earlier: some View {
        Section {
            ForEach(days) { day in HealthRow(title: day.day) }
            if reading.hasEarlier {
                loading
                    .onAppear { endIsVisible = true }
                    .onDisappear { endIsVisible = false }
            }
        }
    }
`;

const page = (below) => `
    GroupedPage("更早的日子") {
        Section {
            ForEach(days) { HealthDayRow(day: $0) }
            if failed {
                Text("没读到")
            } else if hasEarlier {
                EndOfListLoader(after: reading) { await model.readEarlier() }
                    .padding()
            }
        } header: {
            Text("以前")
        }
        ${below}
    }
    .refreshable { await model.read() }
`;

it("[I-261225-xap2] fails the health page whose endless days pushed the copy and the uses out of reach", () => {
  expect(findRowsBelowEndlessLists(healthPageOfPullRequest1582, "HealthDetailView.swift")).toEqual([
    "ENDLESS_LIST_WITHOUT_LOADER HealthDetailView.swift:17",
  ]);
});

it("fails a section placed below a list that keeps reading", () => {
  expect(findRowsBelowEndlessLists(page('Section { Text("用在了哪里") }'), "A.swift")).toEqual([
    "ROWS_BELOW_ENDLESS_LIST A.swift:8",
  ]);
});

it("fails an endless list kept in a separate property, where what follows it cannot be seen", () => {
  const source = `
    private var earlier: some View {
        Section { EndOfListLoader(after: count) { await more() } }
    }
`;
  expect(findRowsBelowEndlessLists(source, "A.swift")).toEqual([
    "ENDLESS_LIST_OUTSIDE_ITS_PAGE A.swift:3",
  ]);
});

it("accepts an endless list that ends its page", () => {
  expect(findRowsBelowEndlessLists(page(""), "A.swift")).toEqual([]);
});

it("finds nothing below an endless list in the Apple sources", () => {
  expect(checkEndlessLists()).toEqual([]);
});
