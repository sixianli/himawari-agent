import HimawariCore
import HimawariDesign
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

struct LocationPage: View {
    let model: SensesModel
    @State private var confirming = false
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase

    private let item = SenseItem.location

    var body: some View {
        GroupedPage(item.name) {
            Section {
                SenseSwitchRow(model: model, item: item) { on in await model.setSwitch(item, on: on) }
            } footer: {
                if model.state(item) == .serverPaused {
                    Text(SenseState.serverPaused.label).foregroundStyle(Color.hmMuted)
                }
            }
            if model.places.canRead {
                DayPlacesSections(places: model.places, day: nil)
                if model.places.canReadPastDays {
                    Section {
                        NavigationLink(L.text("places.past")) { PastPlacesPage(places: model.places) }
                            .accessibilityIdentifier("places-past")
                    }
                }
            } else {
                Section { SenseNote(text: L.text("places.serverTooOld")) }
            }
            keepSection
            if model.canDelete {
                Section {
                    Button(L.format("detail.deleteAll", item.name), role: .destructive) { confirming = true }
                        .foregroundStyle(Color.hmDanger)
                        .disabled(model.working == item)
                }
            }
        }
        .refreshable { await model.places.reload(nil) }
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            await model.places.keepLoaded(nil)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { model.reloadAlways() }
        }
        .confirmationDialog(L.format("detail.deleteConfirmTitle", item.name), isPresented: $confirming, titleVisibility: .visible) {
            Button(L.text("detail.delete"), role: .destructive) { Task { await model.deleteAll(item) } }
            Button(L.text("detail.cancel"), role: .cancel) {}
        } message: {
            Text(L.format("detail.deleteConfirmBody", item.name))
        }
    }

    @ViewBuilder
    private var keepSection: some View {
        let always = model.always[item]
        let retention = model.retention(item)
        if always != nil || retention != nil {
            Section {
                if let always {
                    Button { changeAlways() } label: {
                        LabeledContent {
                            Text(L.text(always ? "places.always" : "places.notAlways")).foregroundStyle(Color.hmMuted)
                        } label: {
                            Text(L.text("places.background")).foregroundStyle(Color.hmText)
                        }
                    }
                    .accessibilityIdentifier("places-background")
                }
                if let retention {
                    Picker(L.text("places.keepRoute"), selection: Binding(get: { retention.days }, set: { days in
                        Task { await model.setRetention(item, days: days) }
                    })) {
                        ForEach(PlaceText.retentionChoices(retention), id: \.self) { days in
                            Text(L.format("detail.days", days)).tag(days)
                        }
                    }
                    .tint(Color.hmMuted)
                }
            } header: {
                Text(L.text("detail.keepSection")).foregroundStyle(Color.hmMuted)
            } footer: {
                if always != nil { Text(L.text("places.alwaysNote")).foregroundStyle(Color.hmMuted) }
            }
        }
    }

    private func changeAlways() {
        guard model.alwaysNeedsSettings(item) else {
            Task { await model.requestAlways(item) }
            return
        }
        #if canImport(UIKit)
        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
        #endif
    }
}

struct DayPlacesPage: View {
    let places: PlacesModel
    let day: String

    var body: some View {
        GroupedPage(PlaceText.day(day)) {
            DayPlacesSections(places: places, day: day)
        }
        .refreshable { await places.reload(day) }
        .task { await places.keepLoaded(day) }
    }
}

struct DayPlacesSections: View {
    let places: PlacesModel
    let day: String?

