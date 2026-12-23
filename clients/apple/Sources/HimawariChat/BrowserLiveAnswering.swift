import HimawariCore
import HimawariDesign
import SwiftUI
import UniformTypeIdentifiers

struct BrowserLiveAnchor: Equatable {
    let ask: String
    let rect: CGRect
}

struct BrowserLiveAnswering: View {
    let ask: BrowserLiveAsk
    let model: BrowserLiveModel

    var body: some View {
        switch ask.question {
        case let .choose(choices):
            BrowserLiveMenu(items: choices.map(item), closed: { answer(nil) })
        case let .moment(moment):
            BrowserLiveMomentPicker(moment: moment, answer: answer)
        case let .files(wanted):
            BrowserLiveFilePicker(
                wanted: wanted,
                answer: { files in Task { await model.answer(ask, files: files) } },
                failed: { notice in Task { await model.giveUp(ask, notice) } }
            )
        case .alert, .confirm, .prompt:
            EmptyView()
        }
    }

    private func item(_ choice: BrowserLiveAsk.Choice) -> BrowserLiveMenu.Item {
        BrowserLiveMenu.Item(title: choice.label, group: choice.group, disabled: choice.disabled, selected: choice.selected) { answer(choice.value) }
    }

    private func answer(_ value: String?) {
        Task { await model.answer(ask, with: value) }
    }
}

struct BrowserLiveDialog: ViewModifier {
    let model: BrowserLiveModel
    @State private var reply = ""
    @State private var closed: String?

    private var asking: BrowserLiveAsk? {
        guard let ask = model.ask, ask.isDialog, ask.id != closed else { return nil }
        return ask
    }

    func body(content: Content) -> some View {
        content
            .alert(
                asking?.host ?? "",
                isPresented: Binding(get: { asking != nil }, set: { if !$0 { closed = model.ask?.id } }),
                presenting: asking,
                actions: actions,
                message: { Text(Self.message($0)) }
            )
            .onChange(of: model.ask) { _, ask in
                if case let .prompt(_, typed) = ask?.question { reply = typed }
            }
    }

    @ViewBuilder
    private func actions(_ ask: BrowserLiveAsk) -> some View {
        switch ask.question {
        case .prompt:
            TextField("", text: $reply)
                .accessibilityLabel(Text(Self.message(ask)))
                .accessibilityIdentifier("browser.live.ask.reply")
            Button(L.text("browser.live.ask.cancel"), role: .cancel) { answer(ask, nil) }
            Button(L.text("common.ok")) { answer(ask, reply) }
        case .confirm:
            Button(L.text("browser.live.ask.cancel"), role: .cancel) { answer(ask, nil) }
            Button(L.text("common.ok")) { answer(ask, "") }
        default:
            Button(L.text("common.ok"), role: .cancel) { answer(ask, "") }
        }
    }

    private static func message(_ ask: BrowserLiveAsk) -> String {
        switch ask.question {
        case let .alert(message), let .confirm(message), let .prompt(message, _): message
        case .choose, .moment, .files: ""
        }
    }

    private func answer(_ ask: BrowserLiveAsk, _ value: String?) {
        Task { await model.answer(ask, with: value) }
    }
}

struct BrowserLiveMomentPicker: View {
    let moment: BrowserLiveMoment
    let answer: (String?) -> Void
    @State private var date: Date
    @State private var open = false
    @State private var chosen = false

    init(moment: BrowserLiveMoment, answer: @escaping (String?) -> Void) {
        self.moment = moment
        self.answer = answer
        _date = State(initialValue: moment.start(now: Date(), in: .current))
    }

    var body: some View {
        Color.clear
            .onAppear { open = true }
            .popover(isPresented: $open) {
                VStack(spacing: 8) {
                    picker
                    Button(L.text("browser.live.ask.done")) {
                        chosen = true
                        open = false
                    }
                    .prominentButton()
                    .accessibilityIdentifier("browser.live.ask.done")
                }
                .padding(12)
                .frame(minWidth: DesignTokens.Chat.liveCalendarWidth)
                .presentationCompactAdaptation(.popover)
            }
            .onChange(of: date) { chosen = true }
            .onChange(of: open) { was, now in
                if was, !now { answer(chosen ? moment.text(date) : nil) }
            }
    }

    private var picker: some View {
        styled
            .labelsHidden()
            .environment(\.timeZone, BrowserLiveMoment.pageZone)
            .environment(\.calendar, Self.pageCalendar)
            .accessibilityIdentifier("browser.live.ask.moment")
    }

    @ViewBuilder
    private var styled: some View {
        #if os(iOS)
        if moment.kind == .time {
            bounded.datePickerStyle(.wheel)
        } else {
            bounded.datePickerStyle(.graphical)
        }
        #else
        bounded.datePickerStyle(.graphical)
        #endif
    }

    @ViewBuilder
    private var bounded: some View {
        if let range = moment.range {
            DatePicker("", selection: $date, in: range, displayedComponents: components)
        } else {
            DatePicker("", selection: $date, displayedComponents: components)
        }
    }

    private var components: DatePickerComponents {
        switch moment.kind {
        case .date, .month: .date
        case .time: .hourAndMinute
        case .dateTime: [.date, .hourAndMinute]
        }
    }

    private static var pageCalendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = .current
        calendar.timeZone = BrowserLiveMoment.pageZone
        return calendar
    }
}

