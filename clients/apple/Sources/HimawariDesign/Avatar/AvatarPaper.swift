#if os(iOS) || os(macOS)
import CoreGraphics
import Foundation
import HimawariCore
import SceneKit
import simd

struct AvatarPaperStance: Equatable {
    static let share = 0.94
    static let makesRoom = 0.8
    static let mostTurn = 0.2
    static let mostTilt = 0.08
    static let mostLean = 0.12
    static let mostStretch = 0.07

    var tall: Double
    var wide: Double
    var lean: Double
    var turn: Double
    var tilt: Double

    init(_ pose: AvatarPose) {
        let risen = pose.bodyPosition.y + pose.rootY
        let stretch = Self.held(risen * 0.16, Self.mostStretch)
        let share = Self.share * (1 - Self.makesRoom * pose.bodyShrink)
        tall = share * pose.bodyScale.y * (1 + stretch)
        wide = share * pose.bodyScale.x * (1 - stretch / 2)
        lean = Self.held(pose.bodyRotation.z * 0.45 - pose.bodyPosition.x * 0.2, Self.mostLean)
        turn = Self.held(pose.bodyRotation.y * 0.5 + pose.headRotation.y * 0.8, Self.mostTurn)
        tilt = Self.held(pose.bodyRotation.x * 0.3, Self.mostTilt)
    }

    private static func held(_ value: Double, _ most: Double) -> Double { min(most, max(-most, value)) }
}

struct AvatarPaperFade: Equatable {
    static let seconds = 0.15
    static let talkingSeconds = 0.07

    private(set) var shown: LookPicture
    private(set) var leaving: LookPicture?
    private var since = 0.0
    private var lasts = seconds

    init(_ picture: LookPicture) {
        shown = picture
    }

    mutating func show(_ picture: LookPicture, at time: Double, talking: Bool) {
        if picture != shown {
            leaving = shown
            shown = picture
            since = time
            lasts = talking ? Self.talkingSeconds : Self.seconds
        }
        if progress(at: time) >= 1 { leaving = nil }
    }

    mutating func settle(on picture: LookPicture) {
        shown = picture
        leaving = nil
    }

    private func progress(at time: Double) -> Double { leaving == nil ? 1 : min(1, max(0, (time - since) / lasts)) }

    func opacity(at time: Double) -> Double { min(1, progress(at: time) / 0.6) }

    func leavingOpacity(at time: Double) -> Double { min(1, (1 - progress(at: time)) / 0.4) }
}

extension LookPicture {
    static let mouthOpens = 0.18
    static let mouthIsWide = 0.52

    init(_ pose: AvatarPose) {
        switch pose.mood {
        case .idle, .preparing, .stopped:
            self = Self.eyesAreShut(pose) ? .blink : .idle
        case .listening: self = .listen
        case .thinking: self = .think
        case .working:
            if let gift = pose.errand?.gift, !gift.isHeld {
                self = .hold
            } else {
                self = Self.eyesAreShut(pose) ? .blink : .idle
            }
        case .answering:
            self = pose.face.open < Self.mouthOpens ? .idle : pose.face.open < Self.mouthIsWide ? .talk1 : .talk2
        case .waiting: self = .ask
        case .finished: self = .cheer
        case .failed: self = .sad
        case .offline: self = .sleep
        }
    }

    private static func eyesAreShut(_ pose: AvatarPose) -> Bool {
        pose.eyes.allSatisfy { $0.isHidden || $0.squeeze > 0.5 }
    }
}

final class AvatarPaper {
    static let overdraw = 0.06
    static let height = 2 * Double(AvatarScene.cameraDistance) * tan(AvatarScene.fieldOfView / 2 * Double.pi / 180)
    static let largestPicture = 720

    typealias Read = (URL, Int) -> CGImage?

    let look: ShownLook
    let node = SCNNode()
    private let sheets: [(node: SCNNode, material: SCNMaterial)]
    private let side: Int
    private let read: Read
    private var fade: AvatarPaperFade?
    private var drawn: [URL?] = [nil, nil]

    init(_ look: ShownLook, pixels: Int, read: @escaping Read = LookImages.read) {
        self.look = look
        self.read = read
        side = min(Self.largestPicture, pixels)
        sheets = (0 ..< 2).map { AvatarScene.glowPlane(nil, size: CGFloat(Self.height), z: 0, order: $0 + 1) }
        for (sheet, material) in sheets {
            sheet.simdPosition = SIMD3(0, Float(Self.height / 2), 0)
            material.diffuse.mipFilter = .linear
            material.diffuse.wrapS = .clamp
            material.diffuse.wrapT = .clamp
            node.addChildNode(sheet)
        }
    }

    var picture: LookPicture? { fade?.shown }

    func show(_ pose: AvatarPose, cameraHeight: Double, settled: Bool) {
        let wanted = LookPicture(pose)
        var next = fade ?? AvatarPaperFade(wanted)
        if settled {
            next.settle(on: wanted)
        } else {
            next.show(wanted, at: pose.time, talking: pose.mood == .answering)
        }
        fade = next
        put(next.leaving, on: 0, opacity: next.leavingOpacity(at: pose.time))
        put(next.shown, on: 1, opacity: next.opacity(at: pose.time))
        let stance = AvatarPaperStance(pose)
        node.simdPosition = SIMD3(0, Float(cameraHeight - Self.height / 2 - Self.overdraw), 0)
        node.turn(SIMD3(Float(stance.tilt), Float(stance.turn), Float(stance.lean)))
        node.simdScale = SIMD3(Float(stance.wide), Float(stance.tall), 1)
    }

    private func put(_ picture: LookPicture?, on index: Int, opacity: Double) {
        let (sheet, material) = sheets[index]
        guard let file = picture.flatMap(look.file), let image = read(file, side) else {
            sheet.isHidden = true
            return
        }
        sheet.isHidden = false
        sheet.opacity = CGFloat(opacity)
        guard drawn[index] != file else { return }
        drawn[index] = file
        material.diffuse.contents = image
    }
}
#endif
