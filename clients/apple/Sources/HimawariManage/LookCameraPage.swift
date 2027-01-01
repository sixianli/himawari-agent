#if os(iOS) || os(macOS)
import HimawariCore
import HimawariDesign
import PhotosUI
import SwiftUI

public struct LookStaging: Sendable {
    let finder: any LookFinding
    let lens: Data?

    public init(finder: any LookFinding, lens: Data?) {
        self.finder = finder
        self.lens = lens
    }
}

public extension EnvironmentValues {
    @Entry var lookStaging: LookStaging? = nil
}

private struct LookAimRing: View {
    var body: some View {
        RoundedRectangle(cornerRadius: LookLayout.aimRadius, style: .continuous)
            .strokeBorder(Color.hmText, lineWidth: LookLayout.aimWidth)
    }
}

private struct LookShownPhoto: View {
    let photo: LookPhoto

    var body: some View {
        LookPixels(photo.data)
            .accessibilityElement()
            .accessibilityLabel(Text(M.lookPhoto))
            .accessibilityAddTraits(.isImage)
    }
}

private struct LookFinder: View {
    let studio: LookStudio
    let lens: AnyView
    let open: Bool
    @State private var centred = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { proxy in
            content(side: min(proxy.size.width, proxy.size.height))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .aspectRatio(1, contentMode: .fit)
        .clipped()
        .animation(reduceMotion ? nil : .easeInOut(duration: LookLayout.bornSeconds), value: isBusy)
    }

    private var isBusy: Bool {
        switch studio.stage {
        case .drawing, .alive: true
        default: false
        }
    }

    private func content(side: CGFloat) -> some View {
        ZStack(alignment: .topLeading) {
            switch studio.stage {
            case .aiming, .reading(nil):
                lens
                if open {
                    LookAimRing()
                        .frame(width: side * LookLayout.aimShare, height: side * LookLayout.aimShare)
                        .offset(x: side * LookLayout.aimStart, y: side * LookLayout.aimStart)
                        .allowsHitTesting(false)
                }
            case let .reading(photo?):
                LookShownPhoto(photo: photo)
            case let .picked(photo, things, aimed):
                LookShownPhoto(photo: photo)
                ForEach(Array(things.enumerated()), id: \.element.id) { number, thing in
                    choice(thing, number: number + 1, isAimed: thing.id == aimed.id, side: side)
                }
            case let .drawing(photo, _):
                behind(photo)
            case let .alive(photo, living, place):
                behind(photo)
                figure(living, place: place, side: side)
            case let .stopped(photo, _):
                if let photo { behind(photo) }
            }
        }
        .frame(width: side, height: side, alignment: .topLeading)
    }

    private func behind(_ photo: LookPhoto) -> some View {
        LookShownPhoto(photo: photo)
            .blur(radius: LookLayout.blur)
            .overlay(Color.hmPage.opacity(LookLayout.dimmed))
    }

    private func choice(_ thing: LookThing, number: Int, isAimed: Bool, side: CGFloat) -> some View {
        Button { studio.aim(at: thing) } label: {
            ZStack {
                Color.clear
                if isAimed { LookAimRing() }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.pressable)
        .frame(width: side * thing.width, height: side * thing.height)
        .offset(x: side * thing.left, y: side * thing.top)
        .zIndex(-thing.width * thing.height)
        .accessibilityLabel(Text(M.lookThing(number)))
        .accessibilityAddTraits(isAimed ? .isSelected : [])
        .accessibilityIdentifier("look.thing.\(thing.id)")
    }

    private func figure(_ living: LivingLook, place: LookFrame, side: CGFloat) -> some View {
        let share = centred ? LookLayout.centredShare : place.side
        let left = centred ? LookLayout.centredStart : place.left
        let top = centred ? LookLayout.centredStart : place.top
        return LookFigure(living.shown)
            .frame(width: side * share, height: side * share)
            .offset(x: side * left, y: side * top)
            .accessibilityElement()
            .accessibilityLabel(Text(M.lookLiving))
            .accessibilityAddTraits(.isImage)
            .accessibilityIdentifier("look.alive")
            .transition(.opacity)
            .task(id: living.look.id) {
                try? await Task.sleep(for: .seconds(LookLayout.bornSeconds))
                guard !Task.isCancelled else { return }
                withAnimation(reduceMotion ? nil : .spring(duration: LookLayout.bornSeconds)) { centred = true }
            }
            .onDisappear { centred = false }
    }
}

struct LookCameraPage: View {
    let looks: Looks
    let staged: LookStaging?
    let close: (_ kept: Bool) -> Void
    @State private var studio: LookStudio
    @State private var album = false
    @State private var photo: PhotosPickerItem?
    #if os(iOS)
    @Environment(\.openURL) private var openURL
    @State private var camera = LookCamera()
    @State private var opening = LookCamera.Opening.waiting
    @State private var shooting = false
    #endif

