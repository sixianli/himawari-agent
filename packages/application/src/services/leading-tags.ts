const REPLY_TAG = String.raw`<reply to="([^"<>\s]*)"\/>\n?`;
const SKILL_TAG = String.raw`<skill name="([^"<>\s]*)" title="([^"<>\n]*)"\/>\n?`;
const MESSAGE_START = String.raw`<owner-message [^<>\n]*>\n|^`;
const LEADING_TAGS = new RegExp(`(${MESSAGE_START})(?:${REPLY_TAG})?(?:${SKILL_TAG})?`, "gu");
const REPLY_TAGS = new RegExp(REPLY_TAG, "gu");
const SKILL_TAGS = new RegExp(SKILL_TAG, "gu");

export interface LeadingTags {
  readonly replyTo?: string;
  readonly skill?: { readonly name: string; readonly title: string };
}

export interface TaggedMessage extends LeadingTags {
  readonly opening: string;
  readonly start: number;
  readonly end: number;
}

export function taggedMessages(text: string): readonly TaggedMessage[] {
  return [...text.matchAll(LEADING_TAGS)].map((match) => {
    const [tags, opening = "", replyTo, name, title] = match;
    return {
      opening,
      start: match.index,
      end: match.index + tags.length,
      ...(replyTo ? { replyTo } : {}),
      ...(name === undefined || title === undefined ? {} : { skill: { name, title } }),
    };
  });
}

export function splitLeadingTags(message: string): LeadingTags & { readonly rest: string } {
  const [first] = taggedMessages(message);
  if (first?.start !== 0 || first.opening !== "") return { rest: message };
  const { replyTo, skill } = first;
  return {
    ...(replyTo ? { replyTo } : {}),
    ...(skill ? { skill } : {}),
    rest: message.slice(first.end),
  };
}

export function withoutReplyTags(text: string): string {
  return text.replace(REPLY_TAGS, "");
}

export function withSkillTitles(text: string, shown: (title: string) => string): string {
  return text.replace(SKILL_TAGS, (_tag, _name, title: string) => shown(title));
}
