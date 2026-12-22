import Foundation
@testable import HimawariCore
import Testing

@Suite struct ImageMemoryTests {
    private func picture(_ bytes: Int) -> Data { Data(repeating: 1, count: bytes) }

    @Test func scrollingThroughManyPicturesNeverHoldsMoreThanTheLimit() {
        var memory = ImageMemory(limit: 100)
        for index in 0..<1000 {
            memory.keep(picture(30), for: "p\(index)")
            #expect(memory.bytes <= 100)
        }
        #expect(memory.image("p999") != nil)
        #expect(memory.image("p0") == nil)
    }

    @Test func thePictureLookedAtLastStaysAndTheOneNobodyLookedAtGoes() {
        var memory = ImageMemory(limit: 100)
        memory.keep(picture(40), for: "a")
        memory.keep(picture(40), for: "b")
        #expect(memory.image("a") != nil)
        memory.keep(picture(40), for: "c")
        #expect(memory.image("b") == nil)
        #expect(memory.image("a") != nil)
        #expect(memory.image("c") != nil)
    }

    @Test func onePictureBiggerThanTheLimitIsStillShown() {
        var memory = ImageMemory(limit: 100)
        memory.keep(picture(40), for: "a")
        memory.keep(picture(500), for: "big")
        #expect(memory.image("big") == picture(500))
        #expect(memory.image("a") == nil)
        memory.keep(picture(10), for: "small")
        #expect(memory.bytes == 10)
    }

    @Test func keepingTheSamePictureTwiceCountsItOnce() {
        var memory = ImageMemory(limit: 100)
        memory.keep(picture(40), for: "a")
        memory.keep(picture(60), for: "a")
        #expect(memory.bytes == 60)
        #expect(memory.image("a") == picture(60))
    }

    @Test func onlyADataURLOfAPictureIsDecoded() async {
        #expect(await Data.decodedImage(from: "data:image/jpeg;base64,\(picture(3).base64EncodedString())") == picture(3))
        #expect(await Data.decodedImage(from: "data:text/plain;base64,AAAA") == nil)
        #expect(await Data.decodedImage(from: "not a picture, really") == nil)
    }

    @Test func forgottenPicturesGoAndTheRestStay() {
        var memory = ImageMemory(limit: 100)
        memory.keep(Data(count: 10), for: "run-a#1")
        memory.keep(Data(count: 20), for: "run-a#2")
        memory.keep(Data(count: 30), for: "run-b#1")
        memory.forget { $0.hasPrefix("run-a#") }
        #expect(memory.image("run-a#1") == nil)
        #expect(memory.image("run-a#2") == nil)
        #expect(memory.image("run-b#1")?.count == 30)
        #expect(memory.bytes == 30)
    }
}
