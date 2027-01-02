import { type PromptEntry, promptCatalogEntries } from "@himawari-agent/prompt-catalog";
import { describe, expect, it } from "vitest";

const SETTINGS_PLACE =
  /设置[页里]|设置\s*›|System Settings|Settings\s*›|数据和应用|健康页|提醒页|“它能替你做的”/u;
const SWITCHING = /打开|改(?!过)|点|选|新建|添加|连/u;
const TOLD_NOT_TO = /不要|不叫|别叫/u;

const OLDER_APP = "旧版 App 没有授权卡，只能这样说；旧版没人用后删掉";

const REGISTERED: Readonly<Record<string, string>> = {
  "tools.result.photos.switched-off": OLDER_APP,
  "tools.result.health-read.switched-off": OLDER_APP,
  "tools.result.messages.switched-off": OLDER_APP,
  "tools.result.messages.not-allowed": OLDER_APP,
  "tools.result.files.switched-off": OLDER_APP,
  "tools.result.files.no-folder": OLDER_APP,
  "tools.result.files.unreachable": OLDER_APP,
  "tools.result.connect.old-app": OLDER_APP,
  "tools.result.device-action.usage.phone-apps-look-up":
    "iPhone 的“缩放”是系统辅助功能，系统不让 App 代开，也没有可以弹的窗口",
  "chat.runtime-environment.device-now": "LINE 的聊天记录只能由用户在 LINE 自己的设置里导出",
};

const wordsOf = ({ segments }: PromptEntry) =>
  segments.map((part) => (part.kind === "text" ? part.text : " ")).join("");

const sendsOwnerToSettings = (words: string) =>
  words
    .split(/[。；\n]/u)
    .filter(
      (sentence) =>
        SETTINGS_PLACE.test(sentence) && SWITCHING.test(sentence) && !TOLD_NOT_TO.test(sentence),
    );

describe("[ADR-0449] what the model is told never makes the owner go and find a switch", () => {
  const sending = promptCatalogEntries()
    .filter(({ layer }) => layer !== "background")
    .map((entry) => ({ id: entry.id, sentences: sendsOwnerToSettings(wordsOf(entry)) }))
    .filter(({ sentences }) => sentences.length > 0);

  it("finds no such sentence outside the registered ones", () => {
    expect(sending.filter(({ id }) => REGISTERED[id] === undefined)).toEqual([]);
  });

  it("drops a registration as soon as its sentence is gone", () => {
    const found = new Set(sending.map(({ id }) => id));
    expect(Object.keys(REGISTERED).filter((id) => !found.has(id))).toEqual([]);
  });

  it("catches the sentence that started this, and lets the opposite instruction through", () => {
    expect(
      sendsOwnerToSettings(
        "告诉用户 iPhone 在“数据和应用 › 文件”里、Mac 在 Himawari 的设置里点“添加文件夹”选一个",
      ),
    ).toHaveLength(1);
    expect(sendsOwnerToSettings("缺权限时授权卡会自动出来，不要叫用户自己去设置里开")).toEqual([]);
  });
});
