import {
  APPROVAL_HAND_OVER_UNTIL,
  APPROVAL_PASSWORD_TARGET,
  type ApprovalDisplayInput,
  type ApprovalPasswordAsk,
  type ApprovalRequest,
  type AuthorizationStorePort,
  approvalBodyPreview,
  type GovernedApprovalRequest,
  type HostDirectoryGrant,
  type RuntimeToolDescriptor,
  type RuntimeToolInvocation,
  type VaultFileRelease,
  type VaultScope,
  type VaultService,
} from "@himawari-agent/application";
import { APPROVAL_DISPLAY_TITLE_MAX_CHARACTERS } from "@himawari-agent/gateway-contracts";
import type { DevicePasswordOpening } from "@himawari-agent/platform-node";
import {
  PASSWORD_ASK_DECLINED_EVENT,
  PASSWORD_ASK_FILE_OPENED_EVENT,
  PASSWORD_ASK_NOT_OPENED_EVENT,
  PASSWORD_ASK_SAVED_EVENT,
  renderPrompt,
  TOOL_PASSWORD_ASK,
  TOOL_RESULT_PASSWORD_ASK_FAILED,
  TOOL_RESULT_PASSWORD_ASK_FILE_MISSING,
  TOOL_RESULT_PASSWORD_ASK_FILE_OPEN,
  TOOL_RESULT_PASSWORD_ASK_FILE_UNSUPPORTED,
  TOOL_RESULT_PASSWORD_ASK_LEFT,
} from "@himawari-agent/prompt-catalog";
import type { OwnerScopeAsk } from "./owner-scope-authorization.js";
import {
  computerWorkspaceTarget,
  type ProductionComputerTools,
} from "./production-computer-tools.js";
import type { InboxSourceRegistry, ProductionInbox } from "./production-inbox.js";
import type { LockedFileState } from "./production-locked-files.js";

export const PASSWORD_ASK_CAPABILITY_REF = "owner.password.ask";
export const PASSWORD_ASK_EVENT_KIND = "password_ask";

const PASSWORD_ASK_STEP = "password:ask";
const WHY_CHARACTERS = 200;
const PATH_CHARACTERS = 1_024;
const SITE_CHARACTERS = 2_048;
const NAME_CHARACTERS = 200;
const INSPECT_MS = 60_000;
const OPEN_MS = 10 * 60_000;
const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;

type Locale = "zh-CN" | "en" | "ja";

interface Wording {
  readonly vault: (site: string) => string;
  readonly vaultWhy: string;
  readonly file: (name: string) => string;
  readonly enter: string;
  readonly decline: string;
}

const WORDING: Readonly<Record<Locale, Wording>> = Object.freeze({
  "zh-CN": {
    vault: (site) => `把 ${site} 的密码存进保险箱`,
    vaultWhy: "不用打在聊天里。",
    file: (name) => `“${name}”要密码才能打开`,
    enter: "输入密码",
    decline: "先不给",
  },
  en: {
    vault: (site) => `Save the ${site} password in the vault`,
    vaultWhy: "No need to type it in the chat.",
    file: (name) => `“${name}” needs a password to open`,
    enter: "Enter password",
    decline: "Not now",
  },
  ja: {
    vault: (site) => `${site} のパスワードを金庫に保存`,
    vaultWhy: "チャットに入力する必要はありません。",
    file: (name) => `「${name}」を開くにはパスワードが必要です`,
    enter: "パスワードを入力",
    decline: "今は渡さない",
  },
});

export class PasswordAskInputError extends Error {
  readonly code = "PASSWORD_ASK_INPUT_INVALID";
  constructor() {
    super("PASSWORD_ASK_INPUT_INVALID");
  }
}

export function passwordAskDescriptor(): RuntimeToolDescriptor {
  return {
    name: "password_ask",
    capabilityRef: PASSWORD_ASK_CAPABILITY_REF,
    description: TOOL_PASSWORD_ASK.text,
    parameters: {
      type: "object",
      properties: {
        for: { type: "string", enum: ["file", "vault"] },
        path: { type: "string", minLength: 1, maxLength: PATH_CHARACTERS },
        why: { type: "string", minLength: 1, maxLength: WHY_CHARACTERS },
        site: { type: "string", minLength: 1, maxLength: SITE_CHARACTERS },
      },
      required: ["for"],
      additionalProperties: false,
    },
  };
}

