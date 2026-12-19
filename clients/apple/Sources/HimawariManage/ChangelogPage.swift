import HimawariCore
import HimawariDesign
import SwiftUI

struct ChangelogDay: Equatable, Identifiable {
    let date: String
    let items: [String]

    var id: String { date }

    var when: Date? { try? Date(date, strategy: Date.ISO8601FormatStyle(timeZone: .current).year().month().day()) }
}

enum Changelog {
    static let noChange = "无"

    static func days(files: [(name: String, text: String)]) -> [ChangelogDay] {
        var byDate: [String: [(name: String, text: String)]] = [:]
        for file in files {
            guard let date = date(of: file.name) else { continue }
            let text = file.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty, text != noChange else { continue }
            byDate[date, default: []].append((file.name, text))
        }
        return byDate.keys.sorted(by: >).map { date in
            ChangelogDay(date: date, items: byDate[date, default: []].sorted { $0.name < $1.name }.map(\.text))
        }
    }

    static func date(of name: String) -> String? {
        let prefix = String(name.prefix(10))
        let parts = prefix.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              parts.allSatisfy({ $0.allSatisfy(\.isNumber) }) else { return nil }
        return prefix
    }

    static func bundled(_ bundle: Bundle = .module) -> [ChangelogDay] {
        guard let folder = bundle.url(forResource: "Changes", withExtension: nil),
              let names = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return [] }
        let files = names.filter { $0.hasSuffix(".txt") }.compactMap { name -> (name: String, text: String)? in
            guard let text = try? String(contentsOf: folder.appendingPathComponent(name), encoding: .utf8) else { return nil }
            return (name, text)
        }
        return days(files: files)
    }
}

struct ChangelogPage: View {
    let days: [ChangelogDay]

    init(days: [ChangelogDay] = Changelog.bundled()) {
        self.days = days
    }

    var body: some View {
        SettingsPage(title: M.changelogTitle) {
            if days.isEmpty {
                SettingsGroup(label: nil) {
                    SettingsRow(icon: nil, title: M.changelogEmpty)
                }
            }
            ForEach(days) { day in
                SettingsGroup(label: day.when.map { SystemDate.day($0) } ?? day.date) {
                    ForEach(Array(day.items.enumerated()), id: \.offset) { _, item in
                        SettingsRow(icon: nil, title: item)
                    }
                }
            }
        }
    }
}
