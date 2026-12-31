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
import * as memoryEntries from "./memory.js";
import * as messageEffortEntries from "./message-effort.js";
import * as onlineEntries from "./online.js";
import * as owedEntries from "./owed.js";
import * as passwordAskEntries from "./password-asks.js";
import * as perceptionEntries from "./perception.js";
import * as phoneEntries from "./phone.js";
import * as phoneAppsEntries from "./phone-apps.js";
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
    (
      [
        ...Object.values(acceptanceEntries),
        ...Object.values(activityEntries),
        ...Object.values(appsEntries),
        ...Object.values(authorizationEntries),
        ...Object.values(backgroundEntries),
        ...Object.values(chatEntries),
        ...Object.values(chatDeletionEntries),
        ...Object.values(evalEntries),
        ...Object.values(filesEntries),
        ...Object.values(inboxEntries),
        ...Object.values(judgmentEntries),
        ...Object.values(memoryEntries),
        ...Object.values(messageEffortEntries),
        ...Object.values(onlineEntries),
        ...Object.values(owedEntries),
        ...Object.values(perceptionEntries),
        ...Object.values(passwordAskEntries),
        ...Object.values(phoneEntries),
        ...Object.values(phoneAppsEntries),
        ...Object.values(proactiveEntries),
        ...Object.values(projectCoordinatorEntries),
        ...Object.values(projectsEntries),
        ...Object.values(runEndingEntries),
        ...Object.values(runtimeEntries),
        ...Object.values(settingsEntries),
        ...Object.values(sitePostEntries),
        ...Object.values(realJobsEntries),
        ...Object.values(skillTrialsEntries),
        ...Object.values(skillsEntries),
        ...Object.values(soulEntries),
        ...Object.values(subthreadsEntries),
        ...Object.values(toolRecoveryEntries),
        ...Object.values(toolsEntries),
        ...Object.values(trialsEntries),
        ...Object.values(viewEntries),
      ] as unknown[]
    )
      .filter(isPromptEntry)
      .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)),
  );
}
