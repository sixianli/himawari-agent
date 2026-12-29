import { launchMacChrome, type MacChrome } from "../fixtures/chrome-extension.ts";
import { ProductPathDevice } from "../fixtures/product-path-device-client.ts";

const CONNECT_MS = 30_000;

export class OwnersMac {
  readonly #options: {
    readonly origin: string;
    readonly caPath: string;
    readonly pageProxy: string;
    readonly setupCode: () => Promise<string>;
  };
  #device: ProductPathDevice | undefined;
  #chrome: MacChrome | undefined;

  constructor(options: {
    readonly origin: string;
    readonly caPath: string;
    readonly pageProxy: string;
    readonly setupCode: () => Promise<string>;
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

  async connect(): Promise<void> {
    if (this.#chrome) return;
    const device = await this.#signedIn();
    this.#chrome = await launchMacChrome({
      origin: this.#options.origin,
      token: async () => {
        const reply = await device.post("browser/chrome/token", {});
        if (reply.status !== 200) throw new Error(`MAC_CHROME_TOKEN ${reply.status}`);
        return reply.json<{ token: string }>().token;
      },
      pageProxy: this.#options.pageProxy,
    });
    await this.#until(true);
  }

  async disconnect(): Promise<void> {
    const chrome = this.#chrome;
    if (!chrome) return;
    this.#chrome = undefined;
    await chrome.close();
    await this.#until(false);
  }

  async #until(connected: boolean): Promise<void> {
    const device = await this.#signedIn();
    const deadline = Date.now() + CONNECT_MS;
    while (Date.now() < deadline) {
      const reply = await device.get("browser/chrome");
      if (reply.status === 200 && reply.json<{ connected: boolean }>().connected === connected)
        return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(connected ? "OWNERS_MAC_NOT_CONNECTED" : "OWNERS_MAC_STILL_CONNECTED");
  }
}
