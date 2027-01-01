import * as acceptance from "./acceptance.js";
import * as activity from "./activity.js";
import * as apps from "./apps.js";
import * as authorization from "./authorization.js";
import * as background from "./background.js";
import * as chat from "./chat.js";
import * as chatDeletion from "./chat-deletion.js";
import { trustedPromptTexts } from "./entry.js";
import * as evaluation from "./eval.js";
import * as files from "./files.js";
import * as inbox from "./inbox.js";
import * as judgment from "./judgment.js";
import * as looks from "./looks.js";
import * as memory from "./memory.js";
import * as messageEffort from "./message-effort.js";
import * as online from "./online.js";
import * as owed from "./owed.js";
import * as passwordAsks from "./password-asks.js";
import * as perception from "./perception.js";
import * as phone from "./phone.js";
import * as phoneApps from "./phone-apps.js";
import * as pictures from "./pictures.js";
import * as proactive from "./proactive.js";
import * as projectCoordinator from "./project-coordinator.js";
import * as projects from "./projects.js";
import * as realJobs from "./real-jobs.js";
import * as runEnding from "./run-ending.js";
import * as runtime from "./runtime.js";
import * as settings from "./settings.js";
import * as sitePost from "./site-post.js";
import * as skillTrials from "./skill-trials.js";
import * as skills from "./skills.js";
import * as soul from "./soul.js";
import * as subthreads from "./subthreads.js";
import * as toolRecovery from "./tool-recovery.js";
import * as tools from "./tools.js";
import * as trials from "./trials.js";
import * as view from "./view.js";

export const TRUSTED_PROMPT_TEXTS: readonly string[] = trustedPromptTexts(
  [
    acceptance,
    activity,
    apps,
    authorization,
    background,
    chat,
    chatDeletion,
    evaluation,
    files,
    inbox,
    judgment,
    looks,
    memory,
    messageEffort,
    online,
    perception,
    owed,
    passwordAsks,
    phone,
    phoneApps,
    pictures,
    proactive,
    projectCoordinator,
    projects,
    runEnding,
    runtime,
    settings,
    sitePost,
    realJobs,
    skillTrials,
    skills,
    soul,
    subthreads,
    toolRecovery,
    tools,
    trials,
    view,
  ].flatMap((module) => Object.values(module)),
);
