import {
  CHAT_IDENTITY,
  CHAT_SOUL_SECTION,
  renderPrompt,
  SOUL_FACTORY,
} from "@himawari-agent/prompt-catalog";

export const withSoul = (system: string, version: number, soul: string): string =>
  `${system}\n\n${renderPrompt(CHAT_SOUL_SECTION, { version: String(version), soul })}`;

export const withFactorySoul = (system: string): string => withSoul(system, 1, SOUL_FACTORY.text);

export const MAIN_THREAD_SYSTEM = withFactorySoul(CHAT_IDENTITY.text);
