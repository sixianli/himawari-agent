import Foundation
import HimawariCore
import HimawariDesign
import SwiftUI

struct OnlineComputerRecord: View {
    let store: ChatStore
    let subthread: BackgroundWork.Subthread

    var body: some View {
        group("online.sent", sent)
        if let computer {
            if let traffic = computer.traffic {
                group("online.sites", sites(traffic, only: computer.onlyTheseSites))
                group("online.blocked", traffic.blocked.enumerated().map { blocked($0.offset, $0.element) })
                if traffic.more { note("online.more") }
            } else {
                note("online.sites.unreadable")
            }
            group("online.back", back(computer))
            if computer.putAway { note("online.putAway") }
        } else if store.unreadableOnlineComputers.contains(subthread.subthreadId) {
            Section {
                Text(L.text("online.unreadable"))
                    .foregroundStyle(Color.hmMuted)
                    .accessibilityIdentifier("online.unreadable")
                Button(L.text("tasks.round.retry")) {
                    Task { await store.loadOnlineComputer(subthread.subthreadId) }
                }
            }
        } else {
            Section {
                ProgressView()
                    .frame(maxWidth: .infinity)
            }
        }
    }

    private var computer: OnlineComputer? { store.onlineComputers[subthread.subthreadId] }

    private var sent: [OnlineRow] {
        let words = subthread.exchangesInOrder
            .filter { $0.direction == .toSubthread }
            .enumerated()
            .map { index, exchange in
                OnlineRow(id: "words:\(index)", icon: .fileText, title: L.text(index == 0 ? "online.words" : "online.words.later"), detail: exchange.text, folds: true)
            }
        let files = (computer?.files ?? []).enumerated().map { index, file in
            OnlineRow(id: "file:\(index)", icon: FileType.icon(forName: file.name), title: file.name, detail: L.text(because(file.because)))
        }
        return files + words
    }

    private func because(_ because: OnlineComputer.File.Because) -> String {
        switch because {
        case .agreed: "online.file.agreed"
        case .attached: "online.file.attached"
        case .fromOnline: "online.file.fromOnline"
        }
    }

    private func sites(_ traffic: OnlineComputer.Traffic, only: [String]) -> [OnlineRow] {
        traffic.sites.map { site in
            let key = site.agreed ? "online.site.agreed" : site.submitted ? "online.site.submitted" : only.contains(site.host) ? "online.site.only" : "online.site.looked"
            return OnlineRow(id: "site:\(site.host)", service: .site(site.host), icon: .world, title: site.host, detail: L.text(key))
        }
    }

    private func blocked(_ index: Int, _ request: OnlineComputer.Blocked) -> OnlineRow {
        let key = switch request.reason {
        case .leavesSomethingBehind: "online.blocked.leaves"
        case .notJudged: "online.blocked.notJudged"
        case .bodyNotShown: "online.blocked.body"
        case .siteNotAllowed: "online.blocked.site"
        }
        return OnlineRow(id: "blocked:\(index)", icon: .shieldLock, title: request.host + (request.path ?? ""), detail: L.text(key))
    }

    private func back(_ computer: OnlineComputer) -> [OnlineRow] {
        let files = computer.back.enumerated().map { index, file in
            let name = (file.path as NSString).lastPathComponent
            return OnlineRow(id: "back:\(index)", icon: FileType.icon(forName: name), title: name, detail: FileType.describe(name: name, bytes: file.sizeBytes))
        }
        let said = subthread.exchangesInOrder.last { $0.direction == .toMain && $0.kind == .result }.map {
            [OnlineRow(id: "said", icon: .fileText, title: L.text("online.said"), detail: $0.text, folds: true)]
        } ?? []
        let left = computer.left.enumerated().map { index, file in
            OnlineRow(id: "left:\(index)", icon: .alertCircle, title: file.name, detail: L.format("online.left", file.reason))
        }
        return files + said + left
    }

    @ViewBuilder
    private func group(_ title: String, _ rows: [OnlineRow]) -> some View {
        if !rows.isEmpty {
            Section {
                ForEach(rows) { $0 }
            } header: {
                Text(L.text(title)).foregroundStyle(Color.hmMuted)
            }
        }
    }

    private func note(_ key: String) -> some View {
        Section {
            Text(L.text(key))
                .foregroundStyle(Color.hmMuted)
                .accessibilityIdentifier(key)
        }
    }
}

private struct OnlineComputerReading: Equatable {
    let subthreadId: String?
    let updatedAt: Date?
}

extension View {
    func loadsOnlineComputer(of subthread: BackgroundWork.Subthread?, in store: ChatStore) -> some View {
        task(id: OnlineComputerReading(subthreadId: subthread?.subthreadId, updatedAt: subthread?.updatedAt)) {
            guard let subthread, subthread.onlineComputer == true else { return }
            await store.loadOnlineComputer(subthread.subthreadId)
        }
    }
}

struct OnlineRow: View, Identifiable {
    let id: String
    var service: OutsideService? = nil
    let icon: IconName
    let title: String
    let detail: String
    var folds = false

    var body: some View {
        HStack(alignment: .top, spacing: DesignTokens.Size.rowGap) {
            if let service {
                ServiceLogo(service, fallback: icon)
            } else {
                Icon(icon, size: DesignTokens.IconSize.listRow)
                    .foregroundStyle(Color.hmText)
            }
            VStack(alignment: .leading, spacing: DesignTokens.Chat.backgroundRowLineGap) {
                Text(title)
                    .foregroundStyle(Color.hmText)
                if folds {
                    FoldedText(detail, lines: Int(DesignTokens.Chat.stepFieldLines))
                } else {
                    Text(detail)
                        .font(.footnote)
                        .foregroundStyle(Color.hmMuted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: folds ? .contain : .combine)
    }
}