    init(looks: Looks, staged: LookStaging?, close: @escaping (_ kept: Bool) -> Void) {
        self.looks = looks
        self.staged = staged
        self.close = close
        _studio = State(initialValue: LookStudio(looks: looks, finder: staged?.finder ?? SystemLookFinder()))
    }

    var body: some View {
        ReadingPage(color: .hmPage) {
            VStack(spacing: LookLayout.firstGap) {
                LookFinder(studio: studio, lens: lens, open: isOpen)
                words
            }
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .bottom) { buttons.padding() }
        .environment(\.colorScheme, .dark)
        #if os(iOS)
        .statusBarHidden()
        .task { await open() }
        #else
        .roomOnMac()
        #endif
        .photosPicker(isPresented: $album, selection: $photo, matching: .images)
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            Task { studio.picked(try? await item.loadTransferable(type: Data.self)) }
        }
        .onChange(of: studio.stage) { _, stage in announce(stage) }
        .onChange(of: studio.kept) { _, kept in
            if kept { close(true) }
        }
        .onDisappear { leave() }
        .sheet(isPresented: Binding(get: { studio.asks }, set: { if !$0 { studio.decline() } })) {
            LookAskSheet(company: looks.making?.company ?? "", agree: studio.agree, decline: studio.decline)
        }
    }

    private var isOpen: Bool {
        #if os(iOS)
        opening == .open
        #else
        false
        #endif
    }

    private var lens: AnyView {
        #if os(iOS)
        if let still = staged?.lens { return AnyView(LookPixels(still, fills: true)) }
        if opening == .open {
            return AnyView(
                LookLens(camera: camera)
                    .accessibilityElement()
                    .accessibilityLabel(Text(M.lookCamera))
                    .accessibilityAddTraits(.isImage)
            )
        }
        #endif
        return AnyView(Color.clear)
    }

    private var said: String {
        switch studio.stage {
        case .aiming: aiming
        case .reading: M.lookReading
        case let .picked(_, things, _): things.count > 1 ? M.lookWhichOne : M.lookThisOne
        case .drawing: M.lookDrawing
        case .alive: looks.couldNotChange ? M.lookNotChanged : M.lookHello
        case let .stopped(_, problem): M.lookProblem(problem)
        }
    }

    private var aiming: String {
        #if os(iOS)
        switch opening {
        case .waiting: ""
        case .open: M.lookAim
        case .notAllowed: M.lookCameraOff
        case .missing: M.lookNoCamera
        }
        #else
        M.lookChooseAPhoto
        #endif
    }

    private var words: some View {
        Text(said)
            .font(.title3.weight(.semibold))
            .foregroundStyle(Color.hmText)
            .multilineTextAlignment(.center)
            .padding(.horizontal)
            .accessibilityIdentifier("look.camera.words")
    }

    @ViewBuilder
    private var buttons: some View {
        switch studio.stage {
        case .aiming, .reading, .picked:
            #if os(iOS)
            shutterRow
            #else
            VStack(spacing: ButtonPairLayout.gap) {
                if isPicked { main(M.lookStart, id: "look.camera.shutter") { studio.bringToLife() } }
                other(M.lookAlbum, id: "look.camera.album") { album = true }
                other(M.cancel, id: "look.camera.cancel") { close(false) }
            }
            #endif
        case .drawing:
            other(M.cancel, id: "look.camera.cancel") { close(false) }
        case .alive:
            VStack(spacing: ButtonPairLayout.gap) {
                main(M.lookKeep, id: "look.camera.keep") { Task { await studio.keep() } }
                    .disabled(looks.choosing != nil)
                other(M.lookAnother, id: "look.camera.again") { studio.startOver() }
            }
        case let .stopped(_, problem):
            VStack(spacing: ButtonPairLayout.gap) {
                if problem.maySucceedAgain {
                    main(M.lookTryAgain, id: "look.camera.retry") { studio.tryAgain() }
                    other(M.lookAnother, id: "look.camera.again") { studio.startOver() }
                } else if [.unavailable, .monthUsedUp].contains(problem) {
                    main(M.close, id: "look.camera.cancel") { close(false) }
                } else {
                    main(M.lookAnother, id: "look.camera.again") { studio.startOver() }
                    other(M.cancel, id: "look.camera.cancel") { close(false) }
                }
            }
        }
    }

