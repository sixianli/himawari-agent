import type { SubmissionCard } from "@himawari-agent/application";
import type { SubmissionLocale } from "./browser-submission.js";
import type { OwnMailRegistrationAddress, OwnMailSiteSecret } from "./production-own-mailbox.js";

export interface BrowserOwnMailbox {
  addressForSite(site: string): Promise<string>;
  addressToRegister(site: string): Promise<OwnMailRegistrationAddress>;
  startRegistration(site: string): Promise<void>;
  siteSecret(input: {
    readonly site: string | null;
    readonly mailId: string;
    readonly kind: "code" | "link";
    readonly number: number;
  }): Promise<OwnMailSiteSecret>;
}

export type SignUpPasswordField = "password" | "password_again";

export interface SignUpFields {
  readonly addresses: readonly string[];
  readonly passwords: Readonly<Partial<Record<SignUpPasswordField, string>>>;
}

export function signUpFieldsOf(
  raw: unknown,
  isRef: (ref: string) => boolean,
): SignUpFields | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const { username, username_again, password, password_again, ...unknown } = raw as Readonly<
    Partial<Record<string, unknown>>
  >;
  const given = [username, username_again, password, password_again].filter(
    (ref) => ref !== undefined,
  );
  if (
    given.length === 0 ||
    Object.keys(unknown).length > 0 ||
    !given.every((ref) => typeof ref === "string" && isRef(ref)) ||
    (password === undefined && password_again !== undefined)
  )
    return undefined;
  return {
    addresses: [username, username_again].filter((ref) => typeof ref === "string"),
    passwords: {
      ...(typeof password === "string" ? { password } : {}),
      ...(typeof password_again === "string" ? { password_again } : {}),
    },
  };
}

interface SignUpWording {
  readonly address: string;
  readonly password: readonly [label: string, value: string];
  readonly price: readonly [label: string, value: string];
  readonly terms: string;
  readonly purpose: (site: string) => string;
}

const WORDING: Readonly<Record<SubmissionLocale, SignUpWording>> = Object.freeze({
  "zh-CN": {
    address: "用的地址",
    password: ["密码", "你的 iPhone 当场生成，存进保险箱"],
    price: ["价钱", "不花钱"],
    terms: "条款",
    purpose: (site: string) => `用 Himawari 的名义注册 ${site}`,
  },
  en: {
    address: "Address used",
    password: ["Password", "Made by your iPhone and kept in the vault"],
    price: ["Price", "Free"],
    terms: "Terms",
    purpose: (site: string) => `Register on ${site} in Himawari's name`,
  },
  ja: {
    address: "使うアドレス",
    password: ["パスワード", "iPhone がその場で作り、金庫に保存"],
    price: ["料金", "無料"],
    terms: "規約",
    purpose: (site: string) => `Himawari の名前で ${site} に登録`,
  },
});

export function signUpPurpose(locale: SubmissionLocale, site: string): string {
  return WORDING[locale].purpose(site);
}

export function signUpCard(
  locale: SubmissionLocale,
  card: SubmissionCard,
  signUp: {
    readonly address: string;
    readonly makesPassword: boolean;
    readonly terms: readonly string[];
  },
): SubmissionCard {
  const { address, password, price, terms } = WORDING[locale];
  const row = ([label, value]: readonly [string, string]) => ({ label, value });
  return {
    ...card,
    rows: [
      ...card.rows,
      row([address, signUp.address]),
      ...(signUp.makesPassword ? [row(password)] : []),
      row(price),
      ...signUp.terms.map((url) => row([terms, url])),
    ],
  };
}
