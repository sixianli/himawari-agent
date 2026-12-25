import { expect, it } from "vitest";
import {
  checkChevronRows,
  findChevronRowsOpeningModals,
} from "../../clients/apple/scripts/check-chevron-rows.mjs";

const passwordsRow = `
    @State private var vaultOpen = false
    Button { vaultOpen = true } label: {
        SettingsRow(icon: nil, title: entry.title, chevron: true)
    }
    .sheet(isPresented: $vaultOpen) { vault }
`;

it("fails the 2026-12-08 Passwords row that showed a chevron but opened a sheet", () => {
  expect(findChevronRowsOpeningModals(passwordsRow, "HerPage.swift")).toEqual([
    "CHEVRON_ROW_OPENS_MODAL HerPage.swift:3 vaultOpen",
  ]);
});

it("fails a chevron row written with the action-first form", () => {
  const source = `
    Button(action: { choosing.toggle() }) {
        SettingsRow(icon: nil, title: "x", chevron: true)
    }
    .sheet(item: $choosing) { Text("x") }
`;
  expect(findChevronRowsOpeningModals(source, "A.swift")).toHaveLength(1);
});

it("accepts a pushed chevron row and a sheet row without a chevron", () => {
  const source = `
    Button { path.append(.item) } label: { SettingsRow(icon: nil, title: "x", chevron: true) }
    Button { open = true } label: { Text("动作") }
    .sheet(isPresented: $open) { Text("x") }
`;
  expect(findChevronRowsOpeningModals(source, "A.swift")).toEqual([]);
});

it("fails a row that draws the shared chevron and opens a sheet", () => {
  const source = `
    Button { open = true } label: { HStack { Text("x"); RowChevron() } }
    .sheet(isPresented: $open) { Text("x") }
`;
  expect(findChevronRowsOpeningModals(source, "A.swift")).toHaveLength(1);
});

it("finds no chevron row that opens a modal in the Apple sources", () => {
  expect(checkChevronRows()).toEqual([]);
});
