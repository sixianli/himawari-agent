import { tmpdir } from "node:os";
import path from "node:path";
import { launchMacChrome, type MacChrome } from "../fixtures/chrome-extension.ts";
import { ProductPathDevice } from "../fixtures/product-path-device-client.ts";

const CONNECT_MS = 30_000;
const EVIDENCE = path.dirname(
  process.env["HIMAWARI_IOS_E2E_READY"] ?? path.join(tmpdir(), "ready"),
);

export class OwnersMac {
  readonly #options: {
    readonly origin: string;
    readonly caPath: string;
    readonly pageProxy: string;
    readonly setupCode: () => Promise<string>;
    readonly note?: (line: string) => void;
  };
  #device: ProductPathDevice | undefined;
  #chrome: MacChrome | undefined;

  constructor(options: {
    readonly origin: string;
    readonly caPath: string;
    readonly pageProxy: string;
    readonly setupCode: () => Promise<string>;
    readonly note?: (line: string) => void;
  }) {
    this.#options = options;
  }

  async #signedIn(): Promise<ProductPathDevice> {
    if (this.#device) return this.#device;
    const { origin, caPath, setupCode } = this.#options;
    const device = await ProductPathDevice.connect({
      origin,
      frontPort: Number(new URL(origin).port),
      certificateAuthority: caPath,
    });
    await device.signIn(await setupCode(), "E2E Mac", "mac");
    this.#device = device;
    return device;
  }

  async connect(withinMs = CONNECT_MS): Promise<void> {
    if (this.#chrome) return;
    const device = await this.#signedIn();
    const chrome = await launchMacChrome({
      origin: this.#options.origin,
      token: async () => {
        const reply = await device.post("browser/chrome/token", {});
        if (reply.status !== 200) throw new Error(`MAC_CHROME_TOKEN ${reply.status}`);
        return reply.json<{ token: string }>().token;
      },
      pageProxy: this.#options.pageProxy,
    });
    this.#chrome = chrome;
    try {
      await this.#until(true, withinMs);
    } catch (error) {
      const steps = `${await chrome.steps()} ${await chrome.heldUpBy(path.join(EVIDENCE, `mac-chrome-${Date.now()}`))}`;
      this.#chrome = undefined;
      await chrome.close();
      throw new Error(`${error instanceof Error ? error.message : String(error)} ${steps}`);
    }
    this.#options.note?.(`MAC_CHROME ${await chrome.steps()}`);
  }

  async disconnect(): Promise<void> {
    const chrome = this.#chrome;
    if (!chrome) return;
    this.#chrome = undefined;
    await chrome.close();
    await this.#until(false, CONNECT_MS);
  }

  async #until(connected: boolean, withinMs: number): Promise<void> {
    const device = await this.#signedIn();
    const deadline = Date.now() + withinMs;
    while (Date.now() < deadline) {
      const reply = await device.get("browser/chrome");
      if (reply.status === 200 && reply.json<{ connected: boolean }>().connected === connected)
        return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(connected ? "OWNERS_MAC_NOT_CONNECTED" : "OWNERS_MAC_STILL_CONNECTED");
  }
}
