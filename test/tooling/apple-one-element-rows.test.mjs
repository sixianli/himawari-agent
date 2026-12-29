import { expect, it } from "vitest";
import {
  checkOneElementRows,
  findExactFingerSizes,
  findRowsReadTwice,
} from "../../clients/apple/scripts/check-one-element-rows.mjs";

const mailRowOf20261225 = `
private struct MailboxFact: View {
    var body: some View {
        LabeledContent {
            Text(value).foregroundStyle(Color.hmMuted)
        } label: {
            Text(title).foregroundStyle(Color.hmText)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityValue(value)
    }
}
`;

it("fails the mail row whose address stayed in the list a second time", () => {
  expect(findRowsReadTwice(mailRowOf20261225, "MailboxPage.swift")).toEqual([
    "LABELED_ROW_READ_TWICE MailboxPage.swift:4",
  ]);
});

it("finds the same fault behind a title written in brackets and other modifiers", () => {
  const source = `LabeledContent(title) { Text(value) }.padding(4).accessibilityElement(children: .ignore)`;
  expect(findRowsReadTwice(source, "A.swift")).toHaveLength(1);
});

it("lets a combined row, a plain row and a hand-laid row through", () => {
  const source = `
    LabeledContent { Text(value) } label: { Text(title) }
        .accessibilityElement(children: .combine)
    LabeledContent(title, value: value)
    HStack { Text(title) }.accessibilityElement(children: .ignore)
`;
  expect(findRowsReadTwice(source, "A.swift")).toEqual([]);
});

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

it("finds neither in the App as it is", () => {
  expect(checkOneElementRows()).toEqual([]);
});
