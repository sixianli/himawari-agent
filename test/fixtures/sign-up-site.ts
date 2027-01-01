import { randomBytes } from "node:crypto";
import { createServer as createHttpsServer } from "node:https";
import { behindProxy, form, page, siteCertificate } from "./sign-in-site.ts";

export const SIGN_UP_SITE_HOST = "join.himawari.test";
export const SIGN_UP_SITE = `https://${SIGN_UP_SITE_HOST}`;

const SESSION = "himawari_joined";
export const HUMAN_BOX_AT = { x: 200, y: 30 };
export const HUMAN_SUBMIT_AT = { x: 200, y: 110 };
const JOIN_FORM = `<h1>Create your free account</h1>
  <form method="post" action="/join">
    <label>Display name <input name="name"></label>
    <label>Email <input name="email" type="email"></label>
    <label>Password <input name="password" type="password" maxlength="24"></label>
    <label>Password again <input name="again" type="password" maxlength="24"></label>
    <label><input name="terms" type="checkbox" value="yes">I agree to the <a href="/terms">Terms of Service</a></label>
    <button type="submit">Create account</button>
  </form>`;
const HUMAN_FORM = `<h1>Sign Up</h1>
  <p>Start with a free, no-obligation 7-day Business plan trial. When it ends you are moved to the Free plan automatically.</p>
  <form method="post" action="/join">
    <label>Email <input name="email" type="email"></label>
    <label>Password <input name="password" type="password" maxlength="24"></label>
    <label>Retype Password <input name="again" type="password" maxlength="24"></label>
    <p>Are you human?</p>
    <label>What is 3 + 3? <input name="sum" style="position:fixed;top:0;left:0;width:400px;height:60px"></label>
    <label><input name="terms" type="checkbox" value="yes">I have read and agree to <a href="/terms">T&amp;C's</a></label>
    <button type="submit" style="position:fixed;top:80px;left:0;width:400px;height:60px">Sign up</button>
  </form>`;
const CODE_FORM = `<h1>Check your email</h1>
  <form method="post" action="/code">
    <label>Verification code <input name="code" inputmode="numeric"></label>
    <button type="submit">Verify</button>
  </form>`;

const CODE_BOXES = `<h1>Enter the 6 digits</h1>
  <form method="post" action="/code">
    ${[1, 2, 3, 4, 5, 6].map((at) => `<input class="digit" maxlength="1" aria-label="Digit ${at}">`).join("")}
    <input type="hidden" name="code">
    <button type="submit">Verify</button>
  </form>
  <script>
    const boxes = [...document.querySelectorAll(".digit")];
    boxes.forEach((box, at) => box.addEventListener("input", () => {
      document.querySelector("[name=code]").value = boxes.map(({ value }) => value).join("");
      if (box.value) boxes[at + 1]?.focus();
    }));
  </script>`;

export interface SignedUp {
  readonly name: string;
  readonly email: string;
  readonly password: string;
  readonly terms: boolean;
}

export async function startSignUpSite(
  sendMail: (to: string, body: string) => Promise<void>,
  certificate?: Awaited<ReturnType<typeof siteCertificate>>,
) {
  const { key, cert, spki } = certificate ?? (await siteCertificate(SIGN_UP_SITE_HOST));
  const joined: SignedUp[] = [];
  const confirmed: string[] = [];
  const sent: { readonly code: string; readonly token: string }[] = [];
  const cookies = new Map<string, string>();
  const site = createHttpsServer({ key, cert }, (request, response) => {
    const url = new URL(request.url ?? "/", SIGN_UP_SITE);
    const route = `${request.method} ${url.pathname}`;
    const go = (to: string, headers: Record<string, string> = {}) => {
      response.writeHead(303, { location: `${SIGN_UP_SITE}${to}`, ...headers });
      response.end();
    };
    const show = (title: string, body: string) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(page(title, body));
    };
    const session = /himawari_joined=([0-9a-f]+)/u.exec(request.headers.cookie ?? "")?.[1] ?? "";
    const email = cookies.get(session);
    if (route === "GET /") return show("Join", JOIN_FORM);
    if (route === "GET /signup") return show("Signup", HUMAN_FORM);
    if (route === "GET /terms") return show("Terms", "<p>Be kind.</p>");
    if (route === "GET /code") return show("Check your email", CODE_FORM);
    if (route === "GET /boxes") return show("Check your email", CODE_BOXES);
    if (route === "GET /home")
      return show(
        "Home",
        email && confirmed.includes(email)
          ? `<h1>Welcome, ${email}</h1><p>Your free plan is ready.</p>`
          : "<h1>You are not signed in</h1>",
      );
    if (route === "GET /activate") {
      if (url.searchParams.get("token") !== sent.at(-1)?.token || !email)
        return show("Activate", "<h1>This link does not work</h1>");
      confirmed.push(email);
      return show(
        "Activated",
        `<h1>Your account is ready</h1><p>Keep this page: ${SIGN_UP_SITE}${request.url}</p>`,
      );
    }
    const posted = async () => {
      const fields = await form(request);
      if (route === "POST /join") {
        const account = {
          name: fields.get("name") ?? "",
          email: fields.get("email") ?? "",
          password: fields.get("password") ?? "",
          terms: fields.get("terms") === "yes",
        };
        if (fields.has("sum") && fields.get("sum") !== "6")
          return show("Signup", `<p>Please answer the question.</p>${HUMAN_FORM}`);
        if (!account.email || !account.password || account.password !== fields.get("again"))
          return show("Join", `<p>The passwords do not match.</p>${JOIN_FORM}`);
        joined.push(account);
        const mail = {
          code: String(100_000 + (randomBytes(4).readUInt32BE() % 900_000)),
          token: randomBytes(16).toString("hex"),
        };
        sent.push(mail);
        const made = randomBytes(16).toString("hex");
        cookies.set(made, account.email);
        await sendMail(
          account.email,
          `Your verification code is ${mail.code}.\r\nOr open ${SIGN_UP_SITE}/activate?token=${mail.token}`,
        );
        return go("/code", {
          "set-cookie": `${SESSION}=${made}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600`,
        });
      }
      if (fields.get("code") !== sent.at(-1)?.code || !email)
        return show("Check your email", `<p>That code is wrong.</p>${CODE_FORM}`);
      confirmed.push(email);
      return go("/home");
    };
    if (route === "POST /join" || route === "POST /code") {
      posted().catch(() => response.destroy());
      return;
    }
    response.writeHead(404).end();
  });
  const { proxy, tunnel, close } = await behindProxy(site, SIGN_UP_SITE_HOST);
  return { trustedSpki: spki, proxy, tunnel, joined, confirmed, sent, close };
}