export function passwordAskDisplay(
  locale: Locale,
  ask: ApprovalPasswordAsk,
  why: string | null,
): ApprovalDisplayInput {
  const wording = WORDING[locale];
  return {
    displayTitle: ask.use === "file" ? wording.file(ask.name) : wording.vault(ask.site),
    bodyPreview: ask.use === "file" ? why : wording.vaultWhy,
    bodyQuotes: true,
    origin: null,
    passwordAsk: ask,
    card: {
      rows: [],
      warnings: [],
      fields: [],
      confirm: wording.enter,
      decline: wording.decline,
    },
  };
}

export function passwordAskOf(
  approval: ApprovalRequest | undefined,
): ApprovalPasswordAsk | undefined {
  return (approval as GovernedApprovalRequest | undefined)?.display?.passwordAsk;
}

export function asksForPassword(approval: ApprovalRequest): boolean {
  const display = (approval as GovernedApprovalRequest).display;
  return Boolean(display?.passwordAsk || display?.handOver?.signIn);
}

export interface PasswordAskAccess {
  readonly targets: readonly { readonly type: string; readonly ref: string }[];
  readonly step: string;
  readonly ask: OwnerScopeAsk;
  readonly display: () => Promise<ApprovalDisplayInput>;
}

export interface PasswordAsksOptions {
  readonly ownerId: string;
  readonly store: Pick<AuthorizationStorePort, "getApproval">;
  readonly computer?: Pick<ProductionComputerTools, "lockedFiles" | "placeFile">;
  readonly vault?: {
    readonly scope: VaultScope;
    readonly service: Pick<VaultService, "requestFileRelease" | "recordFileOpening">;
  };
  readonly grant: () => Promise<HostDirectoryGrant | null>;
  readonly locale: () => Promise<Locale>;
  readonly now: () => number;
}

interface SavedOpening {
  readonly requestId: string;
  readonly opening: Promise<DevicePasswordOpening>;
}

interface PasswordAskThreads {
  readonly mainThread: { read(): Promise<string | undefined> };
  readonly openSubthread: (threadId: string) => Promise<boolean>;
}

const CANNOT_ASK: Readonly<Record<Exclude<LockedFileState, "locked">, string>> = Object.freeze({
  open: TOOL_RESULT_PASSWORD_ASK_FILE_OPEN.text,
  missing: TOOL_RESULT_PASSWORD_ASK_FILE_MISSING.text,
  unsupported: TOOL_RESULT_PASSWORD_ASK_FILE_UNSUPPORTED.text,
  failed: TOOL_RESULT_PASSWORD_ASK_FAILED.text,
});

function words(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim().length === 0) throw new PasswordAskInputError();
  return value.trim();
}

function hostOf(raw: string): string {
  const candidate = URL.parse(raw.includes("://") ? raw : `https://${raw}`);
  if (
    !candidate ||
    !["http:", "https:"].includes(candidate.protocol) ||
    !HOST.test(candidate.hostname)
  )
    throw new PasswordAskInputError();
  return candidate.hostname.replace(/^www\./u, "");
}

function within(root: string, path: string): string {
  const base = root.replace(/\/+$/u, "");
  return path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
}

export class ProductionPasswordAsks {
  readonly #options: PasswordAsksOptions;
  readonly #opened = new Map<string, readonly string[]>();
  readonly #saved = new Map<string, SavedOpening>();
  #attached:
    | { readonly inbox: Pick<ProductionInbox, "submit">; readonly threads: PasswordAskThreads }
    | undefined;

  constructor(options: PasswordAsksOptions) {
    this.#options = options;
  }

