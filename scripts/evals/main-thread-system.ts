import {
  CHAT_IDENTITY,
  CHAT_SOUL_SECTION,
  renderPrompt,
  SOUL_FACTORY,
} from "@himawari-agent/prompt-catalog";

export const FACTORY_SOUL = renderPrompt(CHAT_SOUL_SECTION, {
  version: "1",
  soul: SOUL_FACTORY.text,
});

export const withFactorySoul = (system: string): string => `${system}\n\n${FACTORY_SOUL}`;

export const MAIN_THREAD_SYSTEM = withFactorySoul(CHAT_IDENTITY.text);
