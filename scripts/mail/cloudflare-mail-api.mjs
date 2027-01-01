import { cloudflare } from "../cloudflare-api.mjs";

export { CloudflareFailure as MailFailure, fail, plain } from "../cloudflare-api.mjs";
export const { call, must } = cloudflare("CLOUDFLARE_MAIL_TOKEN");
