import { pathToFileURL } from "node:url";
import { ascClient, findApp } from "./asc-api.mjs";

const installable = new Set(["READY_FOR_BETA_TESTING", "IN_BETA_TESTING"]);
const stillWorking = new Set(["PROCESSING", "IN_EXPORT_COMPLIANCE_REVIEW"]);

export function judgeBuild(build) {
  if (!build) return { state: "waiting", reason: "not-listed-yet" };
  const { processingState, expired, internalBuildState } = build;
  if (expired) return { state: "failed", reason: "expired" };
  if (processingState === "FAILED" || processingState === "INVALID")
    return { state: "failed", reason: `processing-${processingState.toLowerCase()}` };
  if (
    processingState === "PROCESSING" ||
    !internalBuildState ||
    stillWorking.has(internalBuildState)
  )
    return {
      state: "waiting",
      reason: `processing=${processingState} internal=${internalBuildState ?? "none"}`,
    };
  if (processingState === "VALID" && installable.has(internalBuildState))
    return { state: "ready", reason: internalBuildState };
  return { state: "failed", reason: `internal=${internalBuildState}` };
}

export function describeBuild(build) {
  if (!build) return "ASC_BUILD missing";
  return `ASC_BUILD ${build.version} uploaded=${build.uploadedDate} processing=${build.processingState} internal=${build.internalBuildState ?? "none"} expired=${build.expired} nonExemptEncryption=${build.usesNonExemptEncryption ?? "unset"}`;
}

async function readBuilds(get, appId, filter) {
  const page = await get(
    `/v1/builds?filter[app]=${appId}${filter}&sort=-uploadedDate&include=buildBetaDetail&fields[buildBetaDetails]=internalBuildState&limit=10`,
  );
  const details = new Map(
    (page.included ?? [])
      .filter((item) => item.type === "buildBetaDetails")
      .map((item) => [item.id, item.attributes.internalBuildState]),
  );
  return page.data.map((item) => ({
    ...item.attributes,
    internalBuildState: details.get(item.relationships?.buildBetaDetail?.data?.id),
  }));
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index > 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const get = ascClient(process.env, "ASC_BUILD_MISSING_KEYS");
  const bundleId = process.env.ASC_BUNDLE_ID ?? "win.siyi.himawari.app";
  const app = await findApp(get, bundleId);
  if (!app) {
    console.log(`ASC_BUILD_NO_APP bundle ${bundleId}`);
    process.exit(1);
  }
  const version = option("--version");
  if (!version) {
    for (const build of (await readBuilds(get, app.id, "")).slice(
      0,
      Number(option("--latest") ?? 4),
    ))
      console.log(
        `${describeBuild(build)} -> ${judgeBuild(build).state} ${judgeBuild(build).reason}`,
      );
    return;
  }
  const deadline = Date.now() + Number(option("--wait-minutes") ?? 0) * 60_000;
  const pause = Number(option("--poll-seconds") ?? 30) * 1000;
  for (;;) {
    const [build] = await readBuilds(
      get,
      app.id,
      `&filter[version]=${encodeURIComponent(version)}`,
    );
    const verdict = judgeBuild(build);
    console.log(`${describeBuild(build)} -> ${verdict.state} ${verdict.reason}`);
    if (verdict.state === "ready") return;
    if (verdict.state === "failed") {
      console.error(`ASC_BUILD_NOT_INSTALLABLE ${version} ${verdict.reason}`);
      process.exit(1);
    }
    if (Date.now() >= deadline) {
      console.error(`ASC_BUILD_STILL_PROCESSING ${version} ${verdict.reason}`);
      process.exit(1);
    }
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
