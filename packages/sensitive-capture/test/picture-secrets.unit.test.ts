import { describe, expect, it } from "vitest";
import {
  PICTURE_AREAS_AT_MOST,
  type PictureArea,
  type PictureWords,
  secretsInPicture,
  wordsLeftToRead,
} from "../src/index.js";

const PICTURE = { width: 1000, height: 1400 };
const LINE = 40;
const PITCH = 70;

type Placed = readonly [text: string, left?: number, row?: number];

function widthOf(text: string): number {
  return [...text].reduce((sum, letter) => sum + (letter.charCodeAt(0) > 0x7e ? 40 : 20), 0);
}

function laidOut(lines: readonly Placed[]): readonly PictureWords[] {
  return lines.map(([text, left = 40, row], index) => ({
    text,
    x: left,
    y: 60 + (row ?? index) * PITCH,
    width: widthOf(text),
    height: LINE,
  }));
}

function placeOf(lines: readonly PictureWords[], value: string): PictureArea {
  const line = lines.find(({ text }) => text.includes(value));
  if (!line) throw new Error(`NOT_IN_PICTURE ${value}`);
  const before = line.text.slice(0, line.text.indexOf(value));
  return { x: line.x + widthOf(before), y: line.y, width: widthOf(value), height: line.height };
}

function shareCovered(place: PictureArea, covered: readonly PictureArea[]): number {
  let hidden = 0;
  let all = 0;
  for (let x = place.x + 2; x < place.x + place.width; x += 5)
    for (let y = place.y + 2; y < place.y + place.height; y += 5) {
      all += 1;
      if (
        covered.some(
          (area) =>
            x >= area.x && x < area.x + area.width && y >= area.y && y < area.y + area.height,
        )
      )
        hidden += 1;
    }
  return hidden / all;
}

const CARD = ["4242", "4242", "4242", "4242"];
const KEY = ["sk", "proj", "Ab12Cd34Ef56Gh78Ij90Kl12"].join("-");

const SECRETS: readonly (readonly [string, string | readonly string[], readonly Placed[]])[] = [
  ["同一行", "tiger2024", [["密码：tiger2024"]]],
  ["标签一行，密码在下一行", "tiger2024", [["WiFi 密码"], ["tiger2024"]]],
  ["标签在左，密码在右", "tiger2024", [["密码"], ["tiger2024", 400, 0]]],
  ["标签和密码隔着一格", "88216", [["密码"], ["家里大门", 40, 1], ["88216", 400, 1]]],
  ["暗証番号写在同一行", "4821", [["ロックの暗証番号 4821"]]],
  ["暗証番号在下一行", "4821", [["暗証番号"], ["4821"]]],
  ["パスワード在下一行", "sakura77", [["パスワード"], ["sakura77"]]],
  ["パスワード在右边", "sakura77", [["パスワード"], ["sakura77", 500, 0]]],
  ["ネットワークキー", "a8f3k2m9x", [["ネットワークキー"], ["a8f3k2m9x"]]],
  ["暗号化キー", "a8f3k2m9x", [["SSID aterm-1234"], ["暗号化キー：a8f3k2m9x"]]],
  ["セキュリティコード", "731", [["セキュリティコード"], ["731"]]],
  ["路由器贴纸 KEY", "9f8e7d6c5b", [["SSID: HOME-5G"], ["KEY: 9f8e7d6c5b"]]],
  ["路由器贴纸 WPA", "9f8e7d6c5b", [["WPA2 Key"], ["9f8e7d6c5b"]]],
  ["英文同一行", "hunter22", [["Password: hunter22"]]],
  ["英文在下一行", "hunter22", [["Password"], ["hunter22"]]],
  ["英文缩写 PW", "hunter22", [["PW hunter22"]]],
  ["PIN", "7731", [["PIN 7731"]]],
  ["PIN 在下一行", "7731", [["PIN"], ["7731"]]],
  ["门禁 passcode", "7731", [["Passcode"], ["7731", 300, 0]]],
  ["通行短语", "correct horse battery", [["Passphrase"], ["correct horse battery"]]],
  ["验证码短信", "640118", [["您的验证码是 640118，5 分钟内有效"]]],
  ["验证码在下一行", "640118", [["验证码"], ["640118"]]],
  ["認証コード", "640118", [["認証コード"], ["640118"]]],
  ["ワンタイム", "640118", [["ワンタイムパスワード"], ["640 118".replace(" ", "")]]],
  ["verification code", "640118", [["Your verification code"], ["640118"]]],
  ["OTP", "640118", [["OTP 640118"]]],
  ["口令", "开门大吉", [["口令：开门大吉"]]],
  ["안전 비밀번호", "4821", [["비밀번호"], ["4821"]]],
  ["标签被认成隔开的字", "tiger2024", [["密 码"], ["tiger2024"]]],
  ["标签被认成两块", "tiger2024", [["密"], ["码", 90, 0], ["tiger2024", 300, 0]]],
  ["标签下面空了一行", "tiger2024", [["密码"], ["tiger2024", 40, 2]]],
  ["密码分成两行写", "x9k2", [["密码"], ["tiger2024"], ["备注 x9k2 是旧的密码"]]],
  ["银行卡号一行", CARD.join(" "), [[CARD.join(" ")]]],
  ["银行卡号被认成四块", CARD, CARD.map((part, at): Placed => [part, 40 + at * 150, 0])],
  ["银行卡背面 CVV", "315", [["CVV"], ["315", 200, 0]]],
  ["认错一位的银行卡号", "4242 4242 4242 4243", [["4242 4242 4242 4243"]]],
  ["密钥", KEY, [[KEY]]],
  ["WiFi 二维码", "WIFI:T:WPA;S:home;P:tiger2024;;", [["WIFI:T:WPA;S:home;P:tiger2024;;"]]],
  ["验证器二维码", "otpauth://totp/x?secret=ABC", [["otpauth://totp/x?secret=ABC"]]],
  ["手没拿正，标签稍低一点", "tiger2024", [["密码"], ["tiger2024", 300, 0.15]]],
];

