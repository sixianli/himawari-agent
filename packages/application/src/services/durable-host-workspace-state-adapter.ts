import {
  ApplicationPortError,
  type HostDirectoryGrant,
  type HostFileStatePort,
  type HostTrashRecord,
  type JsonObject,
  type PermanentDeletionPlan,
  PORT_ERROR_CODES,
  type PreparedFileOperation,
  type StateStorePort,
} from "../ports/index.js";

export class DurableHostWorkspaceStateAdapter implements HostFileStatePort {
  readonly #state: StateStorePort;

  constructor(state: StateStorePort) {
    this.#state = state;
  }

  saveGrant(value: HostDirectoryGrant, expectedRevision: number | null) {
    return this.#save("directory-grant", value.id, value, expectedRevision);
  }
  readGrant(id: string) {
    return this.#read<HostDirectoryGrant>("directory-grant", id);
  }
  savePrepared(value: PreparedFileOperation, expectedRevision: number | null) {
    return this.#save("file-operation", value.id, value, expectedRevision);
  }
  readPrepared(id: string) {
    return this.#read<PreparedFileOperation>("file-operation", id);
  }
  async saveTrash(value: HostTrashRecord) {
    const current = await this.#state.read(key("host-trash", value.id));
    await this.#state.compareAndSet({
      key: key("host-trash", value.id),
      expectedRevision: current?.revision ?? null,
      value: json(value),
    });
    return value;
  }
  readTrash(id: string) {
    return this.#read<HostTrashRecord>("host-trash", id);
  }
  saveDeletionPlan(value: PermanentDeletionPlan, expectedRevision: number | null) {
    return this.#save("permanent-deletion", value.id, value, expectedRevision);
  }
  readDeletionPlan(id: string) {
    return this.#read<PermanentDeletionPlan>("permanent-deletion", id);
  }
  async #save<TValue>(
    kind: string,
    id: string,
    value: TValue,
    expectedRevision: number | null,
  ): Promise<TValue> {
    await this.#state.compareAndSet({ key: key(kind, id), expectedRevision, value: json(value) });
    return value;
  }
  async #read<TValue>(kind: string, id: string): Promise<TValue | undefined> {
    return (await this.#state.read(key(kind, id)))?.value as TValue | undefined;
  }
}

function key(kind: string, id: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id))
    throw new ApplicationPortError(
      PORT_ERROR_CODES.INVALID_OPERATION,
      "Host/workspace record ID is unsafe",
    );
  return `host-workspace:${kind}:${id}`;
}

function json(value: unknown): JsonObject {
  return JSON.parse(JSON.stringify(value)) as JsonObject;
}

export function hostDirectoryGrantStateKey(id: string): string {
  return key("directory-grant", id);
}
