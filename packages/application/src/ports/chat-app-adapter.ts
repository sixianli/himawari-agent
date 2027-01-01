export type ChatAppAccount = Readonly<Record<string, string>>;

export interface ChatAppField {
  readonly name: string;
  readonly title: string;
  readonly secret: boolean;
}

export type ChatAppAttachmentKind = "image" | "voice" | "video" | "file";

export interface ChatAppAttachment {
  readonly kind: ChatAppAttachmentKind;
  readonly name: string | null;
  readonly bytes: number | null;
  readonly seconds: number | null;
  readonly locator: string;
}

export interface ChatAppIncomingMessage {
  readonly type: "message";
  readonly externalId: string;
  readonly senderId: string;
  readonly text: string;
  readonly attachments: readonly ChatAppAttachment[];
  readonly replyHandle: string | null;
}

export type ChatAppEvent =
  | ChatAppIncomingMessage
  | { readonly type: "withdrawn"; readonly externalId: string; readonly senderId: string }
  | { readonly type: "added_to_group"; readonly group: string };

export type ChatAppFailure =
  | { readonly kind: "refused_credentials" }
  | { readonly kind: "unreachable" };

export type ChatAppConnectOutcome =
  | { readonly kind: "ready_for_owner"; readonly account: ChatAppAccount }
  | ChatAppFailure;

export type ChatAppSendOutcome =
  | { readonly kind: "sent" }
  | { readonly kind: "reply_expired" }
  | { readonly kind: "out_of_quota" }
  | { readonly kind: "retry" }
  | { readonly kind: "refused"; readonly reasonCode: string }
  | { readonly kind: "signed_out" };

export interface ChatAppQuota {
  readonly limit: number | null;
  readonly used: number;
}

export interface ChatAppFile {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
}

export interface ChatAppAdapter {
  readonly name: string;
  readonly title: string;
  readonly website: string;
  readonly fields: readonly ChatAppField[];
  readonly setupUrl: string;
  readonly replyWithinMs: number | null;
  readonly partCharacters: number;
  readonly partsPerSend: number;
  readonly workingShownForMs: number | null;
  connect(input: {
    readonly fields: Readonly<Record<string, string>>;
    readonly receiveUrl: string;
    readonly signal: AbortSignal;
  }): Promise<ChatAppConnectOutcome>;
  receiving?(input: {
    readonly account: ChatAppAccount;
    readonly signal: AbortSignal;
  }): Promise<boolean>;
  accept(input: {
    readonly account: ChatAppAccount;
    readonly header: (name: string) => string | undefined;
    readonly body: Uint8Array;
  }): readonly ChatAppEvent[] | null;
  openChatUrl(account: ChatAppAccount, text: string | null): string | null;
  download(input: {
    readonly account: ChatAppAccount;
    readonly attachment: ChatAppAttachment;
    readonly maximumBytes: number;
    readonly signal: AbortSignal;
  }): Promise<ChatAppFile | "not_ready" | "gone" | "too_large">;
  send(input: {
    readonly account: ChatAppAccount;
    readonly to: string;
    readonly parts: readonly string[];
    readonly replyHandle: string | null;
    readonly key: string;
    readonly signal: AbortSignal;
  }): Promise<ChatAppSendOutcome>;
  working?(input: {
    readonly account: ChatAppAccount;
    readonly to: string;
    readonly signal: AbortSignal;
  }): Promise<void>;
  quota?(input: {
    readonly account: ChatAppAccount;
    readonly signal: AbortSignal;
  }): Promise<ChatAppQuota | null>;
  leave?(input: {
    readonly account: ChatAppAccount;
    readonly group: string;
    readonly signal: AbortSignal;
  }): Promise<void>;
  disconnect?(input: {
    readonly account: ChatAppAccount;
    readonly signal: AbortSignal;
  }): Promise<void>;
}