struct BrowserLiveFileKinds: Equatable {
    let types: [UTType]
    let images: Bool
    let movies: Bool

    init(accept: [String]) {
        let known = accept.compactMap(Self.type)
        types = known.isEmpty || known.count < accept.count ? [.item] : known
        images = accept.isEmpty || known.contains { $0.conforms(to: .image) }
        movies = accept.isEmpty || known.contains { $0.conforms(to: .movie) }
    }

    private static func type(_ token: String) -> UTType? {
        switch token {
        case "image/*": .image
        case "video/*": .movie
        case "audio/*": .audio
        case "*/*": .item
        default: token.hasPrefix(".") ? UTType(filenameExtension: String(token.dropFirst())) : UTType(mimeType: token)
        }
    }
}

enum BrowserLiveFileReader {
    @concurrent
    static func read(_ url: URL, limit: Int) async -> Result<BrowserLiveFile, BrowserLiveFileFailure> {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
        guard size <= limit else { return .failure(.tooBig) }
        guard let data = try? Data(contentsOf: url) else { return .failure(.unreadable) }
        return .success(BrowserLiveFile(name: url.lastPathComponent, data: data))
    }

    #if os(iOS)
    @concurrent
    static func photo(_ image: UIImage, name: String) async -> Result<BrowserLiveFile, BrowserLiveFileFailure> {
        guard let data = image.jpegData(compressionQuality: AttachReader.jpegQuality) else { return .failure(.unreadable) }
        return .success(BrowserLiveFile(name: "\(name).jpeg", data: data))
    }
    #endif
}

enum BrowserLiveFileFailure: Error {
    case tooBig
    case unreadable
}

struct BrowserLiveFilePicker: View {
    let wanted: BrowserLiveAsk.Files
    let answer: ([BrowserLiveFile]) -> Void
    let failed: (BrowserLiveModel.Notice) -> Void
    @State private var filesOpen = false
    @State private var reading = false
    #if os(iOS)
    @State private var libraryOpen = false
    @State private var cameraOpen = false
    @State private var picked = false
    #endif

    private var kinds: BrowserLiveFileKinds { BrowserLiveFileKinds(accept: wanted.accept) }

    var body: some View {
        opener
            .overlay { if reading { ProgressView() } }
            .fileImporter(
                isPresented: $filesOpen,
                allowedContentTypes: kinds.types,
                allowsMultipleSelection: wanted.multiple,
                onCompletion: { result in
                    switch result {
                    case let .success(urls): take(urls) { url, limit in await BrowserLiveFileReader.read(url, limit: limit) }
                    case .failure: failed(.notFilled)
                    }
                },
                onCancellation: { answer([]) }
            )
    }

    private func take<Source>(
        _ sources: [Source],
        read: @escaping @MainActor (Source, Int) async -> Result<BrowserLiveFile, BrowserLiveFileFailure>
    ) {
        reading = true
        Task {
            var files: [Result<BrowserLiveFile, BrowserLiveFileFailure>] = []
            for source in sources { files.append(await read(source, wanted.maxBytes)) }
            reading = false
            give(files)
        }
    }

    private func give(_ files: [Result<BrowserLiveFile, BrowserLiveFileFailure>]) {
        var ready: [BrowserLiveFile] = []
        for file in files {
            switch file {
            case let .success(file): ready.append(file)
            case .failure(.tooBig): return failed(.fileTooBig(wanted.maxBytes))
            case .failure(.unreadable): return failed(.notFilled)
            }
        }
        answer(ready)
    }

    #if os(iOS)
    @ViewBuilder
    private var opener: some View {
        if kinds.images || kinds.movies {
            BrowserLiveMenu(items: sources, closed: { if !libraryOpen, !cameraOpen, !filesOpen, !picked { answer([]) } })
                .sheet(isPresented: $libraryOpen, onDismiss: { if !picked { answer([]) } }) {
                    BrowserLivePhotoLibrary(kinds: kinds, multiple: wanted.multiple) { providers in
                        picked = !providers.isEmpty
                        libraryOpen = false
                        guard picked else { return }
                        take(providers) { provider, limit in await BrowserLivePhotoLibrary.read(provider, limit: limit) }
                    }
                    .ignoresSafeArea()
                }
                .fullScreenCover(isPresented: $cameraOpen, onDismiss: { if !picked { answer([]) } }) {
                    CameraPicker { image in
                        picked = image != nil
                        cameraOpen = false
                        guard let image else { return }
                        let name = L.text("attach.camera")
                        take([image]) { image, _ in await BrowserLiveFileReader.photo(image, name: name) }
                    }
                    .ignoresSafeArea()
                }
        } else {
            Color.clear.onAppear { filesOpen = true }
        }
    }

    private var sources: [BrowserLiveMenu.Item] {
        var items = [BrowserLiveMenu.Item(title: L.text("browser.live.ask.library")) { libraryOpen = true }]
        if kinds.images, UIImagePickerController.isSourceTypeAvailable(.camera) {
            items.append(BrowserLiveMenu.Item(title: L.text("attach.camera")) { cameraOpen = true })
        }
        items.append(BrowserLiveMenu.Item(title: L.text("browser.live.ask.files")) { filesOpen = true })
        return items
    }
    #else
    private var opener: some View {
        Color.clear.onAppear { filesOpen = true }
    }
    #endif
}
