import { describe, expect, it } from "vitest";
import { hideMailCodes } from "../src/index.ts";

describe("codes in a mail from a website", () => {
  it.each([
    [["Your code", "Use 482913 to finish."], ["482913"]],
    [["482913 is your Salon code", "Hello"], ["482913"]],
    [["Verify", "Enter this verification code:\n\nXK4-92P\n\nThanks"], ["XK4-92P"]],
    [["Your sign-up code", `${"word ".repeat(30)}\n\n  KXPQRT  \n\nBye`], ["KXPQRT"]],
    [["确认你的邮箱", "你的验证码是 7H2K9Q，10 分钟内有效。"], ["7H2K9Q"]],
    [["認証コード", "コード：123 456"], ["123 456"]],
  ])("[ADR-0382] hides the code in %j", (parts, codes) => {
    const hidden = hideMailCodes(parts);
    expect(hidden.codes).toEqual(codes);
    expect(hidden.parts.join("\n")).not.toContain(codes[0]);
    expect(hidden.parts.join("\n")).toContain("[验证码 1]");
  });

  it("[ADR-0382] the same code keeps its number, a second one gets the next", () => {
    expect(hideMailCodes(["Code 482913", "Code 482913, or backup code 771204"])).toEqual({
      parts: ["Code [验证码 1]", "Code [验证码 1], or backup code [验证码 2]"],
      codes: ["482913", "771204"],
    });
  });

  it("[ADR-0382] REVERSE: a mail that speaks of no code keeps its order number, price, date and phone", () => {
    const parts = ["Your order 482913", "Total 12800 yen, 2026-12-24, call 0312345678"];
    expect(hideMailCodes(parts)).toEqual({ parts, codes: [] });
  });

  it("[ADR-0382] REVERSE: dates, years and web addresses next to a code are left alone", () => {
    const text = "Your code 482913 expires 2026-12-24. © 2026 Salon, https://salon.example/a1b2c3";
    expect(hideMailCodes([text]).parts).toEqual([
      "Your code [验证码 1] expires 2026-12-24. © 2026 Salon, https://salon.example/a1b2c3",
    ]);
  });
});
