import { EnvHttpProxyAgent, fetch } from "undici";
import { afterAll, describe, expect, it } from "vitest";
import { productionChatAppAdapters } from "../../apps/agent-service/src/production-chat-app-connections.js";
import { readAppMark } from "../../packages/platform-node/src/app-connection-profiles.js";
import { appWebsites } from "../../packages/platform-node/src/app-connections.js";
import { isSharp, pictureInDataUri } from "../../packages/platform-node/src/app-picture.js";
import { READY_APPS } from "../../packages/platform-node/src/ready-apps.js";

const dispatcher = new EnvHttpProxyAgent();
afterAll(() => dispatcher.close());

const services = [
  ...READY_APPS.map(({ title, titles, serverUrl, websiteUrl }) => ({
    title,
    names: [title, ...Object.values(titles ?? {})],
    serverUrl,
    websiteUrl,
  })),
  ...productionChatAppAdapters().map(({ title, website }) => ({
    title,
    names: [title],
    serverUrl: website,
    websiteUrl: undefined,
  })),
];

describe("[I-270101-fza6] every app the App offers has its own sharp icon on the real Internet", () => {
  it.each(services)("$title", async ({ names, serverUrl, websiteUrl }) => {
    const mark = await readAppMark(
      [],
      async (url, signal) =>
        (await fetch(url.href, { signal, redirect: "manual", dispatcher })) as unknown as Response,
      appWebsites({ websiteUrls: [websiteUrl], serverUrl, signInUrls: [], names }),
      names,
    );
    if (mark.light === null && mark.refused) return console.log("REFUSED_BY_STORE");
    const picture = mark.light === null ? undefined : pictureInDataUri(mark.light);
    expect(picture && isSharp(picture), `${names[0]}: ${picture?.width ?? 0}`).toBe(true);
  });
});
