import Foundation
@testable import HimawariCore
import Testing

@Suite struct TextSpacingTests {
    private func marked(_ text: String, code: [NSRange] = []) -> [String] {
        TextSpacing.spots(in: text, code: code).map { spot in
            let sign = switch spot.rule {
            case .tighten: "<"
            case .gap: "+"
            case .spaceAsGap: "_"
            }
            return "\(spot.range.location)\(sign)"
        }
    }

    @Test(arguments: [
        ("说：「好」，走", ["1<", "4<"]),
        ("（「甲」）", ["0<", "3<"]),
        ("甲，乙。", []),
        ("真的？！", []),
        ("他说，“好。”", ["2<", "5<"]),
        ("“好”，走", []),
    ] as [(String, [String])])
    func twoMarksInARowShareTheBlankBetweenThem(_ text: String, _ spots: [String]) {
        #expect(marked(text) == spots)
    }

    @Test(arguments: [
        ("约85分钟", ["0+", "2+"]),
        ("约 85 分钟", ["1_", "4_"]),
        ("涨了 5%左右", ["2_", "4+"]),
        ("Book the 9:30 train", []),
        ("好 的", []),
        ("カレーをEMotで", ["3+", "7+"]),
        ("结尾 ", []),
        ("第一行\n12:00", []),
    ] as [(String, [String])])
    func chineseAndEnglishStandAQuarterApartWithOrWithoutASpace(_ text: String, _ spots: [String]) {
        #expect(marked(text) == spots)
    }

    @Test func codeCountsAsOneEnglishWord() {
        #expect(marked("在EMot里买", code: [NSRange(location: 1, length: 4)]) == ["0+", "4+"])
        #expect(marked("在 价：「目 里", code: [NSRange(location: 2, length: 4)]) == ["1_", "6_"])
    }

    @Test func aLineStretchesOnlyBetweenCharactersNeverInsideAWordOrCode() {
        func stretched(_ text: String, code: [NSRange] = []) -> [Int] {
            TextSpacing.stretchable(in: text, line: NSRange(location: 0, length: (text as NSString).length), code: code).map(\.location)
        }
        #expect(stretched("看EMot票") == [0, 4])
        #expect(stretched("a b don’t") == [1, 3])
        #expect(stretched("甲——乙") == [0, 2])
        #expect(stretched("看npm里", code: [NSRange(location: 1, length: 3)]) == [0])
        #expect(TextSpacing.stretchable(in: "第一行第二行", line: NSRange(location: 3, length: 3)).map(\.location) == [3, 4])
        #expect(TextSpacing.stretchable(in: "👨‍👩‍👧好", line: NSRange(location: 0, length: 9)) == [NSRange(location: 0, length: 8)])
    }

    @Test func onlyMarksWithABlankRightHalfMayHangAtTheEndOfALine() {
        #expect("，。、）」".allSatisfy(TextSpacing.hangsAtLineEnd))
        #expect(!"！？：（好a”".contains(where: TextSpacing.hangsAtLineEnd))
    }
}