  async run(
    invocation: RuntimeToolInvocation,
    ask: (access: PasswordAskAccess) => Promise<void>,
  ): Promise<unknown> {
    const { for: use, ...rest } = invocation.arguments;
    if (use === "vault") {
      const site = words(rest["site"]);
      if (site === undefined) throw new PasswordAskInputError();
      return this.#leave({ use, site: hostOf(site) }, null, ask);
    }
    const asked = words(rest["path"]);
    if (use !== "file" || asked === undefined) throw new PasswordAskInputError();
    const files = this.#options.computer?.lockedFiles;
    const grant = await this.#options.grant();
    if (!files || !grant) return { outcome: "failed", note: CANNOT_ASK.failed };
    const path = computerWorkspaceTarget(within(grant.displayPath, asked));
    const state = await files.inspect({
      ownerId: this.#options.ownerId,
      runId: invocation.runId,
      path,
      deadlineAt: this.#deadline(INSPECT_MS),
    });
    if (state !== "locked") return { outcome: state, note: CANNOT_ASK[state] };
    const name = approvalBodyPreview(path.slice(path.lastIndexOf("/") + 1), NAME_CHARACTERS);
    if (!name) throw new PasswordAskInputError();
    return this.#leave({ use, name, path }, words(rest["why"]) ?? null, ask);
  }

  registerSource(registry: InboxSourceRegistry): void {
    registry.register({
      kind: PASSWORD_ASK_EVENT_KIND,
      describe: "用户回了请他填密码的卡片",
      externalContent: false,
      fromOwner: true,
      priority: 1,
    });
  }

  attach(inbox: Pick<ProductionInbox, "submit">, threads: PasswordAskThreads): void {
    this.#attached = { inbox, threads };
  }

