import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DIRECTORIES = [
  "clients/apple/Sources/HimawariShell",
  "clients/apple/Sources/HimawariListen",
];

export function findAsyncDelegates(source, file) {
  const flat = source.replace(/\s+/gu, " ");
  const found = [];
  const pattern = /func userNotificationCenter\(.*?\)\s*(async[^{]*)\{/gu;
  for (let match = pattern.exec(flat); match; match = pattern.exec(flat)) {
    if (/\bwithCompletionHandler\b/u.test(match[0])) continue;
    found.push({ file, text: match[0].slice(0, 120) });
  }
  return found;
}

const APPLE_SOURCES = "clients/apple/Sources";

export const CALLED_ON_THE_MAIN_THREAD = {
  CLLocationManagerDelegate:
    "Core Location calls back on the run loop of the thread that made the manager, and these classes make it on the main actor",
  Equatable: "not a callback: SwiftUI compares views on the main actor",
  CNContactViewControllerDelegate:
    "a view controller's delegate, called by UIKit on the main thread",
  UIEditMenuInteractionDelegate:
    "UIEditMenuInteraction is a @MainActor class and UIKit is used only from the main thread; the delegate returns the menu to it synchronously",
};

export const CALLED_ON_THE_QUEUE_IT_WAS_GIVEN = {
  CBCentralManagerDelegate: /\bCBCentralManager\(delegate:/gu,
  CBPeripheralDelegate: /\bCBCentralManager\(delegate:/gu,
  CXCallObserverDelegate: /\bsetDelegate\(/gu,
};

function givenTheMainQueue(source, name) {
  const given = CALLED_ON_THE_QUEUE_IT_WAS_GIVEN[name];
  if (!given) return false;
  const calls = [...source.matchAll(given)].map(({ index }) =>
    source.slice(index, source.indexOf("\n", index)),
  );
  return calls.length > 0 && calls.every((call) => /\bqueue: \.main\b/u.test(call));
}

export function findMainActorCallbacks(source, file) {
  const found = [];
  const declarations = /\b(?:class|struct|enum|actor|extension)\s+[^{}]*\{/gu;
  for (const [declaration] of source.matchAll(declarations)) {
    for (const [, name] of declaration.matchAll(/[:,]\s*@(?:preconcurrency|MainActor)\s+(\w+)/gu)) {
      if (Object.hasOwn(CALLED_ON_THE_MAIN_THREAD, name)) continue;
      if (givenTheMainQueue(source, name)) continue;
      found.push({ file, name });
    }
  }
  return found;
}

export function checkMainActorCallbacks(base = root) {
  return swiftFiles(path.join(base, APPLE_SOURCES)).flatMap((file) =>
    findMainActorCallbacks(readFileSync(file, "utf8"), path.relative(base, file)),
  );
}

function swiftFiles(directory) {
  const result = [];
  for (const name of readdirSync(directory)) {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) result.push(...swiftFiles(full));
    else if (name.endsWith(".swift")) result.push(full);
  }
  return result;
}

export function checkNotificationDelegates(base = root) {
  const problems = [];
  for (const directory of DIRECTORIES) {
    for (const file of swiftFiles(path.join(base, directory))) {
      problems.push(...findAsyncDelegates(readFileSync(file, "utf8"), path.relative(base, file)));
    }
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkNotificationDelegates();
  for (const p of problems) console.error(`NOTIFICATION_DELEGATE_ASYNC ${p.file}: ${p.text}`);
  if (problems.length > 0) {
    console.error(
      "iOS notification delegate methods must use the withCompletionHandler form and call the handler from a MainActor task: the async form calls UIKit's snapshot update from a background thread and the app aborts (I-261202).",
    );
    process.exitCode = 1;
  }
  const callbacks = checkMainActorCallbacks();
  for (const { file, name } of callbacks) console.error(`MAIN_ACTOR_CALLBACK ${file}: ${name}`);
  if (callbacks.length > 0) {
    console.error(
      "The system may call these protocols on a background thread, and a main-actor conformance then aborts the App (PHPhotoLibraryChangeObserver did on every new photo). Write the method as nonisolated and hop with Task { @MainActor in … }; only a protocol documented to call back on the main thread may be added to CALLED_ON_THE_MAIN_THREAD.",
    );
    process.exitCode = 1;
  }
}
