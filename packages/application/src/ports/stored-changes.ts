export interface StoredChangesPort {
  version(): number;
  subscribe(listener: () => void): () => void;
}
