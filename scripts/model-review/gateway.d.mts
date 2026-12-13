export interface GatewayInstall {
  readonly binary: string;
  readonly binarySha256: string;
  readonly pluginDir: string;
  readonly cacheDir: string;
  readonly version: string;
}

export interface LiveGateway {
  readonly port: number;
  readonly env: Record<string, string>;
  readonly baseURL: string;
  serve(): Promise<void>;
  stop(): void;
}

export function installGateway(): GatewayInstall;
export function magpie(
  binary: string,
  args: readonly string[],
  env: Record<string, string>,
): string;
export function startGateway(options: {
  readonly install: GatewayInstall;
  readonly root: string;
  readonly models: readonly string[];
  readonly providers: readonly unknown[];
}): Promise<LiveGateway>;
export function stopAllGateways(): void;
