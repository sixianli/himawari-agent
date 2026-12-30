import CoreText
import Foundation
import HimawariCore
import HimawariDesign
import Testing
@testable import HimawariChat

struct LineEdgeProbeTests {
    private func dump(_ label: String, _ line: CTLine, _ whole: NSString) {
        for run in CTLineGetGlyphRuns(line) as! [CTRun] {
            let attributes = CTRunGetAttributes(run) as NSDictionary
            let font = attributes[kCTFontAttributeName as String] as! CTFont
            let count = CTRunGetGlyphCount(run)
            var advances = [CGSize](repeating: .zero, count: count)
            CTRunGetAdvances(run, CFRange(location: 0, length: 0), &advances)
            let range = CTRunGetStringRange(run)
            let kern = attributes[kCTKernAttributeName as String] ?? "-"
            print("PROBE   \(label) \(CTFontCopyPostScriptName(font)) kern=\(kern) [\(whole.substring(with: NSRange(location: range.location, length: range.length)))] \(advances.map { String(format: "%.2f", $0.width) }.joined(separator: " "))")
        }
    }

    @Test func probe() {
        let kana = "住在青空カレッジ北町校，规矩\n对时间要求很严；计划 2031 年 6 月底搬家，之后长期留在当地做设计。"
        let texts = ["- 对时间要求很严；计划 2031 年 6 月底搬家，之后长期留在当地做设计。\n- 住在青空カレッジ北町校，店里很忙", "- 对时间要求很严；计划 2031 年 6 月底搬家，之后长期留在当地做设计。", "- 店里目标很明确：北京的 AI 应用/Agent 或 Java 后端岗，期望很高；12 月 15 日已拿到青空ソフト株式会社的通知，正准备材料。", "- 做事习惯很“工程师”：Git 按来源和验证边界拆 commit，从不 `git add -A`；主力 MacBook M1 8GB，家里还有 study-home，Docker 优先放服务器跑。青空ソフト", "- 中文母语，日语 JLPT N2（144 分）已过，12 月刚考完 N1，自评“一般”，读和写都行，カレッジ"]
        _ = kana
        var shown = 0
        for face in [ChatFontChoice.system, .serif] {
            for (index, text) in texts.enumerated() {
                var bad = 0
                var worst: CGFloat = 0
                for width in stride(from: 280, through: 345, by: 1) as StrideThrough<CGFloat> {
                    let layout = AnswerLayoutEngine.make(text, streaming: false, style: AnswerStyle(width: width, displayScale: 3, face: face))
                    for piece in layout.pieces {
                        guard case let .text(box) = piece, box.spoken != "" else { continue }
                        for (number, line) in box.lines.enumerated() {
                            let room = width - box.frame.minX
                            let ink = CTLineGetBoundsWithOptions(line.line, .useGlyphPathBounds)
                            let real = CTLineGetTypographicBounds(line.line, nil, nil, nil) - CTLineGetTrailingWhitespaceWidth(line.line)
                            let over = max(ink.maxX, line.width) - room
                            guard over > 0.1 else { continue }
                            bad += 1
                            worst = max(worst, over)
                            guard shown < 6 else { continue }
                            shown += 1
                            let whole = box.string.string as NSString
                            print("PROBE over face=\(face.stored) text=\(index) width=\(width) line=\(number) room=\(room) recorded=\(line.width) real=\(real) ink=\(ink.maxX) [\(whole.substring(with: line.range))]")
                            dump("set", line.line, whole)
                            let bare = NSMutableAttributedString(attributedString: box.string)
                            bare.removeAttribute(NSAttributedString.coreTextKern, range: NSRange(location: 0, length: bare.length))
                            dump("bare", CTTypesetterCreateLine(CTTypesetterCreateWithAttributedString(bare), CFRange(location: line.range.location, length: line.range.length)), whole)
                        }
                    }
                }
                print("PROBE total face=\(face.stored) text=\(index) bad=\(bad) worst=\(worst)")
            }
        }
    }
}
