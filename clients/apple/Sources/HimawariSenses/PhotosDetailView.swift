import HimawariCore
import HimawariDesign
import SwiftUI

struct PhotosDetailView: View {
    let model: SensesModel
    var abilities: AnyView? = nil
    @Environment(\.scenePhase) private var scenePhase

    private let item = SenseItem.photos

    private struct ReadNeed: Equatable {
        let active: Bool
        let on: Bool
    }

    var body: some View {
        GroupedPage(item.name) {
            Section {
                SenseSwitchRow(model: model, item: item) { on in await model.setSwitch(item, on: on) }
            } footer: {
                if !on { Text(L.text("photos.off")).foregroundStyle(Color.hmMuted) }
            }
            if on {
                if let abilities { abilities }
                Section {
                    HealthRow(title: L.text("photos.words"), detail: L.text("photos.wordsWhen"), value: progress)
                        .accessibilityIdentifier("photos.words")
                } footer: {
                    Text(L.text("photos.wordsKept")).foregroundStyle(Color.hmMuted)
                }
            }
        }
        .refreshable { await model.loadPhotoReading() }
        .task(id: ReadNeed(active: scenePhase == .active, on: on)) {
            guard scenePhase == .active, on else { return }
            await model.loadPhotoReading()
        }
    }

    private var on: Bool { model.collecting(item) }

    private var progress: String? {
        switch model.photoReading {
        case .notStarted: L.text("photos.words.notStarted")
        case let .readBackTo(day): L.format("photos.words.readBackTo", day.formatted(.dateTime.year().month()))
        case .allRead: L.text("photos.words.allRead")
        case nil: nil
        }
    }
}
