import { expect, it } from "vitest";
import {
  checkMainActorCallbacks,
  checkNotificationDelegates,
  findAsyncDelegates,
  findMainActorCallbacks,
} from "../../scripts/check-notification-delegate.mjs";

const crashed = `
    public nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        await handle(response)
    }
`;

const crashedWillPresent = `
    public nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        return []
    }
`;

const fixed = `
    public nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping @Sendable () -> Void
    ) {
        Task { @MainActor in completionHandler() }
    }
`;

it("rejects the async didReceive that aborted build 400 when a notification was tapped", () => {
  expect(findAsyncDelegates(crashed, "A.swift")).toHaveLength(1);
});

it("rejects the async willPresent form too", () => {
  expect(findAsyncDelegates(crashedWillPresent, "A.swift")).toHaveLength(1);
});

it("accepts the completion-handler form", () => {
  expect(findAsyncDelegates(fixed, "A.swift")).toEqual([]);
});

it("finds no async notification delegate in the iOS sources", () => {
  expect(checkNotificationDelegates()).toEqual([]);
});

const closedOnEveryNewPhoto = `
@MainActor
public final class PhotosCollector: NSObject, SenseCollector, @preconcurrency PHPhotoLibraryChangeObserver {
    public func photoLibraryDidChange(_ changeInstance: PHChange) { collect() }
}
`;

it("rejects the conformance that closed builds 525 and 526 on every new photo", () => {
  expect(findMainActorCallbacks(closedOnEveryNewPhoto, "A.swift")).toEqual([
    { file: "A.swift", name: "PHPhotoLibraryChangeObserver" },
  ]);
});

it("rejects the same conformance written with @MainActor or in an extension", () => {
  const source = "extension PhotosCollector: @MainActor PHPhotoLibraryChangeObserver {\n}";
  expect(findMainActorCallbacks(source, "A.swift")).toHaveLength(1);
});

it("accepts a nonisolated callback and a delegate documented to be called on the main thread", () => {
  const source = `
extension PhotosCollector: PHPhotoLibraryChangeObserver {
    public nonisolated func photoLibraryDidChange(_ changeInstance: PHChange) { Task { @MainActor in collect() } }
}
final class Locator: NSObject, @preconcurrency CLLocationManagerDelegate {}
struct Row: View, @MainActor Equatable {}
`;
  expect(findMainActorCallbacks(source, "A.swift")).toEqual([]);
});

it("accepts Bluetooth and call delegates only while they are given the main queue", () => {
  const board = (queue) =>
    `final class Board: NSObject, @preconcurrency CBCentralManagerDelegate {
    func find() { central = CBCentralManager(delegate: self, queue: ${queue}) }
}
extension Board: @preconcurrency CBPeripheralDelegate {}
`;
  expect(findMainActorCallbacks(board(".main"), "A.swift")).toEqual([]);
  expect(findMainActorCallbacks(board("radio"), "A.swift")).toHaveLength(2);
  const calls =
    "final class Calls: NSObject, @preconcurrency CXCallObserverDelegate {\n    func watch() { observer.setDelegate(self, queue: nil) }\n}";
  expect(findMainActorCallbacks(calls, "A.swift")).toHaveLength(1);
});

it("finds no main-actor conformance to an unlisted system callback in the Apple sources", () => {
  expect(checkMainActorCallbacks()).toEqual([]);
});
