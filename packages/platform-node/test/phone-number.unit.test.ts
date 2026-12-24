import { describe, expect, it } from "vitest";
import { phoneNumberCheck } from "../src/index.js";

const landline = { yenHundredths: 1_056, everySeconds: 180 };
const mobile = { yenHundredths: 1_980, everySeconds: 60 };
const check = phoneNumberCheck({
  country: "JP",
  rates: { FIXED_LINE: landline, MOBILE: mobile, PREMIUM_RATE: landline },
});

describe("[ADR-0402] which numbers Himawari may ring", () => {
  it.each([
    ["03-3541-1151", "+81335411151", landline],
    ["+81 3 3541 1151", "+81335411151", landline],
    ["０９０−１２３４−５６７８", "+819012345678", mobile],
  ])("rings %s at its own price", (written, number, rate) => {
    expect(check(written)).toEqual({ callable: true, number, rate });
  });

  it.each([
    ["110", "not_a_full_number"],
    ["119", "not_a_full_number"],
    ["お店の番号", "not_a_full_number"],
    ["03-3541-1151 と 03-3541-1152", "not_a_full_number"],
    ["+1 212 555 0100", "abroad"],
    ["0990-504-123", "premium_rate"],
    ["0570-064-650", "no_known_price"],
  ])("never rings %s", (written, why) => {
    expect(check(written)).toEqual({ callable: false, why });
  });
});
