export interface MainThreadCase {
  readonly id: string;
  readonly kind: string;
  readonly history?: readonly {
    readonly role: "user" | "assistant";
    readonly content: string;
  }[];
  readonly said?: string;
  readonly events?: readonly { readonly source: string; readonly summary: string }[];
}
