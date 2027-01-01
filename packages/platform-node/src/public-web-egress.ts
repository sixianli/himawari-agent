import { lookup } from "node:dns";
import { isIP, type LookupFunction } from "node:net";
import { Agent, buildConnector, type Dispatcher } from "undici";

function denied(code: string): Error {
  return Object.assign(new Error(code), { code });
}

export const ANY_PUBLIC_HTTPS_SITE = "any-public-https-site";

export function createPublicWebDispatcher(input: {
  readonly allowedTargets: readonly string[] | typeof ANY_PUBLIC_HTTPS_SITE;
  readonly isPublicAddress: (address: string) => boolean;
}): Dispatcher {
  const allowed =
    input.allowedTargets === ANY_PUBLIC_HTTPS_SITE ? null : new Set(input.allowedTargets);
  const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
    lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) {
        callback(error, "");
        return;
      }
      if (!addresses.length || addresses.some(({ address }) => !input.isPublicAddress(address))) {
        callback(denied("WEB_EGRESS_ADDRESS_DENIED"), "");
        return;
      }
      const usable = options.family
        ? addresses.filter(({ family }) => family === options.family)
        : addresses;
      const first = usable[0];
      if (!first) {
        callback(denied("WEB_EGRESS_ADDRESS_DENIED"), "");
        return;
      }
      if (options.all) callback(null, usable);
      else callback(null, first.address, first.family);
    });
  };
  const connect = buildConnector({ lookup: publicOnlyLookup });
  return new Agent({
    connect: (options, callback) => {
      const port = options.port || "443";
      if (
        options.protocol !== "https:" ||
        !(allowed ? allowed.has(`${options.hostname}:${port}`) : port === "443")
      ) {
        callback(denied("WEB_EGRESS_TARGET_DENIED"), null);
        return;
      }
      const literal = options.hostname.replace(/^\[|\]$/gu, "");
      if (isIP(literal) && !input.isPublicAddress(literal)) {
        callback(denied("WEB_EGRESS_ADDRESS_DENIED"), null);
        return;
      }
      connect(options, callback);
    },
  });
}
