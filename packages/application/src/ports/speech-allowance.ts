export interface SpeechAllowanceStorePort {
  spend(input: {
    readonly month: string;
    readonly characters: number;
    readonly most: number;
    readonly now: string;
  }): Promise<boolean>;
  used(input: { readonly month: string }): Promise<number>;
}
