import {
  ApplicationPortError,
  type GatewayAuthenticationContext,
  type PayloadProtectorPort,
  type PayloadStorePort,
  PORT_ERROR_CODES,
  type ThreadArtifact,
  type ThreadArtifactScope,
  type ThreadArtifactStorePort,
} from "@himawari-agent/application";
import { createAgentId, createOwnerId } from "@himawari-agent/domain";

const UPLOADED_IMAGE_CONTENT_TYPE = "text/x-himawari-image";
const UPLOADED_IMAGE = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;
const SENT_FILE_ORIGINAL_REF = /^payload:chat-file:[0-9a-f]{64}$/;

export interface BrowserThreadFileContent {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly fileName: string;
}

export interface HttpGatewayFilesPort {
  content(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly agentId: string;
    readonly fileId: string;
  }): Promise<BrowserThreadFileContent>;
  sentOriginal(input: {
    readonly authentication: GatewayAuthenticationContext;
    readonly agentId: string;
    readonly ref: string;
  }): Promise<BrowserThreadFileContent>;
}

export interface BrowserThreadFilesOptions {
  readonly ownerId: string;
  readonly agentId: string;
  readonly store: ThreadArtifactStorePort;
  readonly payloads: () => PayloadStorePort;
  readonly protector: PayloadProtectorPort;
}

function fileName(path: string): string {
  return path.split("/").at(-1) || path;
}

function notFound(): never {
  throw new ApplicationPortError(PORT_ERROR_CODES.NOT_FOUND, "File was not found");
}

export class BrowserThreadFiles implements HttpGatewayFilesPort {
  readonly #options: BrowserThreadFilesOptions;

  constructor(options: BrowserThreadFilesOptions) {
    this.#options = options;
  }

  #scope(
    authentication: GatewayAuthenticationContext | null,
    agentId: string,
  ): ThreadArtifactScope {
    const ownerId = authentication ? authentication.ownerId : this.#options.ownerId;
    if (ownerId !== this.#options.ownerId || agentId !== this.#options.agentId)
      throw new ApplicationPortError(PORT_ERROR_CODES.NOT_AUTHORITATIVE, "File scope mismatch");
    return { ownerId: createOwnerId(ownerId), agentId: createAgentId(agentId) };
  }

  async content(input: Parameters<HttpGatewayFilesPort["content"]>[0]) {
    const scope = this.#scope(input.authentication, input.agentId);
    const artifact = (await this.#options.store.get({ ...scope, id: input.fileId })) ?? notFound();
    const { bytes, mediaType } = await this.#read(scope, artifact);
    return Object.freeze({
      bytes,
      mediaType,
      fileName: fileName(artifact.path),
    });
  }

  async sentOriginal(input: Parameters<HttpGatewayFilesPort["sentOriginal"]>[0]) {
    const scope = this.#scope(input.authentication, input.agentId);
    if (!SENT_FILE_ORIGINAL_REF.test(input.ref)) notFound();
    const payload = (await this.#options.payloads().get(input.ref)) ?? notFound();
    const bytes = await this.#options.protector.unprotect({ ...scope, payload });
    return Object.freeze({
      bytes,
      mediaType: payload.contentType,
      fileName: input.ref.slice(input.ref.lastIndexOf(":") + 1),
    });
  }

  async #read(
    scope: ThreadArtifactScope,
    artifact: ThreadArtifact,
  ): Promise<{ readonly bytes: Uint8Array; readonly mediaType: string }> {
    if (artifact.copyRef === null)
      throw new ApplicationPortError(PORT_ERROR_CODES.INVALID_OPERATION, "File copy was not kept");
    const payload = (await this.#options.payloads().get(artifact.copyRef)) ?? notFound();
    const bytes = await this.#options.protector.unprotect({ ...scope, payload });
    if (artifact.source !== "upload" || payload.contentType !== UPLOADED_IMAGE_CONTENT_TYPE)
      return { bytes, mediaType: artifact.mediaType };
    const image = UPLOADED_IMAGE.exec(new TextDecoder().decode(bytes)) ?? notFound();
    return {
      bytes: Buffer.from(image[2] ?? "", "base64"),
      mediaType: image[1] ?? artifact.mediaType,
    };
  }
}