  async open(approvalId: string, password: string): Promise<DevicePasswordOpening> {
    return (await this.#unlock(approvalId, [password])).state;
  }

  async askSaved(approvalId: string): Promise<{ readonly requestId: string } | null> {
    const ask = await this.#waiting(approvalId);
    const { vault } = this.#options;
    if (!ask || !vault) return null;
    const release = await vault.service.requestFileRelease({
      ...vault.scope,
      approvalId,
      fileName: ask.name,
    });
    if (!release) return null;
    const { requestId } = release;
    this.#saved.set(approvalId, {
      requestId,
      opening: this.#openReleased(approvalId, release, vault).catch(() => "failed"),
    });
    return { requestId };
  }

  async openSaved(approvalId: string, requestId: string): Promise<DevicePasswordOpening> {
    const saved = this.#saved.get(approvalId);
    return saved?.requestId === requestId ? saved.opening : "gone";
  }

  async #openReleased(
    approvalId: string,
    release: VaultFileRelease,
    { scope, service }: NonNullable<PasswordAsksOptions["vault"]>,
  ): Promise<DevicePasswordOpening> {
    const released = await release.outcome;
    if (released.kind !== "approved") return "failed";
    const { secrets } = released;
    try {
      const given = secrets.items.flatMap(({ itemId, fields }) => {
        const password = fields.get("password")?.toString("utf8");
        return password ? [{ itemId, password }] : [];
      });
      const { state, used } = await this.#unlock(
        approvalId,
        given.map(({ password }) => password),
      );
      if (state === "opened" || state === "wrong_password")
        await service.recordFileOpening(scope, secrets, given[used ?? -1]?.itemId ?? null);
      return state;
    } finally {
      secrets.wipe();
    }
  }

  async #waiting(approvalId: string) {
    const approval = await this.#options.store.getApproval(approvalId);
    const ask = passwordAskOf(approval);
    return approval?.status === "pending" && ask?.use === "file" ? ask : undefined;
  }

  async #unlock(
    approvalId: string,
    passwords: readonly string[],
  ): Promise<{ readonly state: DevicePasswordOpening; readonly used?: number }> {
    const ask = await this.#waiting(approvalId);
    if (!ask) return { state: "gone" };
    if (this.#opened.has(approvalId)) return { state: "opened" };
    const { computer, ownerId } = this.#options;
    const grant = await this.#options.grant();
    const place = computer?.placeFile?.bind(computer);
    if (!computer?.lockedFiles || !place || !grant) return { state: "failed" };
    const deadlineAt = this.#deadline(OPEN_MS);
    const directory = ask.path.includes("/") ? ask.path.slice(0, ask.path.lastIndexOf("/")) : ".";
    const outcome = await computer.lockedFiles.unlock(
      { ownerId, path: ask.path, passwords, deadlineAt },
      async ({ name, source }) =>
        place({
          ownerId,
          grant,
          uploadId: `unlocked-${approvalId.replace(/[^A-Za-z0-9-]/gu, "-")}`,
          directory,
          name,
          source,
          inlineTokens: 0,
          deadlineAt,
        }),
    );
    if (outcome.state === "wrong_password") return { state: "wrong_password" };
    if (outcome.state === "missing") return { state: "gone" };
    if (outcome.state !== "opened") return { state: "failed" };
    const { path, textPath } = outcome.value;
    this.#opened.set(
      approvalId,
      [path, ...(textPath === null ? [] : [textPath])].map(
        (one) => `${grant.displayPath.replace(/\/+$/u, "")}/${one}`,
      ),
    );
    return { state: "opened", used: outcome.used };
  }

  async answered(approval: ApprovalRequest): Promise<boolean> {
    const ask = passwordAskOf(approval);
    if (!ask) return false;
    if (approval.status !== "approved" && approval.status !== "denied") return true;
    const opened = this.#opened.get(approval.id);
    this.#opened.delete(approval.id);
    this.#saved.delete(approval.id);
    await this.#submit(
      approval as GovernedApprovalRequest,
      this.#event(ask, approval.status, opened),
    );
    return true;
  }

  #event(
    ask: ApprovalPasswordAsk,
    status: "approved" | "denied",
    opened: readonly string[] | undefined,
  ): string {
    const what = ask.use === "file" ? ask.name : ask.site;
    if (status === "denied") return renderPrompt(PASSWORD_ASK_DECLINED_EVENT, { what });
    if (ask.use === "vault") return renderPrompt(PASSWORD_ASK_SAVED_EVENT, { site: ask.site });
    return opened
      ? renderPrompt(PASSWORD_ASK_FILE_OPENED_EVENT, { name: ask.name, paths: opened.join("\n") })
      : renderPrompt(PASSWORD_ASK_NOT_OPENED_EVENT, { name: ask.name });
  }

  async #leave(
    ask: ApprovalPasswordAsk,
    why: string | null,
    leave: (access: PasswordAskAccess) => Promise<void>,
  ): Promise<unknown> {
    const locale = await this.#options.locale();
    await leave({
      step: PASSWORD_ASK_STEP,
      targets: [{ type: APPROVAL_PASSWORD_TARGET, ref: ask.use }],
      ask: { until: APPROVAL_HAND_OVER_UNTIL, answerGoesTo: "program" },
      display: async () => {
        const display = passwordAskDisplay(locale, ask, why);
        return {
          ...display,
          displayTitle:
            approvalBodyPreview(
              display.displayTitle ?? "",
              APPROVAL_DISPLAY_TITLE_MAX_CHARACTERS - 1,
            ) ?? null,
        };
      },
    });
    return { outcome: "left", note: TOOL_RESULT_PASSWORD_ASK_LEFT.text };
  }

  async #submit(
    { id, status, intentSnapshot }: GovernedApprovalRequest,
    summary: string,
  ): Promise<void> {
    if (!this.#attached) throw new Error("PASSWORD_ASK_INBOX_NOT_READY");
    const { inbox, threads } = this.#attached;
    const { threadId } = intentSnapshot;
    const own =
      threadId !== (await threads.mainThread.read()) && (await threads.openSubthread(threadId));
    const result = await inbox.submit({
      sourceKind: PASSWORD_ASK_EVENT_KIND,
      sourceRef: id,
      sourceVersion: status,
      summary,
      externalContent: false,
      threadId: own ? threadId : null,
    });
    if (!result.accepted) throw new Error(`PASSWORD_ASK_EVENT_NOT_QUEUED:${result.reason}`);
  }

  #deadline(milliseconds: number): string {
    return new Date(this.#options.now() + milliseconds).toISOString();
  }
}