const ORDINARY: readonly Placed[][] = [
  [["牛奶 1000ml"], ["賞味期限 25.10.05"]],
  [["合计 1,280 元"], ["找零 20 元"]],
  [["订单号 202612240091238"]],
  [["注文番号 503-1234567-7654321"]],
  [["12 月 25 日 9:00-12:00"], ["全楼停水检修"]],
  [["每日 2 锭，早餐后"], ["容量 60 锭"]],
  [["お客様相談室 0120-123-456"]],
  [["〒110-0015 東京都台東区"]],
  [["4 902407 024763"]],
  [["KEYBOARD 104"], ["¥3,980"]],
  [["快递单号 SF1234567890123"]],
  [["有效期至 2027/03"], ["批号 A20261105"]],
  [["发车 14:32"], ["3 号站台"]],
  [["エネルギー 170kcal"], ["たんぱく質 20.8g"]],
  [["PASSPORT"], ["TOKYO 2026"]],
];

describe("[ADR-0401] finding what to black out before a picture leaves the phone", () => {
  it("has the 40 pictures with a secret that the design asks for", () => {
    expect(SECRETS).toHaveLength(40);
  });

  it.each(SECRETS)("covers the whole secret: %s", (_name, values, placed) => {
    const lines = laidOut(placed);
    const covered = secretsInPicture(lines, PICTURE);
    for (const value of [values].flat())
      expect(shareCovered(placeOf(lines, value), covered)).toBe(1);
  });

  it("covers beside and below the word even where the phone read nothing", () => {
    const covered = secretsInPicture(laidOut([["密码"]]), PICTURE);
    expect(shareCovered({ x: 160, y: 60, width: 800, height: LINE }, covered)).toBe(1);
    expect(shareCovered({ x: 60, y: 110, width: 800, height: LINE }, covered)).toBe(1);
  });

  it("covers both sides of a word that lies on its side", () => {
    const label = { text: "パスワード", x: 400, y: 200, width: 40, height: 200 };
    const secret = { text: "sakura77", x: 330, y: 200, width: 40, height: 160 };
    const covered = secretsInPicture([label, secret], PICTURE);
    expect(shareCovered(secret, covered)).toBe(1);
  });

  it.each(ORDINARY)("leaves prices, dates and order numbers alone: %s", (...placed) => {
    expect(secretsInPicture(laidOut(placed as Placed[]), PICTURE)).toEqual([]);
  });

  it("keeps what is above the word and to its left", () => {
    const lines = laidOut([["咖啡馆 WiFi 名称 cafe-guest"], ["密码：tiger2024", 400]]);
    const covered = secretsInPicture(lines, PICTURE);
    expect(shareCovered(placeOf(lines, "cafe-guest"), covered)).toBeLessThan(0.1);
  });

  it("never reaches outside the picture, and blacks out all of it when there is too much", () => {
    const edge = secretsInPicture(
      [{ text: "密码 tiger2024", x: 900, y: 1370, width: 100, height: 30 }],
      PICTURE,
    );
    expect(edge.length).toBeGreaterThan(0);
    for (const { x, y, width, height } of edge) {
      expect([x, y, width, height].every((value) => Number.isInteger(value) && value >= 0)).toBe(
        true,
      );
      expect(x + width).toBeLessThanOrEqual(PICTURE.width);
      expect(y + height).toBeLessThanOrEqual(PICTURE.height);
    }
    const many = Array.from({ length: PICTURE_AREAS_AT_MOST }, (_, at) => ({
      text: "密码 a1b2c3",
      x: 10,
      y: at * 20,
      width: 200,
      height: 15,
    }));
    expect(secretsInPicture(many, PICTURE)).toEqual([{ x: 0, y: 0, ...PICTURE }]);
  });

  it("[ADR-0401-D8] hands on what is left to read, row by row, without anything that was blacked out", () => {
    const lines = laidOut([
      ["咖啡馆 WiFi 名称 cafe-guest"],
      ["密码：tiger2024", 400],
      ["营业到 22:00"],
    ]);
    const left = wordsLeftToRead(lines, secretsInPicture(lines, PICTURE));
    expect(left).toContain("cafe-guest");
    expect(left).not.toContain("tiger2024");
    expect(wordsLeftToRead(lines, [])).toBe(
      "咖啡馆 WiFi 名称 cafe-guest\n密码：tiger2024\n营业到 22:00",
    );
    expect(wordsLeftToRead(lines, [{ x: 0, y: 0, ...PICTURE }])).toBe("");
  });
});
