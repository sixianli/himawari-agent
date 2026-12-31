import type { PhoneNumberCheck, PhoneNumberRate } from "@himawari-agent/application";
import {
  type CountryCode,
  isSupportedCountry,
  type NumberType,
  parsePhoneNumberFromString,
} from "libphonenumber-js/max";

export type PhoneNumberKind = NonNullable<NumberType>;

export interface PhoneNumberRules {
  readonly country: string;
  readonly rates: Readonly<Partial<Record<PhoneNumberKind, PhoneNumberRate>>>;
}

const BETWEEN_DIGITS = String.raw`[\s().\u2010-\u2015\u2212\u30fc-]{0,3}`;

function spacedOut(digits: string): string {
  return [...digits].join(BETWEEN_DIGITS);
}

export function phoneNumberIsIn(text: string, number: string): boolean {
  const parsed = parsePhoneNumberFromString(number);
  if (!parsed) return false;
  const local = spacedOut(parsed.formatNational().replace(/\D/gu, ""));
  const abroad = `${spacedOut(parsed.countryCallingCode)}${BETWEEN_DIGITS}(?:0${BETWEEN_DIGITS})?${spacedOut(parsed.nationalNumber)}`;
  return new RegExp(`(?<!\\d)(?:${local}|${abroad})(?!\\d)`, "u").test(text.normalize("NFKC"));
}

export function shownPhoneNumber(number: string): string {
  return parsePhoneNumberFromString(number)?.formatNational() ?? number;
}

export function callerNumber(country: string): (shown: string) => string | null {
  if (!isSupportedCountry(country)) throw new Error("PHONE_COUNTRY_UNKNOWN");
  return (shown) => {
    const parsed = parsePhoneNumberFromString(shown, { defaultCountry: country, extract: false });
    return parsed?.isValid() ? parsed.number : null;
  };
}

export function phoneNumberCheck({
  country,
  rates,
}: PhoneNumberRules): (number: string) => PhoneNumberCheck {
  if (!isSupportedCountry(country)) throw new Error("PHONE_COUNTRY_UNKNOWN");
  const home: CountryCode = country;
  return (number) => {
    const parsed = parsePhoneNumberFromString(number, { defaultCountry: home, extract: false });
    if (!parsed?.isValid()) return { callable: false, why: "not_a_full_number" };
    if (parsed.country !== home) return { callable: false, why: "abroad" };
    const kind = parsed.getType();
    if (kind === "PREMIUM_RATE") return { callable: false, why: "premium_rate" };
    const rate = kind && rates[kind];
    if (!rate) return { callable: false, why: "no_known_price" };
    return { callable: true, number: parsed.number, rate };
  };
}
