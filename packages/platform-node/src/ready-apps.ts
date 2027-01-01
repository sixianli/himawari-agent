import type { AppConnectionDefinition } from "./app-connections.js";

export const READY_APPS: readonly AppConnectionDefinition[] = [
  {
    name: "google_drive",
    title: "Google 云端硬盘",
    titles: { en: "Google Drive", ja: "Google ドライブ" },
    serverUrl: "https://drivemcp.googleapis.com/mcp/v1",
    websiteUrl: "https://drive.google.com/",
    trustsReadOnlyLabels: true,
    signIn: {
      scope: "https://www.googleapis.com/auth/drive",
      parameters: { access_type: "offline", prompt: "consent" },
      clientSetupUrl:
        "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true",
    },
  },
];

export function withReadyApps(
  configured: readonly AppConnectionDefinition[],
  ready: readonly AppConnectionDefinition[] = READY_APPS,
): readonly AppConnectionDefinition[] {
  return [
    ...configured,
    ...ready.filter(
      ({ name, serverUrl }) =>
        !configured.some((entry) => entry.name === name || entry.serverUrl === serverUrl),
    ),
  ];
}
