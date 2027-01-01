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
  readonly ownerFinishes: readonly [label: string, value: string];
  readonly leftForOwner: (site: string, press: string) => string;
}

const WORDING: Readonly<Record<SubmissionLocale, SignUpWording>> = Object.freeze({
  "zh-CN": {
    address: "用的地址",
    password: ["密码", "你的 iPhone 当场生成，存进保险箱"],
    price: ["价钱", "不花钱"],
    terms: "条款",
    purpose: (site: string) => `用 Himawari 的名义注册 ${site}`,
    ownerFinishes: ["最后一步", "要你本人来：我填好以后，请你过完网页的验证，再点提交"],
    leftForOwner: (site, press) =>
      `注册 ${site} 只差最后一步要你本人来：地址和密码都填好了。请你做完网页上只有真人能做的那一格（比如算一道题、勾“我不是机器人”、填手机收到的码），再点“${press}”。点完交还给我，后面收信、确认我来。`,
  },
  en: {
    address: "Address used",
    password: ["Password", "Made by your iPhone and kept in the vault"],
    price: ["Price", "Free"],
    terms: "Terms",
    purpose: (site: string) => `Register on ${site} in Himawari's name`,
    ownerFinishes: [
      "Last step",
      "Yours: once I've filled it in, pass the page's check and press submit",
    ],
    leftForOwner: (site, press) =>
      `Only the last step of signing up on ${site} is yours: the address and password are already filled in. Please do the one part only a person can do (a question, "I'm not a robot", a code sent to a phone), then press "${press}". Hand the page back and I'll take care of the confirmation mail.`,
  },
  ja: {
    address: "使うアドレス",
    password: ["パスワード", "iPhone がその場で作り、金庫に保存"],
    price: ["料金", "無料"],
    terms: "規約",
    purpose: (site: string) => `Himawari の名前で ${site} に登録`,
    ownerFinishes: [
      "最後の手順",
      "ご本人の操作が必要です：入力後、ページの確認を済ませて送信してください",
    ],
    leftForOwner: (site, press) =>
      `${site} の登録は最後の手順だけご本人の操作が必要です。アドレスとパスワードは入力済みです。人にしかできない欄（計算問題、「私はロボットではありません」、電話に届くコードなど）を済ませて「${press}」を押してください。戻してもらえれば、確認メールは私が受け取ります。`,
  },
});

export function signUpPurpose(locale: SubmissionLocale, site: string): string {
  return WORDING[locale].purpose(site);
}

export function signUpOwnerFinishesRow(locale: SubmissionLocale): SubmissionCard["rows"][number] {
  const [label, value] = WORDING[locale].ownerFinishes;
  return { label, value };
}

export function signUpLeftForOwner(locale: SubmissionLocale, site: string, press: string): string {
  return WORDING[locale].leftForOwner(site, press);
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
