export interface WalkAnswer {
  readonly exitCode?: number | null;
  readonly said?: string;
}

export function walkProjectMerge(options: {
  readonly app: unknown;
  readonly ProjectGithub: unknown;
  readonly ProjectMerging: unknown;
  readonly lineBranchPrefix: (threadId: string) => string;
  readonly repository: string;
  readonly defaultBranch: string;
  readonly publicOrigin: string;
  readonly verdict: (name: string, pass: boolean, answer?: WalkAnswer) => void;
  readonly readFailedLog: (run: string) => Promise<WalkAnswer>;
  readonly checksWithinMs?: number;
  readonly lookEveryMs?: number;
}): Promise<void>;
