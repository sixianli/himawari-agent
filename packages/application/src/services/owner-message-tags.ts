import type { AgentId, MessageId, OwnerId, ThreadId } from "@himawari-agent/domain";
import {
  CHAT_NAMED_SKILL_ATTACHED,
  CHAT_NAMED_SKILL_FILES,
  CHAT_NAMED_SKILL_UNAVAILABLE,
  renderPrompt,
} from "@himawari-agent/prompt-catalog";
import type { ThreadRepositoryPort } from "../ports/threads.js";
import {
  ATTACHMENT_TAG,
  type AttachmentImage,
  type AttachmentLoader,
  expandAttachmentTags,
} from "./attachment-tags.js";
import {
  type PickedWords,
  taggedMessages,
  withoutReplyTags,
  withSkillTitles,
} from "./leading-tags.js";

const REPLY_QUOTE_LIMIT = 1000;
const PICKED_QUOTE_LIMIT = 8000;

export interface NamedSkill {
  readonly text: string;
  readonly files: readonly string[];
}

export interface NamedSkillPort {
  readNamedSkill(input: {
    readonly name: string;
    readonly runId: string;
  }): Promise<NamedSkill | undefined>;
}

export interface QuotedMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

export async function readQuotableMessage(
  threads: Pick<ThreadRepositoryPort, "readCommittedMessagesByIds">,
  input: {
    readonly ownerId: OwnerId;
    readonly agentId: AgentId;
    readonly threadId: ThreadId;
    readonly messageId: string;
  },
) {
  const { messageId, ...scope } = input;
  const [original] = await threads.readCommittedMessagesByIds({
    ...scope,
    messageIds: [messageId as MessageId],
  });
  if (!original || original.threadId !== input.threadId || original.internal) return undefined;
  if (original.role !== "owner" && original.role !== "agent") return undefined;
  const role: QuotedMessage["role"] = original.role === "owner" ? "user" : "assistant";
  return {
    role,
    contentRef: original.contentRef,
    dataClassification: original.dataClassification,
  };
}

export interface OwnerMessageSources {
  readonly attachment: AttachmentLoader;
  readonly quoted: (messageId: string) => Promise<QuotedMessage | undefined>;
  readonly skill: ((name: string) => Promise<NamedSkill | undefined>) | "name-only";
}

function plainWords(text: string, limit: number): string {
  const plain = withSkillTitles(withoutReplyTags(text), (title) => `[技能 ${title}]`)
    .replace(ATTACHMENT_TAG, (_tag, name: string) => `[附件 ${name}]`)
    .replaceAll("</reply-to>", "‹/reply-to›")
    .replaceAll("</user-selected>", "‹/user-selected›")
    .trim();
  return plain.length > limit ? `${plain.slice(0, limit)}…` : plain;
}

export function quotedWords(text: string): string {
  return plainWords(text, REPLY_QUOTE_LIMIT);
}

function shownQuote(quoted: QuotedMessage, picked: PickedWords | undefined): string {
  const words = picked
    ? plainWords(quoted.text.slice(picked.from, picked.until), PICKED_QUOTE_LIMIT)
    : "";
  return [
    `<reply-to role="${quoted.role}">`,
    quotedWords(quoted.text),
    ...(words ? [`<user-selected>\n${words}\n</user-selected>`] : []),
    "</reply-to>\n\n",
  ].join("\n");
}

function shownSkill(skill: NamedSkill | undefined): string {
  if (!skill) return CHAT_NAMED_SKILL_UNAVAILABLE.text;
  return [
    CHAT_NAMED_SKILL_ATTACHED.text,
    skill.text.replaceAll("</skill>", "‹/skill›").trim(),
    ...(skill.files.length > 0
      ? [renderPrompt(CHAT_NAMED_SKILL_FILES, { files: skill.files.join("、") })]
      : []),
  ].join("\n\n");
}

export async function expandOwnerMessages(
  text: string,
  sources: OwnerMessageSources,
  images?: AttachmentImage[],
): Promise<{ readonly text: string; readonly attachments: number }> {
  const parts: string[] = [];
  const attached = new Set<string>();
  let attachments = 0;
  let at = 0;
  const written = async (end?: number) => {
    const expanded = await expandAttachmentTags(text.slice(at, end), sources.attachment, images);
    attachments += expanded.tagCount;
    parts.push(expanded.text);
  };
  for (const { opening, start, end, replyTo, picked, skill } of taggedMessages(text)) {
    await written(start);
    at = end;
    parts.push(opening);
    const quoted = replyTo === undefined ? undefined : await sources.quoted(replyTo);
    if (quoted) parts.push(shownQuote(quoted, picked));
    if (!skill) continue;
    const attributes = `name="${skill.name}" title="${skill.title}"`;
    if (sources.skill === "name-only") {
      parts.push(`<skill ${attributes}/>\n`);
    } else if (attached.has(skill.name)) {
      parts.push(`<skill ${attributes}/>\n\n`);
    } else {
      attached.add(skill.name);
      const content = shownSkill(await sources.skill(skill.name));
      parts.push(`<skill ${attributes}>\n${content}\n</skill>\n\n`);
    }
  }
  await written();
  return { text: parts.join(""), attachments };
}