    var body: some View {
        switch places.load(day) {
        case .loading:
            Section { ProgressView().frame(maxWidth: .infinity) }
        case .failed:
            Section { SenseNote(text: L.text("detail.loadFailed")) }
        case let .loaded(snapshot) where snapshot.places.isEmpty:
            Section { SenseNote(text: L.text(day == nil ? "places.nothingToday" : "places.nothingThatDay")) }
        case let .loaded(snapshot):
            Section {
                PlacesMap(places: snapshot.places, route: snapshot.route, height: PageLayout.dayMapHeight)
            }
            let groups = PlaceZoneGroup.grouped(snapshot.places, found: places.timeZones, phone: .current)
            let column = groups.flatMap { group in group.places.map { PlaceText.time($0, day: snapshot.day, in: group.timeZone) } }
            ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
                Section {
                    ForEach(group.places) { place in
                        row(place, group: group, snapshot: snapshot, column: column)
                    }
                } header: {
                    VStack(alignment: .leading, spacing: PageLayout.captionGap) {
                        if index == 0 {
                            Text(L.format(day == nil ? "places.today" : "places.thatDay", snapshot.places.count))
                        }
                        if group.shown { Text(PlaceText.zone(group.timeZone)).font(.footnote) }
                    }
                    .foregroundStyle(Color.hmMuted)
                }
            }
        }
    }

    private func row(_ place: DayPlace, group: PlaceZoneGroup, snapshot: DayPlacesSnapshot, column: [String]) -> some View {
        let note = PlaceText.note(
            place, day: snapshot.day, isLast: place.id == snapshot.places.last?.id, isToday: day == nil, in: group.timeZone
        )
        return NavigationLink {
            PlacePage(places: places, place: place, day: day, zone: group.timeZone, namesZone: group.shown)
        } label: {
            TimedRow(time: PlaceText.time(place, day: snapshot.day, in: group.timeZone), column: column, name: PlaceText.name(place), note: note)
        }
        .accessibilityIdentifier("place-row")
    }
}

struct TimedRow: View {
    let time: String
    var column: [String] = []
    let name: String
    let note: String?
    @ScaledMetric(relativeTo: .body) private var timeColumn = PageLayout.timeColumn

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: PageLayout.timeGap) {
                ZStack(alignment: .leadingFirstTextBaseline) {
                    ForEach(Array(Set(column)), id: \.self) { clock($0).hidden() }
                    clock(time)
                }
                .frame(minWidth: timeColumn, alignment: .leading)
                words
            }
            VStack(alignment: .leading, spacing: PageLayout.captionGap) {
                clock(time)
                words
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func clock(_ time: String) -> some View {
        Text(time)
            .font(.body)
            .monospacedDigit()
            .foregroundStyle(Color.hmMuted)
            .lineLimit(1)
            .fixedSize()
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: PageLayout.captionGap) {
            Text(name)
                .font(.body)
                .foregroundStyle(Color.hmText)
            if let note {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(Color.hmMuted)
            }
        }
    }
}

struct PlacePage: View {
    let places: PlacesModel
    let place: DayPlace
    let day: String?
    let zone: TimeZone
    let namesZone: Bool
    @State private var name: String
    @State private var draft = ""
    @State private var naming = false
    @State private var confirming = false
    @State private var failed = false
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss

    init(places: PlacesModel, place: DayPlace, day: String?, zone: TimeZone, namesZone: Bool) {
        self.places = places
        self.place = place
        self.day = day
        self.zone = zone
        self.namesZone = namesZone
        _name = State(initialValue: PlaceText.name(place))
    }

