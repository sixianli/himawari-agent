export interface IncomingMail {
  readonly to: string;
  readonly raw: ReadableStream<Uint8Array> | Uint8Array | string;
  setReject(reason: string): void;
}

export interface IncomingMailEnvironment {
  readonly INCOMING_URL: string;
  readonly INCOMING_TOKEN: string;
}

declare const worker: {
  email(message: IncomingMail, env: IncomingMailEnvironment): Promise<void>;
};
export default worker;
