import Foundation
@testable import HimawariCore
import Testing

@Suite("[PHOTOS] 按图里的字和画面找照片")
struct PhotoSearchTests {
    @Test("全角半角、大小写、中间的空格都不妨碍找到")
    func folding() {
        #expect(PhotoSearch.folded("Ｋ７Q 2mx\n 確認番号") == "k7q2mx確認番号")
    }

    @Test("对上越多的越前，一样多的新的在前，没对上的不出现")
    func order() {
        let matches = [
            "old": PhotoMatch(words: ["机票", "北京"]),
            "new": PhotoMatch(words: ["机票"]),
            "newer": PhotoMatch(words: ["机票"]),
            "scene": PhotoMatch(scenes: ["cat": 0.4]),
        ]
        #expect(PhotoSearch.order(newestFirst: ["newer", "none", "new", "scene", "old"], matches: matches) == ["old", "newer", "new", "scene"])
    }

    @Test("摘出对上的那一行和前后一行；没有字要对时从头给，长的截断")
    func excerpt() {
        let text = "航班信息\nHND PEK\n确认号 K7Q2MX\n座位 12A\n行李 23kg"
        #expect(PhotoSearch.excerpt(text, around: ["k7q2mx"], limit: 100) == "HND PEK\n确认号 K7Q2MX\n座位 12A")
        #expect(PhotoSearch.excerpt(text, around: [], limit: 4) == "航班信息")
    }

    @Test("分类名不分大小写和下划线；手机不认识的单独说出来")
    func scenes() {
        let sorted = PhotoSearch.scenes(["Printed Page", "cat", "CAT", "unicorn"], in: ["cat", "printed_page"])
        #expect(sorted.known == ["printed_page", "cat"])
        #expect(sorted.unknown == ["unicorn"])
    }

    @Test("你在用的语言排前面，系统能认的其他语言一个不少")
    func languages() {
        let supported = ["en-US", "fr-FR", "zh-Hans", "zh-Hant", "ja-JP"]
        #expect(PhotoSearch.languages(supported, preferred: ["zh-Hans-JP", "ja-JP", "xx"]) == ["zh-Hans", "ja-JP", "en-US", "fr-FR", "zh-Hant"])
    }

    @Test("没认过的从新到旧排；改过的另算；相册里没了的要删掉")
    func plan() {
        let marks = [
            PhotoMark(asset: "c", taken: Date(timeIntervalSince1970: 3), version: 3),
            PhotoMark(asset: "b", taken: Date(timeIntervalSince1970: 2), version: 9),
            PhotoMark(asset: "a", taken: Date(timeIntervalSince1970: 1), version: 1),
        ]
        let plan = PhotoReadingPlan(newestFirst: marks, read: ["b": 2, "x": 1])
        #expect(plan.missing.map(\.asset) == ["c", "a"])
        #expect(plan.changed.map(\.asset) == ["b"])
        #expect(plan.deleted(seesEverything: true) == ["x"])
    }

    @Test("[reverse] 手机锁着、只准看几张时看不全相册，看不到的不当成删了")
    func planWithoutEverything() {
        let plan = PhotoReadingPlan(newestFirst: [], read: ["b": 2, "x": 1])
        #expect(plan.gone == ["b", "x"])
        #expect(plan.deleted(seesEverything: false).isEmpty)
    }

    @Test("认到哪了照实说：没开始、认到某天、全认完")
    func status() {
        let day = Date(timeIntervalSince1970: 1_741_000_000)
        #expect(PhotoReadingStatus(missing: 5, readBackTo: nil) == .notStarted)
        #expect(PhotoReadingStatus(missing: 5, readBackTo: day) == .readBackTo(day))
        #expect(PhotoReadingStatus(missing: 0, readBackTo: day) == .allRead)
    }
}

#if canImport(SQLite3)
@Suite("[PHOTOS] 认好的字只在这台手机上")
struct PhotoCatalogTests {
    private func place() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("photos-\(UUID().uuidString).sqlite")
    }

    private func mark(_ asset: String, version: Double = 1) -> PhotoMark {
        PhotoMark(asset: asset, taken: nil, version: version)
    }

    @Test("按字和画面都找得到，两种都对上的合在一起；问没有的什么也不给")
    func matches() throws {
        let file = place()
        defer { PhotoCatalog.remove(at: file) }
        let catalog = try PhotoCatalog(creatingAt: file)
        try catalog.keep(PhotoReadout(text: "确认号 K7Q\n2MX", scenes: ["document": 0.9]), for: mark("ticket"))
        try catalog.keep(PhotoReadout(text: "", scenes: ["cat": 0.8, "sofa": 0.3]), for: mark("cat"))
        #expect(try catalog.matches(words: ["k7q2mx", "Ｋ７Ｑ", "机票"], scenes: ["document"]) == ["ticket": PhotoMatch(words: ["k7q2mx", "Ｋ７Ｑ"], scenes: ["document": 0.9])])
        #expect(try catalog.matches(words: [], scenes: ["cat"]) == ["cat": PhotoMatch(scenes: ["cat": 0.8])])
        #expect(try catalog.matches(words: ["100%", "_", "' OR 1=1 --"], scenes: ["dog"]).isEmpty)
        #expect(try catalog.text(of: "ticket") == "确认号 K7Q\n2MX")
    }

    @Test("重新认过的换成新的，删掉的照片连字带画面一起删")
    func replacing() throws {
        let file = place()
        defer { PhotoCatalog.remove(at: file) }
        let catalog = try PhotoCatalog(creatingAt: file)
        try catalog.keep(PhotoReadout(text: "旧字", scenes: ["cat": 0.8]), for: mark("a"))
        try catalog.keep(PhotoReadout(text: "新字", scenes: ["dog": 0.7]), for: mark("a", version: 2))
        #expect(try catalog.versions() == ["a": 2])
        #expect(try catalog.matches(words: ["旧字"], scenes: ["cat"]).isEmpty)
        try catalog.forget(["a", "never-read"])
        #expect(try catalog.versions().isEmpty)
        #expect(try catalog.matches(words: ["新字"], scenes: ["dog"]).isEmpty)
    }

    @Test("关了再开还在；认到哪了只往回走；没建过或删掉以后就没有")
    func reopening() throws {
        let file = place()
        #expect(try PhotoCatalog.existing(at: file) == nil)
        do {
            let catalog = try PhotoCatalog(creatingAt: file)
            #expect(try catalog.readBackTo() == nil)
            try catalog.reached(Date(timeIntervalSince1970: 200))
            try catalog.reached(Date(timeIntervalSince1970: 100))
            try catalog.reached(Date(timeIntervalSince1970: 300))
            try catalog.keep(PhotoReadout(text: "字", scenes: [:]), for: mark("a"))
        }
        let again = try #require(try PhotoCatalog.existing(at: file))
        #expect(try again.readBackTo() == Date(timeIntervalSince1970: 100))
        #expect(try again.versions() == ["a": 1])
        PhotoCatalog.remove(at: file)
        #expect(try PhotoCatalog.existing(at: file) == nil)
    }
}
#endif
