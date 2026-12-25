import { describe, expect, it } from "vitest";
import { quoteFromOwnerMessage, reminderSchedule } from "../src/production-memory-candidates.js";

describe("memory evidence from the Owner's own words", () => {
  it("accepts a verbatim quote regardless of spacing, punctuation and width", () => {
    const message = "请记住，我最喜欢的颜色是蓝色。另外我女儿叫小葵。";
    expect(quoteFromOwnerMessage("我最喜欢的颜色是蓝色", message)).toBe(true);
    expect(quoteFromOwnerMessage("“我 最喜欢的颜色，是蓝色”", message)).toBe(true);
    expect(quoteFromOwnerMessage("我叫ANDY", "我叫 Ａｎｄｙ")).toBe(true);
  });

  it("rejects paraphrases, inventions and fragments that are too short", () => {
    const message = "请记住，我最喜欢的颜色是蓝色。另外我女儿叫小葵。";
    expect(quoteFromOwnerMessage("我喜欢蓝色", message)).toBe(false);
    expect(quoteFromOwnerMessage("我住在杭州西湖边上", message)).toBe(false);
    expect(quoteFromOwnerMessage("蓝色", message)).toBe(false);
    expect(quoteFromOwnerMessage("", "绿色")).toBe(false);
    expect(quoteFromOwnerMessage("绿色", "绿色")).toBe(true);
  });

  it("reminds exactly at the local due time unless a lead is asked for, and drops impossible dates", () => {
    const sentAt = "2026-10-25T12:00:00.000Z";
    expect(reminderSchedule("2026-10-30T15:00", "none", sentAt, "Asia/Shanghai")).toEqual({
      dueAt: "2026-10-30T07:00:00.000Z",
      remindAt: "2026-10-30T07:00:00.000Z",
      repeat: "none",
      floating: true,
      timeZone: "Asia/Shanghai",
    });
    expect(reminderSchedule("2026-11-03", undefined, sentAt, "Asia/Shanghai")).toEqual({
      dueAt: "2026-11-03T01:00:00.000Z",
      remindAt: "2026-11-03T01:00:00.000Z",
      repeat: "none",
      floating: true,
      timeZone: "Asia/Shanghai",
    });
    expect(reminderSchedule("2026-10-25T20:30", "none", sentAt, "Asia/Shanghai")).toEqual({
      dueAt: "2026-10-25T12:30:00.000Z",
      remindAt: "2026-10-25T12:30:00.000Z",
      repeat: "none",
      floating: true,
      timeZone: "Asia/Shanghai",
    });
    expect(reminderSchedule("2026-05-12", "yearly", sentAt, "Asia/Shanghai")?.dueAt).toBe(
      "2027-05-12T01:00:00.000Z",
    );
    expect(reminderSchedule("2026-10-25T19:30", "yearly", sentAt, "Asia/Shanghai")).toEqual({
      dueAt: "2027-10-25T11:30:00.000Z",
      remindAt: "2027-10-25T11:30:00.000Z",
      repeat: "yearly",
      floating: true,
      timeZone: "Asia/Shanghai",
    });
    expect(reminderSchedule("1990-05-12", "yearly", sentAt, "Asia/Shanghai")).toEqual({
      dueAt: "2027-05-12T01:00:00.000Z",
      remindAt: "2027-05-12T01:00:00.000Z",
      repeat: "yearly",
      floating: true,
      timeZone: "Asia/Shanghai",
    });
    expect(reminderSchedule("1826-11-01", "yearly", sentAt, "Asia/Shanghai")?.dueAt).toBe(
      "2026-11-01T01:00:00.000Z",
    );
    expect(reminderSchedule("1825-11-01", "yearly", sentAt, "Asia/Shanghai")).toBeUndefined();
    expect(reminderSchedule("2026-03-01", "yearly", sentAt, "Asia/Shanghai")).toEqual({
      dueAt: "2027-03-01T01:00:00.000Z",
      remindAt: "2027-03-01T01:00:00.000Z",
      repeat: "yearly",
      floating: true,
      timeZone: "Asia/Shanghai",
    });
    expect(reminderSchedule("2026-10-30T15:00", "none", sentAt, "Asia/Shanghai", 10)).toEqual({
      dueAt: "2026-10-30T07:00:00.000Z",
      remindAt: "2026-10-30T06:50:00.000Z",
      repeat: "none",
      floating: true,
      timeZone: "Asia/Shanghai",
    });
    expect(reminderSchedule("2026-10-25T20:30", "none", sentAt, "Asia/Shanghai", 60)).toEqual({
      dueAt: "2026-10-25T12:30:00.000Z",
      remindAt: sentAt,
      repeat: "none",
      floating: true,
      timeZone: "Asia/Shanghai",
    });
    expect(
      reminderSchedule("2026-10-30T15:00", "none", sentAt, "Asia/Shanghai", -5),
    ).toBeUndefined();
    expect(
      reminderSchedule("2026-10-30T15:00", "none", sentAt, "Asia/Shanghai", 1.5),
    ).toBeUndefined();
    expect(reminderSchedule("2026-10-01", "none", sentAt, "Asia/Shanghai")).toBeUndefined();
    expect(reminderSchedule("2030-01-01", "none", sentAt, "Asia/Shanghai")).toBeUndefined();
    expect(reminderSchedule("2026-10-30T25:00", "none", sentAt, "Asia/Shanghai")).toBeUndefined();
    expect(reminderSchedule("下周五", "none", sentAt, "Asia/Shanghai")).toBeUndefined();
    expect(reminderSchedule("2026-10-30", "none", undefined, "Asia/Shanghai")).toBeUndefined();
    expect(
      reminderSchedule("2026-10-30T15:00", "none", sentAt, "Europe/London", 0, "Asia/Shanghai"),
    ).toEqual({
      dueAt: "2026-10-30T07:00:00.000Z",
      remindAt: "2026-10-30T07:00:00.000Z",
      repeat: "none",
      floating: false,
      timeZone: "Asia/Shanghai",
    });
  });
});
