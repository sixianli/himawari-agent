import type { ProjectLineRecord } from "@himawari-agent/application";
import { ANY_PUBLIC_SITE, type UserComputers } from "@himawari-agent/runtime-sandbox/computers";
import { projectPiControl } from "./production-project-pi.js";

export interface ProjectRepositoryOptions {
  readonly ownerId: string;
  readonly computers: UserComputers & {
    keepProjectLine?(line: {
      readonly ownerId: string;
      readonly project: string;
      readonly line: string;
    }): Promise<{ readonly kept: boolean }>;
  };
  readonly now: () => string;
}

export type ProjectWorkState =
  | { readonly kind: "no_commits" }
  | { readonly kind: "uncommitted"; readonly files: string }
  | { readonly kind: "committed"; readonly commit: string };

type Line = Pick<ProjectLineRecord, "projectId" | "threadId">;

const CALL_MS = 60_000;
const OUTPUT_BYTES = 64 * 1024;
const FILES_SHOWN = 20;
export const versionTag = (number: number) => `himawari-${number}`;

const COMMANDS = String.raw`
set -eu
command="$1"; shift
work="$HOME/work"
git_here() { git -c user.name=Himawari -c user.email=himawari@localhost "$@"; }
files() { git -C "$1" status --porcelain "$2" | head -n ${FILES_SHOWN}; }
case "$command" in
  state)
    if ! commit="$(git -C "$work" rev-parse -q --verify HEAD 2>/dev/null)"; then echo no_commits; exit 0; fi
    changed="$(files "$work" --untracked-files=normal)"
    if [ -n "$changed" ]; then printf 'uncommitted\n%s' "$changed"; else printf 'committed\n%s' "$commit"; fi
    ;;
  checked)
    copy="$HOME/check/$1"
    if [ "$(git -C "$copy" rev-parse HEAD 2>/dev/null)" != "$2" ]; then echo 'HEAD'; exit 0; fi
    files "$copy" --untracked-files=no
    ;;
  tag)
    git -C "$work" tag -f "$1" "$2" > /dev/null
    ;;
  back)
    cd "$work"
    git read-tree -u --reset "$1"
    git_here commit -q --allow-empty --no-verify -m "$2"
    git rev-parse HEAD
    ;;
  clear)
    rm -rf "$HOME/.himawari/$1" "$HOME/check/$1"
    ;;
esac
`;

export class ProjectRepository {
  readonly #options: ProjectRepositoryOptions;

  constructor(options: ProjectRepositoryOptions) {
    this.#options = options;
  }

  async state(line: Line): Promise<ProjectWorkState> {
    const [kind, ...rest] = (await this.#git(line, "state")).split("\n");
    if (kind === "no_commits") return { kind };
    if (kind === "uncommitted") return { kind, files: rest.join("\n") };
    if (kind === "committed" && rest[0]) return { kind, commit: rest[0] };
    throw new Error("PROJECT_REPOSITORY_UNREADABLE");
  }

  changedByCheck(line: Line, place: string, commit: string): Promise<string> {
    return this.#git(line, "checked", place, commit);
  }

  async tag(line: Line, number: number, commit: string): Promise<void> {
    await this.#git(line, "tag", versionTag(number), commit);
  }

  back(line: Line, number: number, message: string): Promise<string> {
    return this.#git(line, "back", versionTag(number), message);
  }

  async quiet(line: Line): Promise<void> {
    await this.#run(line, projectPiControl("work", ["kill"]));
  }

  async clearCheck(line: Line, place: string): Promise<void> {
    await this.#run(line, projectPiControl(place, ["kill"]));
    await this.#git(line, "clear", place);
  }

  async keep(line: Line): Promise<void> {
    await this.#options.computers.keepProjectLine?.({
      ownerId: this.#options.ownerId,
      project: line.projectId,
      line: line.threadId,
    });
  }

  #git(line: Line, command: string, ...args: string[]): Promise<string> {
    return this.#run(line, ["bash", "-c", COMMANDS, "himawari-project", command, ...args]);
  }

  async #run(line: Line, argv: readonly string[]): Promise<string> {
    const { computers, ownerId, now } = this.#options;
    const result = await computers.exec({
      ownerId,
      project: { project: line.projectId, line: line.threadId },
      argv,
      allowedDomains: [ANY_PUBLIC_SITE],
      deadlineAt: new Date(Date.parse(now()) + CALL_MS).toISOString(),
      maxOutputBytes: OUTPUT_BYTES,
    });
    if (result.exitCode !== 0)
      throw new Error(
        `PROJECT_REPOSITORY_FAILED:${new TextDecoder().decode(result.stderr).slice(-400)}`,
      );
    return new TextDecoder().decode(result.stdout).trim();
  }
}
