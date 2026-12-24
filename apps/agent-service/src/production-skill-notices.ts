import type { ThreadSkillNoticesPort } from "@himawari-agent/application";
import type { MessageSkillNoticeV3 } from "@himawari-agent/gateway-contracts";
import { answersOfRuns } from "./production-memory-notices.js";
import type { ProductionSkillBook } from "./production-skill-book.js";

export function skillNoticesReader(
  book: Pick<ProductionSkillBook, "scope" | "list" | "savedInRuns">,
): ThreadSkillNoticesPort {
  return {
    async notices({ ownerId, agentId, messages }) {
      const answers = answersOfRuns(messages);
      if (answers.size === 0 || ownerId !== book.scope.ownerId || agentId !== book.scope.agentId)
        return new Map();
      const saved = await book.savedInRuns([...answers.keys()]);
      if (saved.length === 0) return new Map();
      const skills = new Map(
        (await book.list()).flatMap((listing) =>
          listing.skill ? [[listing.skill.id, listing] as const] : [],
        ),
      );
      const notices = new Map<string, Map<string, MessageSkillNoticeV3>>();
      for (const { skillId, version, runId } of saved) {
        const answer = answers.get(runId);
        const skill = skills.get(skillId);
        if (!answer || !skill?.enabled || skill.version === null || skill.version < version)
          continue;
        const shown = notices.get(answer) ?? new Map<string, MessageSkillNoticeV3>();
        shown.set(skillId, { name: skill.name, title: skill.title, version });
        notices.set(answer, shown);
      }
      return new Map([...notices].map(([answer, shown]) => [answer, [...shown.values()]]));
    },
  };
}
