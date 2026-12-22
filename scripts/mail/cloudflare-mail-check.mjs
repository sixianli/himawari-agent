import { call, fail, plain } from "./cloudflare-mail-api.mjs";

const read = (route) => call("GET", route);

export async function checkMailAccount({ accountId, zoneId }) {
  const zone = `/zones/${zoneId}`;
  const account = `/accounts/${accountId}`;

  const personal = await read("/user/tokens/verify");
  const verified = personal.ok ? personal : await read(`${account}/tokens/verify`);
  console.log(`MAIL_CHECK_TOKEN ${verified.ok ? plain(verified.result?.status) : verified.status}`);
  if (!verified.ok || verified.result?.status !== "active") fail("TOKEN_NOT_ACTIVE");

  const missing = [];
  for (const [name, route] of [
    ["Zone Settings", `${zone}/email/routing`],
    ["DNS", `${zone}/dns_records`],
    ["Email Routing Rules", `${zone}/email/routing/rules/catch_all`],
    ["Workers Scripts", `${account}/workers/scripts`],
  ]) {
    const { ok, status } = await read(route);
    console.log(`MAIL_CHECK_PERMISSION ${name} ${ok ? "ok" : `refused ${status}`}`);
    if (!ok) missing.push(name);
  }
  if (missing.length > 0) fail(`PERMISSION_MISSING ${missing.join(", ")}`);

  const wide = [];
  for (const [name, route] of [
    ["Access", `${account}/access/apps`],
    ["Members", `${account}/members`],
    ["Tunnels", `${account}/cfd_tunnel`],
    ["Firewall", `${zone}/firewall/access_rules/rules`],
  ])
    if ((await read(route)).ok) wide.push(name);
  if (wide.length > 0) fail(`PERMISSION_TOO_WIDE ${wide.join(", ")}`);

  const subscriptions = await read(`${account}/subscriptions`);
  if (!subscriptions.ok || !Array.isArray(subscriptions.result))
    fail(`SUBSCRIPTIONS_UNREADABLE ${subscriptions.status}`);
  console.log(`MAIL_CHECK_SUBSCRIPTIONS count=${subscriptions.result.length}`);
  for (const { rate_plan: plan, price, currency, state } of subscriptions.result)
    console.log(
      `MAIL_CHECK_SUBSCRIPTION ${plain(plan?.id)} price=${plain(price)} ${plain(currency)} state=${plain(state)}`,
    );
  if (subscriptions.result.some(({ price }) => price !== 0)) fail("PAID_SUBSCRIPTION");
}
