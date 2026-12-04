import { expect, it } from "vitest";
import {
  checkNotificationDelegates,
  findAsyncDelegates,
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
