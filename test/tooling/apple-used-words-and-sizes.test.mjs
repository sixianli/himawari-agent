import { expect, it } from "vitest";
import {
  findUnknownSizes,
  findUnknownWords,
  sizesIn,
  wordsIn,
} from "../../clients/apple/scripts/check-used-words-and-sizes.mjs";

const generated = `public enum DesignTokens {
    public enum IconSize {
        #if os(macOS)
        public static let taskMark: CGFloat = 15
        #else
        public static let taskMark: CGFloat = 24
        #endif
    }

    public enum ProcessRow {
        public static let gap: CGFloat = 6
    }
}`;

it("reports the size name that a merge removed while the Mac toolbar still used it", () => {
  const sizes = sizesIn(generated);
  expect(
    findUnknownSizes(
      "let a = 1\nIcon(.point, size: DesignTokens.IconSize.processRow)\nIcon(.point, size: DesignTokens.IconSize.taskMark)",
      sizes,
    ),
  ).toEqual([{ line: 2, name: "DesignTokens.IconSize.processRow" }]);
  expect(findUnknownSizes("DesignTokens.ProcessRow.gap", sizes)).toEqual([]);
});

it("reports the words that a merge removed while the Mac toolbar still said them", () => {
  const words = new Set(wordsIn('"process.queued" = "在排队";\n"process.waiting" = "在等你同意";'));
  expect(
    findUnknownWords(
      'case .queued: L.text("process.queued")\ncase .preparing: L.text("process.preparing")\nL.text("process.failure.\\(code)")',
      words,
    ),
  ).toEqual([{ line: 2, name: "process.preparing" }]);
});
