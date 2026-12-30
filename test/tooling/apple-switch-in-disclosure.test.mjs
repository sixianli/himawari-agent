import { expect, it } from "vitest";
import { findSwitchesInsideDisclosures } from "../../clients/apple/scripts/check-switch-in-disclosure.mjs";

it("catches a switch that VoiceOver cannot name because it sits in the label of a disclosure", () => {
  const file = "Sources/HimawariManage/ChatDeletion/ChatDeletionSheet.swift";
  const shipped = `        DisclosureGroup(isExpanded: $expanded) {
            ForEach(Array(lines.enumerated()), id: \\.offset) { _, line in
                Text(line)
            }
        } label: {
            Toggle(title, isOn: $isOn)
                .foregroundStyle(Color.hmText)
        }`;
  expect(findSwitchesInsideDisclosures(shipped, file).map((v) => [v.code, v.line])).toEqual([
    ["switch-inside-disclosure", 6],
  ]);
  const beside = `        HStack {
            Button { expanded.toggle() } label: { Text(title) }
            Toggle(title, isOn: $isOn).labelsHidden()
        }`;
  expect(findSwitchesInsideDisclosures(beside, file)).toEqual([]);
  const opened = `        DisclosureGroup(M.connectionAddAdvanced, isExpanded: $advanced) {
            Toggle(M.agentGrantWrite, isOn: $choice.write)
        }
        Toggle(title, isOn: $isOn)`;
  expect(findSwitchesInsideDisclosures(opened, file)).toEqual([]);
});
