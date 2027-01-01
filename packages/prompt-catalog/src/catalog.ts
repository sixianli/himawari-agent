import * as acceptanceEntries from "./acceptance.js";
import * as activityEntries from "./activity.js";
import * as appsEntries from "./apps.js";
import * as authorizationEntries from "./authorization.js";
import * as backgroundEntries from "./background.js";
import * as chatEntries from "./chat.js";
import * as chatDeletionEntries from "./chat-deletion.js";
import type { PromptEntry } from "./entry.js";
import * as evalEntries from "./eval.js";
import * as filesEntries from "./files.js";
import * as inboxEntries from "./inbox.js";
import * as judgmentEntries from "./judgment.js";
import * as lookEntries from "./looks.js";
import * as memoryEntries from "./memory.js";
import * as messageEffortEntries from "./message-effort.js";
import * as onlineEntries from "./online.js";
import * as owedEntries from "./owed.js";
import * as passwordAskEntries from "./password-asks.js";
import * as perceptionEntries from "./perception.js";
import * as phoneEntries from "./phone.js";
import * as phoneAppsEntries from "./phone-apps.js";
import * as picturesEntries from "./pictures.js";
import * as proactiveEntries from "./proactive.js";
import * as projectCoordinatorEntries from "./project-coordinator.js";
import * as projectsEntries from "./projects.js";
import * as realJobsEntries from "./real-jobs.js";
import * as runEndingEntries from "./run-ending.js";
import * as runtimeEntries from "./runtime.js";
import * as settingsEntries from "./settings.js";
import * as sitePostEntries from "./site-post.js";
import * as skillTrialsEntries from "./skill-trials.js";
import * as skillsEntries from "./skills.js";
import * as soulEntries from "./soul.js";
import * as subthreadsEntries from "./subthreads.js";
import * as toolRecoveryEntries from "./tool-recovery.js";
import * as toolsEntries from "./tools.js";
import * as trialsEntries from "./trials.js";
import * as viewEntries from "./view.js";

const ENTRY_FILES: readonly object[] = [
  acceptanceEntries,
  activityEntries,
  appsEntries,
  authorizationEntries,
  backgroundEntries,
  chatEntries,
  chatDeletionEntries,
  evalEntries,
  filesEntries,
  inboxEntries,
  judgmentEntries,
  lookEntries,
  memoryEntries,
  messageEffortEntries,
  onlineEntries,
  owedEntries,
  perceptionEntries,
  passwordAskEntries,
  phoneEntries,
  phoneAppsEntries,
  picturesEntries,
  proactiveEntries,
  projectCoordinatorEntries,
  projectsEntries,
  runEndingEntries,
  runtimeEntries,
  settingsEntries,
  sitePostEntries,
  realJobsEntries,
  skillTrialsEntries,
  skillsEntries,
  soulEntries,
  subthreadsEntries,
  toolRecoveryEntries,
  toolsEntries,
  trialsEntries,
  viewEntries,
];

function isPromptEntry(value: unknown): value is PromptEntry {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { id?: unknown }).id === "string" &&
    Array.isArray((value as { segments?: unknown }).segments)
  );
}

export function promptCatalogEntries(): readonly PromptEntry[] {
  return Object.freeze(
    ENTRY_FILES.flatMap((file): unknown[] => Object.values(file))
      .filter(isPromptEntry)
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)),
  );
}
