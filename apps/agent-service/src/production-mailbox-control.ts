import {
  ApplicationPortError,
  type ClockPort,
  PORT_ERROR_CODES,
  type VaultService,
} from "@himawari-agent/application";
import type {
  GatewayV2Command,
  GatewayV2Query,
  GatewayV2Snapshot,
} from "@himawari-agent/gateway-contracts";
import {
  MAILBOX_LIST_LIMIT,
  MAILBOX_NAME_LIMIT,
  MAILBOX_TEXT_LIMIT,
} from "@himawari-agent/gateway-contracts";
import type { DomainExpiry } from "./domain-expiry.js";
import type { OwnMailSignature } from "./production-own-mail-sending.js";
import type { OwnMailShown, ProductionOwnMailbox } from "./production-own-mailbox.js";

export const PRODUCTION_MAILBOX_OPERATIONS = Object.freeze([
  "mailbox.read",
  "mailbox.mails.read",
  "mailbox.mail.read",
  "mailbox.change",
  "mailbox.signature.change",
  "mailbox.address.change",
] as const);

const FROM_LIMIT = 1000;
const TO_LIMIT = 4000;
const SUBJECT_LIMIT = 2000;
const FILE_NAME_LIMIT = 1000;

export interface ProductionMailboxControlOptions {
  readonly scope: Parameters<VaultService["listForModel"]>[0];
  readonly mailbox: Pick<
    ProductionOwnMailbox,
    | "address"
    | "domain"
    | "ownerAddresses"
    | "paused"
    | "setPaused"
    | "setOnBehalfOf"
    | "registeredAddresses"
    | "setAddressClosed"
    | "listed"
    | "mail"
  >;
  readonly signature?: () => Promise<OwnMailSignature | null>;
  readonly vault?: Pick<VaultService, "listForModel" | "newLoginId">;
  readonly expiry: Pick<DomainExpiry, "read">;
  readonly clock: ClockPort;
}

function line(text: string, limit: number): string | null {
  const shown = [...text.replace(/\p{Cc}+/gu, " ").trim()].slice(0, limit).join("");
  return shown.length > 0 ? shown : null;
}

function paragraph(text: string): string | null {
  const shown = [...text.replace(/[^\P{Cc}\n\t]/gu, "").trimEnd()]
    .slice(0, MAILBOX_TEXT_LIMIT)
    .join("");
  return shown.length > 0 ? shown : null;
}

function summary(mail: OwnMailShown) {
  return {
    mailId: mail.id,
    sender: mail.sender,
    from: line(mail.from, FROM_LIMIT),
    to: line(mail.to, TO_LIMIT) ?? "-",
    subject: line(mail.subject, SUBJECT_LIMIT),
    receivedAt: mail.receivedAt,
  };
}

export class ProductionMailboxControl {
  readonly #options: ProductionMailboxControlOptions;

  constructor(options: ProductionMailboxControlOptions) {
    this.#options = options;
  }

  async query(query: GatewayV2Query): Promise<GatewayV2Snapshot> {
    const answer = { kind: "snapshot", actor: { actorType: "system", actorId: "agent-service" } };
    const { mailbox, expiry, clock, signature } = this.#options;
    if (query.type === "mailbox.read") {
      const [paused, owners, domainExpiresAt, signed, accounts] = await Promise.all([
        mailbox.paused(),
        mailbox.ownerAddresses(),
        expiry.read(),
        signature?.() ?? null,
        this.#accounts(),
      ]);
      return {
        ...query,
        ...answer,
        type: "mailbox.snapshot",
        payload: {
          address: mailbox.address,
          paused,
          domain: mailbox.domain,
          domainExpiresAt,
          ownerMailboxes: owners.map((address) => ({ address })),
          signature: signed && {
            onBehalfOf: line(signed.onBehalfOf ?? "", MAILBOX_NAME_LIMIT),
            line: signed.line,
          },
          accounts,
          generatedAt: clock.now(),
        },
      } as GatewayV2Snapshot;
    }
    if (query.type === "mailbox.mails.read") {
      const { mails, more } = await mailbox.listed(
        query.payload.direction,
        query.payload.before,
        MAILBOX_LIST_LIMIT,
      );
      return {
        ...query,
        ...answer,
        type: "mailbox.mails.snapshot",
        payload: { mails: mails.map(summary), more },
      } as GatewayV2Snapshot;
    }
    if (query.type !== "mailbox.mail.read") throw new Error("MAILBOX_OPERATION_NOT_INSTALLED");
    const mail = await mailbox.mail(query.payload.mailId);
    if (!mail)
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "MAILBOX_MAIL_NOT_FOUND");
    return {
      ...query,
      ...answer,
      type: "mailbox.mail.snapshot",
      payload: {
        ...summary(mail),
        text: mail.text === null ? null : paragraph(mail.text),
        complete: mail.complete,
        files: mail.files.map(({ filename, size }) => ({
          name: line(filename, FILE_NAME_LIMIT) ?? "-",
          bytes: size,
        })),
      },
    } as GatewayV2Snapshot;
  }

  async #accounts() {
    const { scope, mailbox, vault } = this.#options;
    const [addresses, kept] = await Promise.all([
      mailbox.registeredAddresses(),
      vault?.listForModel(scope) ?? [],
    ]);
    return addresses.map((account) => ({
      ...account,
      passwordKept: kept.some(({ id, sites }) =>
        sites.some(
          (origin) => vault?.newLoginId({ ...scope, origin, username: account.address }) === id,
        ),
      ),
    }));
  }

  async execute(command: GatewayV2Command): Promise<{ resultRef: string; replayed: boolean }> {
    const { scope, mailbox, clock } = this.#options;
    if (
      command.actor.actorType !== "owner" ||
      command.scope.ownerId !== scope.ownerId ||
      command.scope.agentId !== scope.agentId
    )
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "MAILBOX_OWNER_REQUIRED");
    if (command.type === "mailbox.signature.change") {
      await mailbox.setOnBehalfOf(line(command.payload.onBehalfOf ?? "", MAILBOX_NAME_LIMIT));
      return { resultRef: `mailbox:signature:${clock.now()}`, replayed: false };
    }
    if (command.type === "mailbox.address.change") {
      const { address, action } = command.payload;
      const changed = await mailbox.setAddressClosed(address, action === "close");
      if (!changed || changed.site === null)
        throw new ApplicationPortError(
          PORT_ERROR_CODES.INVALID_OPERATION,
          "MAILBOX_ADDRESS_NOT_FOUND",
        );
      return { resultRef: `mailbox:address:${action}:${clock.now()}`, replayed: false };
    }
    if (command.type !== "mailbox.change") throw new Error("MAILBOX_OPERATION_NOT_INSTALLED");
    await mailbox.setPaused(command.payload.action === "pause");
    return { resultRef: `mailbox:${command.payload.action}:${clock.now()}`, replayed: false };
  }
}
