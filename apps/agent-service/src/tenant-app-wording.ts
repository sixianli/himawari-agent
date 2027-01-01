import {
  type AuthorityFence,
  createProactiveSeal,
  type JudgmentPort,
  type OwnerPreferenceLocale,
} from "@himawari-agent/application";
import { stableErrorCode, writeServiceDiagnostic } from "@himawari-agent/platform-node";
import { AppCallWording } from "./app-call-wording.js";
import { AppThingNames, sealedAppThingNames } from "./app-thing-names.js";
import { type AppToolEffects, appToolNotes, configuredAppToolEffects } from "./app-tool-effects.js";
import { ownerActionHoldSeconds } from "./owner-scope-authorization.js";
import type { TenantContext } from "./tenant-runtime-parts.js";

export function startAppCallWords(
  tenant: TenantContext,
  needs: {
    readonly authority: () => AuthorityFence;
    readonly judge: JudgmentPort | undefined;
    readonly readLocale: () => Promise<OwnerPreferenceLocale | null>;
  },
): { readonly appEffects: AppToolEffects; readonly appWording: AppCallWording } {
  const { configuration, repository, clock, parts, payloads, protector, ids, errorOutput } = tenant;
  const notes = appToolNotes({
    configuration,
    state: repository,
    authority: needs.authority,
    clock,
  });
  const appEffects = configuredAppToolEffects({ judge: needs.judge, notes });
  const appWording = new AppCallWording({
    write: async (prompt, key) => {
      const write = parts.runs?.writeAppToolWords;
      if (!write) throw new Error("APP_TOOL_WORDS_MODEL_UNAVAILABLE");
      return write(prompt, key);
    },
    notes,
    names: new AppThingNames(
      sealedAppThingNames({
        configuration,
        notes,
        seal: createProactiveSeal({ payloads, protector, ids }),
        clock,
      }),
    ),
    readLocale: needs.readLocale,
    holdSeconds: ownerActionHoldSeconds(repository, configuration),
    onFailure: (error) =>
      writeServiceDiagnostic(errorOutput, {
        component: "agent-service",
        event: "app-tool-words.failed",
        code: stableErrorCode(error),
      }),
  });
  parts.appToolsListed = (app, listed) => {
    void appEffects.readAhead(app, listed);
    void appWording.readAhead(app, listed);
  };
  parts.appWording = appWording;
  return { appEffects, appWording };
}
