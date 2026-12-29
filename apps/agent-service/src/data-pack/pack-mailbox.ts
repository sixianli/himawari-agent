import type { ExportScope, openReadOnlyDatabase } from "@himawari-agent/persistence-sqlite";
import type { StoredMail } from "../production-own-mailbox.js";

type Database = ReturnType<typeof openReadOnlyDatabase>;

export interface MailRow {
  readonly id: string;
  readonly address: string;
  readonly sender: string;
  readonly conversation: string;
  readonly contentRef: string;
  readonly receivedAt: string;
}

export interface MailFileRow {
  readonly mailId: string;
  readonly position: number;
  readonly contentRef: string;
  readonly bytes: number;
}

export interface PackedMail extends Omit<MailRow, "contentRef"> {
  readonly from: string;
  readonly fromAddress: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly text: string | null;
  readonly truncated: boolean;
  readonly files: readonly { readonly name: string; readonly path: string | null }[];
}

export function listMails(database: Database, scope: ExportScope): readonly MailRow[] {
  return database
    .prepare(
      `SELECT id, address, sender, conversation, content_ref AS contentRef,
        received_at AS receivedAt
      FROM own_mails WHERE owner_id = @ownerId AND agent_id = @agentId
      ORDER BY received_at, id`,
    )
    .all({ ownerId: scope.ownerId, agentId: scope.agentId }) as MailRow[];
}

export function listMailFiles(database: Database, scope: ExportScope): readonly MailFileRow[] {
  return database
    .prepare(
      `SELECT f.mail_id AS mailId, f.position, f.content_ref AS contentRef, f.bytes
      FROM own_mail_files f JOIN own_mails m ON m.id = f.mail_id
      WHERE m.owner_id = @ownerId AND m.agent_id = @agentId
      ORDER BY m.received_at, m.id, f.position`,
    )
    .all({ ownerId: scope.ownerId, agentId: scope.agentId }) as MailFileRow[];
}

export function parseStoredMail(bytes: Uint8Array): StoredMail {
  return JSON.parse(new TextDecoder().decode(bytes)) as StoredMail;
}

export const mailDirection = ({ sender }: Pick<MailRow, "sender">) =>
  sender === "himawari" ? "寄出" : "收到";

export const mailTitle = ({ subject }: Pick<PackedMail, "subject">) =>
  subject.replace(/\s+/gu, " ").trim() || "（没有主题）";

export function mailBody({ text, truncated }: Pick<PackedMail, "text" | "truncated">): string {
  if (text === null) return "（这封信没有能读的正文）";
  return truncated ? `${text}\n\n（信太长，只存了前面这些）` : text;
}

export const mailPeople = (mail: PackedMail) =>
  [
    `从 ${mail.from === "" ? mail.fromAddress : `${mail.from} <${mail.fromAddress}>`}`,
    `寄给 ${[...mail.to, ...mail.cc].join("、")}`,
  ].join("，");

export function mailsMarkdown(
  mails: readonly PackedMail[],
  exportedAt: string,
  linkTo: (path: string) => string,
): string {
  return [
    "# Himawari 自己的邮箱",
    "",
    `到 ${exportedAt} 为止，共 ${mails.length} 封，新的在前。时间是世界时。`,
    "",
    ...mails
      .toReversed()
      .flatMap((mail) => [
        `## ${mailTitle(mail)}`,
        "",
        `${mail.receivedAt.slice(0, 16).replace("T", " ")} · ${mailDirection(mail)} · ${mailPeople(mail)}`,
        "",
        mailBody(mail),
        "",
        ...mail.files.map(({ name, path }) =>
          path === null ? `- ${name}（没放进来）` : `- [${name}](${linkTo(path)})`,
        ),
        ...(mail.files.length > 0 ? [""] : []),
      ]),
  ].join("\n");
}