    #if os(iOS)
    private var shutterRow: some View {
        VStack(spacing: LookLayout.firstGap) {
            if opening == .notAllowed, case .aiming = studio.stage {
                main(M.lookOpenSettings, id: "look.camera.settings") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
            }
            HStack {
                Button { album = true } label: {
                    Icon(.photo, size: DesignTokens.IconSize.glassButton)
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .controlSize(.large)
                .accessibilityLabel(Text(M.lookAlbum))
                .accessibilityIdentifier("look.camera.album")
                .frame(maxWidth: .infinity, alignment: .leading)
                shutter
                Button(M.cancel) { close(false) }
                    .buttonStyle(.glass)
                    .controlSize(.large)
                    .accessibilityIdentifier("look.camera.cancel")
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
    }

    private var canShoot: Bool { isPicked || (studio.stage == .aiming && isOpen && !shooting) }

    private var shutter: some View {
        Button { press() } label: {
            Circle()
                .fill(canShoot ? Color.hmText : Color.hmFill)
                .padding(LookLayout.shutterRim + LookLayout.shutterGap)
                .overlay { Circle().strokeBorder(canShoot ? Color.hmText : Color.hmFill, lineWidth: LookLayout.shutterRim) }
                .frame(width: LookLayout.shutter, height: LookLayout.shutter)
                .contentShape(Circle())
        }
        .buttonStyle(.pressable)
        .disabled(!canShoot)
        .accessibilityLabel(Text(isPicked ? M.lookStart : M.lookShutter))
        .accessibilityIdentifier("look.camera.shutter")
    }

    private func press() {
        if isPicked { return studio.bringToLife() }
        guard !shooting else { return }
        shooting = true
        Task {
            var taken = staged?.lens
            if taken == nil { taken = await camera.shoot() }
            shooting = false
            studio.shot(taken)
        }
    }

    private func open() async {
        opening = staged?.lens == nil ? await camera.open() : .open
    }
    #endif

    private var isPicked: Bool {
        if case .picked = studio.stage { true } else { false }
    }

    private func main(_ title: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).frame(maxWidth: .infinity) }
            .prominentButton()
            .controlSize(.large)
            .accessibilityIdentifier(id)
    }

    private func other(_ title: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).frame(maxWidth: .infinity) }
            .prominentButton(.secondary)
            .controlSize(.large)
            .accessibilityIdentifier(id)
    }

    private func leave() {
        studio.leave()
        #if os(iOS)
        if staged?.lens == nil { camera.close() }
        #endif
    }

    private func announce(_ stage: LookStudio.Stage) {
        switch stage {
        case .drawing, .alive, .stopped: AccessibilityNotification.Announcement(said).post()
        case .aiming, .reading, .picked: break
        }
    }
}

private struct LookAskSheet: View {
    let company: String
    let agree: () -> Void
    let decline: () -> Void
    @ScaledMetric(relativeTo: .body) private var height = LookLayout.askHeight

    var body: some View {
        ReadingPage(color: .hmPage) {
            Text(M.lookAsk(company))
                .font(.body)
                .foregroundStyle(Color.hmText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
                .padding(.top)
        }
        .scrollBounceBehavior(.basedOnSize)
        .safeAreaInset(edge: .bottom) {
            VStack(spacing: ButtonPairLayout.gap) {
                Button(action: agree) { Text(M.lookAgree).frame(maxWidth: .infinity) }
                    .prominentButton()
                    .accessibilityIdentifier("look.ask.agree")
                Button(action: decline) { Text(M.lookDecline).frame(maxWidth: .infinity) }
                    .prominentButton(.secondary)
                    .accessibilityIdentifier("look.ask.decline")
            }
            .controlSize(.large)
            .padding()
        }
        .sheetHeights([.height(height)])
    }
}
#endif
