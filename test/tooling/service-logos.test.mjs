import { describe, expect, it } from "vitest";
import {
  readSizes,
  readSources,
  serviceLogoProblems,
  sharpnessProblems,
} from "../../scripts/check-service-logos.mjs";

const codes = (swift, allowed = []) =>
  serviceLogoProblems([["HimawariManage/HerHubPages.swift", swift]], allowed).map(
    (problem) => problem.split(" ")[0],
  );

describe("[I-270101-fza6] a row that stands for an outside service shows that service's own icon", () => {
  it("catches the LINE row as it was when Andy circled it", () => {
    expect(
      codes(
        "HerLinkLabel(title: app.title, icon: .message, value: app.connected ? M.connectionConnected : M.gmailNotConnected)",
      ),
    ).toEqual(["SERVICE_LOGO_GENERIC"]);
  });

  it("catches the Google Drive row that stayed on a generic icon when it had no picture", () => {
    expect(
      codes(
        "AppLogo(light: app.logo?.light, dark: app.logo?.dark, fallback: app.name == GmailStore.source ? .mail : .apps)",
      ),
    ).toEqual(["SERVICE_LOGO_NEVER_ASKED"]);
  });

  it("catches a generic icon on its own line and is not fooled by a neighbour", () => {
    expect(
      codes(`SettingsRow(
                icon: .world,
                title: site.host
            )
            SettingsRow(icon: .world, service: .site(site.host))`),
    ).toEqual(["SERVICE_LOGO_GENERIC"]);
  });

  it("lets through a row that says which service it stands for", () => {
    expect(
      codes(`HerLinkLabel(title: app.title, service: .chatApp(app.name), icon: .message)
        ServiceLogo(.app(app), fallback: .apps)
        Icon(.folder)
        .message(app)`),
    ).toEqual([]);
  });

  it("lets through a generic icon with a reason and drops a reason nobody needs", () => {
    const entry = {
      file: "HimawariManage/HerHubPages.swift",
      text: "M.agentConnect",
      why: "一个动作",
    };
    expect(codes("HerLinkLabel(title: M.agentConnect, icon: .affiliate)", [entry])).toEqual([]);
    expect(codes("Text(title)", [entry])).toEqual(["SERVICE_LOGO_REASON_STALE"]);
  });

  it("catches a row that needs more pixels than the server calls sharp", () => {
    expect(sharpnessProblems({ rowPoints: 26, sharpSide: 24 })).toHaveLength(1);
    expect(sharpnessProblems({ rowPoints: 26, sharpSide: 96 })).toEqual([]);
  });

  it("finds nothing in the App as it is", () => {
    expect(serviceLogoProblems(readSources())).toEqual([]);
    expect(sharpnessProblems(readSizes())).toEqual([]);
  });
});
