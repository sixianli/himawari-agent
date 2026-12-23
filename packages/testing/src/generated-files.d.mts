export const generatedFilesVariable: string;

export function settleGenerated(
  files: Iterable<readonly [file: string, content: string | null]>,
  options?: {
    readonly write?: boolean;
    readonly mode?: string;
    readonly root?: string;
    readonly say?: (line: string) => void;
  },
): string[];
