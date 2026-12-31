import { slot, templatePrompt, text } from "./entry.js";

export const PICTURE_ASKED = templatePrompt({
  id: "view.asked",
  purpose: "单独看一次图时跟在图片后面的这一句：用户说的话",
  usedBy: ["packages/runtime-pi/src/picture-glance.ts"],
  layer: "last-user-message",
  output: "free-text",
  segments: [text("用户现在说："), slot("asked")],
});