    var body: some View {
        DetailPage(name) {
            PlacesMap(places: [place], route: [], height: PageLayout.placeMapHeight)
        } facts: {
            DetailFact(L.text("places.arrived"), moment(place.arrived))
            DetailFact(L.text("places.departed"), moment(place.departed))
            address
        } actions: {
            if places.canName {
                Button(L.text("places.rename")) {
                    draft = name == L.text("row.place") ? "" : name
                    naming = true
                }
                .foregroundStyle(Color.hmText)
                .disabled(places.working)
            }
            Button(L.text("places.openMaps")) { if let url { openURL(url) } }
                .foregroundStyle(Color.hmText)
        } removal: {
            if places.canDelete {
                Button(L.text("places.deleteOne"), role: .destructive) { confirming = true }
                    .foregroundStyle(Color.hmDanger)
                    .disabled(places.working)
            }
        }
        .task { await places.findAddress(place) }
        .alert(L.text("places.rename"), isPresented: $naming) {
            TextField(L.text("places.namePrompt"), text: $draft)
            Button(L.text("detail.save"), action: rename)
            Button(L.text("detail.cancel"), role: .cancel) {}
        } message: {
            Text(L.text("places.nameNote"))
        }
        .confirmationDialog(L.text("places.deleteOneTitle"), isPresented: $confirming, titleVisibility: .visible) {
            Button(L.text("detail.delete"), role: .destructive, action: delete)
            Button(L.text("detail.cancel"), role: .cancel) {}
        } message: {
            Text(L.text("places.deleteOneBody"))
        }
        .alert(L.text("detail.failed"), isPresented: $failed) {}
    }

    @ViewBuilder
    private var address: some View {
        switch places.address(of: place) {
        case .looking:
            LabeledContent(L.text("places.address")) { ProgressView() }
        case let .found(text):
            DetailText(L.text("places.address"), text)
        case .unknown:
            DetailFact(L.text("places.address"), L.text("places.addressUnknown"))
        }
    }

    private func moment(_ date: Date?) -> String {
        guard let date else { return L.text("places.notRecorded") }
        let text = PlaceText.moment(date, in: zone)
        return namesZone ? L.format("places.inZone", text, PlaceText.zone(zone)) : text
    }

    private var url: URL? {
        var components = URLComponents(string: "https://maps.apple.com/")
        components?.queryItems = [
            URLQueryItem(name: "ll", value: String(format: "%.5f,%.5f", place.latitude, place.longitude)),
            URLQueryItem(name: "q", value: name),
        ]
        return components?.url
    }

    private func rename() {
        let typed = draft
        Task {
            do {
                try await places.name(place, typed, on: day)
                if case let .loaded(snapshot) = places.load(day), let now = snapshot.places.first(where: { !Set($0.recordIds).isDisjoint(with: place.recordIds) }) {
                    name = PlaceText.name(now)
                }
            } catch {
                failed = true
            }
        }
    }

    private func delete() {
        Task {
            do {
                try await places.delete(place, on: day)
                dismiss()
            } catch SensesGatewayError.confirmationCancelled {
            } catch {
                failed = true
            }
        }
    }
}

struct PastPlacesPage: View {
    let places: PlacesModel

    var body: some View {
        GroupedPage(L.text("places.past")) {
            switch places.pastDaysLoad {
            case .loading:
                Section { ProgressView().frame(maxWidth: .infinity) }
            case .failed:
                Section { SenseNote(text: L.text("detail.loadFailed")) }
            case .loaded where places.pastDays.isEmpty:
                Section { SenseNote(text: L.text("places.nothingPast")) }
            case .loaded:
                ForEach(PlaceMonth.grouped(places.pastDays)) { month in
                    Section {
                        ForEach(month.days) { day in
                            NavigationLink {
                                DayPlacesPage(places: places, day: day.day)
                            } label: {
                                LabeledContent {
                                    Text(L.format("places.count", day.places)).foregroundStyle(Color.hmMuted)
                                } label: {
                                    Text(PlaceText.day(day.day)).foregroundStyle(Color.hmText)
                                }
                            }
                            .accessibilityIdentifier("place-day")
                        }
                    } header: {
                        Text(PlaceText.month(month.month)).foregroundStyle(Color.hmMuted)
                    }
                }
                if let next = places.nextBefore {
                    Section {
                        ProgressView()
                            .frame(maxWidth: .infinity)
                            .task(id: next) { await places.loadMorePastDays() }
                    }
                }
            }
        }
        .refreshable { await places.loadPastDays() }
        .task { await places.loadPastDays() }
    }
}
