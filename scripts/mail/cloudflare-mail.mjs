#!/usr/bin/env node
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fail, MailFailure, must, plain } from "./cloudflare-mail-api.mjs";
import { checkMailAccount } from "./cloudflare-mail-check.mjs";

const mode = process.argv[2] ?? "check";
const configFile = process.argv[3] ?? path.join(import.meta.dirname, "cloudflare-mail.json");
const workerFile = path.join(import.meta.dirname, "incoming-mail-worker.mjs");
const MODULE = "incoming-mail-worker.mjs";

function readConfig() {
  const config = JSON.parse(readFileSync(configFile, "utf8"));
  if (![config.accountId, config.zoneId].every((id) => /^[0-9a-f]{32}$/u.test(id ?? "")))
    fail("CONFIG_INVALID");
  if (!URL.canParse(config.incomingUrl) || !/^[a-z0-9-]+$/u.test(config.worker ?? ""))
    fail("CONFIG_INVALID");
  return config;
}

async function forwarder(config, { rotate }) {
  const scripts = await must(
    "WORKERS_LIST",
    "GET",
    `/accounts/${config.accountId}/workers/scripts`,
  );
  const existing = scripts.some(({ id }) => id === config.worker);
  const secret = existing && !rotate ? null : randomBytes(32).toString("hex");
  const form = new FormData();
  form.set(
    "metadata",
    JSON.stringify({
      main_module: MODULE,
      compatibility_date: config.compatibilityDate,
      bindings: [
        { type: "plain_text", name: "INCOMING_URL", text: config.incomingUrl },
        ...(secret ? [{ type: "secret_text", name: "INCOMING_TOKEN", text: secret }] : []),
      ],
      ...(secret ? {} : { keep_bindings: ["secret_text"] }),
    }),
  );
  form.set(
    MODULE,
    new File([readFileSync(workerFile)], MODULE, { type: "application/javascript+module" }),
  );
  await must(
    "WORKER_UPLOAD",
    "PUT",
    `/accounts/${config.accountId}/workers/scripts/${config.worker}`,
    form,
  );
  console.log(
    secret
      ? `MAIL_FORWARDER_TOKEN_SHA256 ${createHash("sha256").update(secret).digest("hex")}`
      : "MAIL_FORWARDER_TOKEN kept",
  );
}

async function serverIsReady({ incomingUrl }) {
  const answer = await fetch(incomingUrl, {
    method: "POST",
    headers: { "content-type": "message/rfc822" },
    body: "x",
    redirect: "manual",
  });
  await answer.body?.cancel();
  console.log(`MAIL_SERVER_WITHOUT_TOKEN ${answer.status}`);
  if (answer.status !== 401) fail(`SERVER_NOT_READY ${answer.status}`);
}

async function nobodyElseReceives({ zoneId, domain }) {
  const records = await must(
    "DNS_LIST",
    "GET",
    `/zones/${zoneId}/dns_records?type=MX&name=${domain}&per_page=100`,
  );
  const others = records.filter(({ content }) => !/\.mx\.cloudflare\.net\.?$/u.test(content));
  if (others.length > 0) fail(`OTHER_MAIL_SERVER ${plain(others[0].content)}`);
}

async function open(config) {
  await serverIsReady(config);
  await nobodyElseReceives(config);
  const zone = `/zones/${config.zoneId}/email/routing`;
  const before = await must("ROUTING_READ", "GET", zone);
  if (!before?.enabled) await must("ROUTING_ENABLE", "POST", `${zone}/dns`, {});
  await must("CATCH_ALL_SET", "PUT", `${zone}/rules/catch_all`, {
    name: "Himawari",
    enabled: true,
    matchers: [{ type: "all" }],
    actions: [{ type: "worker", value: [config.worker] }],
  });
  await report(config);
}

async function close(config) {
  await must("CATCH_ALL_SET", "PUT", `/zones/${config.zoneId}/email/routing/rules/catch_all`, {
    name: "Himawari",
    enabled: false,
    matchers: [{ type: "all" }],
    actions: [{ type: "drop" }],
  });
  await report(config);
}

async function report({ zoneId }) {
  const zone = `/zones/${zoneId}/email/routing`;
  const settings = await must("ROUTING_READ", "GET", zone);
  const rule = await must("CATCH_ALL_READ", "GET", `${zone}/rules/catch_all`);
  console.log(
    `MAIL_ROUTING enabled=${plain(settings?.enabled)} status=${plain(settings?.status)} catch_all=${plain(rule?.enabled)} to=${plain(rule?.actions?.[0]?.type)}`,
  );
}

const MODES = {
  check: async () => {},
  forwarder: (config) => forwarder(config, { rotate: false }),
  "forwarder-new-token": (config) => forwarder(config, { rotate: true }),
  open,
  close,
};

try {
  if (!process.env.CLOUDFLARE_MAIL_TOKEN) fail("TOKEN_MISSING");
  if (!Object.hasOwn(MODES, mode)) fail("MODE_UNKNOWN");
  const config = readConfig();
  if (mode !== "close") await checkMailAccount(config);
  await MODES[mode](config);
  console.log("MAIL_RESULT passed");
} catch (error) {
  console.log(
    `MAIL_RESULT failed ${error instanceof MailFailure ? error.message : `UNEXPECTED ${plain(error?.name)}`}`,
  );
  process.exitCode = 1;
}
