const apiBase = process.env.CLOUDFLARE_API_BASE ?? "https://api.cloudflare.com/client/v4";

export class MailFailure extends Error {}

export function fail(reason) {
  throw new MailFailure(reason);
}

export async function call(method, route, body) {
  const form = body instanceof FormData;
  const response = await fetch(`${apiBase}${route}`, {
    method,
    headers: {
      authorization: `Bearer ${process.env.CLOUDFLARE_MAIL_TOKEN}`,
      ...(body && !form ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: form ? body : JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => null);
  return {
    ok: response.ok && payload?.success === true,
    status: response.status,
    codes: (payload?.errors ?? []).map(({ code }) => plain(code)).join(","),
    result: payload?.result,
  };
}

export async function must(step, method, route, body) {
  const answer = await call(method, route, body);
  if (!answer.ok) fail(`${step} ${answer.status} ${answer.codes}`.trim());
  return answer.result;
}

export function plain(value) {
  return String(value ?? "unknown")
    .replace(/[^\w .:/-]/gu, "")
    .slice(0, 80);
}
