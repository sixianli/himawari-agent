import type { ThreadArtifactKind, ThreadArtifactSource } from "../ports/thread-artifacts.js";

export interface FileVersionEvidence {
  readonly artifactId: string;
  readonly path: string;
  readonly source: ThreadArtifactSource;
  readonly kind: ThreadArtifactKind;
  readonly uploadRef: string | null;
  readonly copyRef: string | null;
  readonly sha256: string | null;
  readonly sizeBytes: number;
  readonly live: boolean;
  readonly inDeletedRound: boolean;
  readonly foundAlreadyThere: boolean;
}

export interface AttachedFileEvidence {
  readonly name: string;
  readonly uploadRef: string;
  readonly copyRef: string | null;
  readonly kind: ThreadArtifactKind;
  readonly sizeBytes: number;
}

export interface ComputerFileRemoval {
  readonly path: string;
  readonly sha256: string | null;
  readonly sizeBytes: number | null;
}

export interface FileDeletionPlan {
  readonly artifactIds: readonly string[];
  readonly payloadRefs: readonly string[];
  readonly removals: readonly ComputerFileRemoval[];
}

export interface DeletedFile {
  readonly artifactId: string | null;
  readonly name: string;
  readonly kind: ThreadArtifactKind;
  readonly sizeBytes: number;
}

export const NO_FILE_CHANGES: FileDeletionPlan = Object.freeze({
  artifactIds: [],
  payloadRefs: [],
  removals: [],
});

export function planFileDeletion(
  versions: readonly FileVersionEvidence[],
  attached: readonly AttachedFileEvidence[],
): {
  readonly plan: FileDeletionPlan;
  readonly files: readonly DeletedFile[];
  readonly uploadRefs: readonly string[];
} {
  const artifactIds: string[] = [];
  const removals: ComputerFileRemoval[] = [];
  const files: DeletedFile[] = [];
  const made = new Map<string, FileVersionEvidence[]>();
  for (const version of versions)
    if (version.uploadRef === null)
      made.set(version.path, [...(made.get(version.path) ?? []), version]);
  for (const group of made.values()) {
    const deleted = group.filter(({ inDeletedRound }) => inDeletedRound);
    const [first] = group;
    const newest = group.at(-1);
    if (first === undefined || newest === undefined || deleted.length === 0) continue;
    const stays = first.foundAlreadyThere || deleted.length < group.length;
    for (const version of deleted)
      if (!stays || !newest.live || version !== newest) artifactIds.push(version.artifactId);
    if (stays || !newest.live) continue;
    const { artifactId, path, kind, sha256, sizeBytes } = newest;
    removals.push({ path, sha256, sizeBytes });
    files.push({ artifactId, name: path, kind, sizeBytes });
  }
  const uploads = versions.filter(({ uploadRef }) => uploadRef !== null);
  const keptUploads = new Set(
    uploads.flatMap(({ inDeletedRound, uploadRef }) => (inDeletedRound ? [] : [uploadRef])),
  );
  const refs = new Map<string, string | null>();
  for (const upload of uploads) {
    if (!upload.inDeletedRound) continue;
    artifactIds.push(upload.artifactId);
    if (upload.uploadRef === null || keptUploads.has(upload.uploadRef)) continue;
    if (!refs.has(upload.uploadRef))
      files.push({
        artifactId: upload.artifactId,
        name: upload.path,
        kind: upload.kind,
        sizeBytes: upload.sizeBytes,
      });
    refs.set(upload.uploadRef, upload.copyRef);
  }
  for (const { name, uploadRef, copyRef, kind, sizeBytes } of attached) {
    if (keptUploads.has(uploadRef) || refs.has(uploadRef)) continue;
    refs.set(uploadRef, copyRef);
    files.push({ artifactId: null, name, kind, sizeBytes });
  }
  const payloadRefs = new Set<string>();
  for (const [uploadRef, copyRef] of refs) {
    payloadRefs.add(uploadRef);
    if (copyRef !== null) payloadRefs.add(copyRef);
  }
  return {
    plan: { artifactIds, payloadRefs: [...payloadRefs], removals },
    files,
    uploadRefs: [...refs.keys()],
  };
}
