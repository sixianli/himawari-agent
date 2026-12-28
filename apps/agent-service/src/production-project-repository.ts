import type { ProjectLineRecord } from "@himawari-agent/application";
import {
  ANY_PUBLIC_SITE,
  PROJECT_PROGRAM,
  type UserComputers,
} from "@himawari-agent/runtime-sandbox/computers";
import { parsePatch } from "diff";
import { type FileDiffHunk, pairedHunks } from "./file-diff.js";
import { projectPiControl } from "./production-project-pi.js";
import { samePlace } from "./production-project-plan.js";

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

export interface ProjectChangedFile {
  readonly path: string;
  readonly previousPath: string | null;
  readonly kind: "lines" | "binary" | "too_large";
  readonly added: number;
  readonly removed: number;
  readonly hunks: readonly FileDiffHunk[];
}

export interface ProjectPlace {
  readonly kind: "directory" | "text" | "binary" | "too_large" | "missing";
  readonly sizeBytes: number;
  readonly text: string | null;
  readonly entries: readonly {
    readonly name: string;
    readonly directory: boolean;
    readonly sizeBytes: number;
  }[];
}

export interface ProjectConflictTold {
  readonly theirs: string;
  readonly ours: string;
  readonly together: string;
  readonly question: string;
  readonly choices: readonly string[];
}

type Line = Pick<ProjectLineRecord, "projectId" | "threadId">;

const CALL_MS = 60_000;
const OUTPUT_BYTES = 64 * 1024;
const FILES_SHOWN = 20;
const LISTING_BYTES = 1024 * 1024;
const PATCH_BYTES = 1024 * 1024;
const PATCH_FILE_BYTES = 128 * 1024;
const PATCH_CUT = "himawari-cut";
const FILE_BYTES = 512 * 1024;
const CONFLICT_FILE_BYTES = 16 * 1024;
const CONFLICT_WORDS = 1000;
const CONFLICT_CHOICES = 4;
const READING_BYTES = 4 * (LISTING_BYTES + PATCH_BYTES);
export const versionTag = (number: number) => `himawari-${number}`;

const COMMANDS = String.raw`
set -eu
command="$1"; shift
work="$HOME/work"
git_here() { git -c user.name=Himawari -c user.email=himawari@localhost "$@"; }
files() { git -C "$1" status --porcelain "$2" | head -n ${FILES_SHOWN}; }
part() { base64 -w 0; echo; }
tree_of() {
  if [ "$1" = empty ]; then git -C "$work" hash-object -t tree /dev/null; return; fi
  if [ "$1" = from ]; then git -C "$work" rev-parse --verify "$(git -C "$work" merge-base HEAD "refs/remotes/origin/$2")^{tree}"; return; fi
  if [ "$1" != now ]; then git -C "$work" rev-parse --verify "refs/tags/$1^{tree}"; return; fi
  scratch="$(mktemp -d)"
  cd "$work"
  cp "$(git rev-parse --git-path index)" "$scratch/index" 2>/dev/null || true
  GIT_INDEX_FILE="$scratch/index" git add --all
  GIT_INDEX_FILE="$scratch/index" git write-tree
  rm -rf "$scratch"
}
between() { git -C "$work" diff --no-color --no-ext-diff --no-textconv -M --submodule=short "$@"; }
case "$command" in
  changes)
    if ! git -C "$work" rev-parse --git-dir > /dev/null 2>&1; then exit 0; fi
    from="$(tree_of "$1" "$3")"; to="$(tree_of "$2")"
    between --numstat -z "$from" "$to" | head -c ${LISTING_BYTES} | part
    between --patch "$from" "$to" | LC_ALL=C awk '
      /^diff --git / { one = 0; cut = 0; print; next }
      cut { next }
      { one += length($0) + 1 }
      one > ${PATCH_FILE_BYTES} || all + length($0) + 1 > ${PATCH_BYTES} { cut = 1; print "${PATCH_CUT}"; next }
      { all += length($0) + 1; print }
    ' | part
    ;;
  read)
    if ! git -C "$work" rev-parse --git-dir > /dev/null 2>&1; then echo missing; exit 0; fi
    at="$(tree_of "$1")"
    if [ -n "$2" ]; then
      if ! at="$(git -C "$work" rev-parse -q --verify "$at:$2")"; then echo missing; exit 0; fi
    fi
    kind="$(git -C "$work" cat-file -t "$at" 2>/dev/null || echo missing)"
    echo "$kind"
    case "$kind" in
      tree) git -C "$work" ls-tree -z -l "$at" | head -c ${LISTING_BYTES} | part ;;
      blob)
        size="$(git -C "$work" cat-file -s "$at")"
        echo "$size"
        if [ "$size" -le ${FILE_BYTES} ]; then git -C "$work" cat-file blob "$at" | part; fi
        ;;
    esac
    ;;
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
    if [ -n "$3" ] && from="$(git -C "$work" merge-base "$2" "refs/remotes/origin/$3")"; then
      git -C "$work" tag -f "$1-from" "$from" > /dev/null
    fi
    ;;
  merged)
    git -C "$work" fetch -q --force origin "refs/tags/$1:refs/tags/$1"
    git -C "$work" tag -f "$1-from" "$1^1" > /dev/null
    ;;
  contracts)
    branch="$1"; shift
    git -C "$work" fetch -q origin "+refs/heads/$branch:refs/remotes/origin/$branch"
    base="$(git -C "$work" merge-base HEAD "refs/remotes/origin/$branch")"
    printf "touched "
    git -C "$work" --literal-pathspecs diff --name-only -z "$base" HEAD -- "$@" | part
    printf "renewed "
    git -C "$work" --literal-pathspecs diff --name-only -z "$base" "refs/remotes/origin/$branch" -- "$@" | part
    ;;
  main)
    git -C "$work" fetch -q origin "+refs/heads/$1:refs/remotes/origin/$1"
    git -C "$work" rev-parse "refs/remotes/origin/$1"
    ;;
  conflict)
    if [ -f "$HOME/.himawari/conflict.json" ]; then head -c ${CONFLICT_FILE_BYTES} "$HOME/.himawari/conflict.json"; fi
    ;;
  conflict-read)
    rm -f "$HOME/.himawari/conflict.json"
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

function conflictTold(text: string): ProjectConflictTold | undefined {
  let told: unknown;
  try {
    told = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (told === null || typeof told !== "object") return undefined;
  const { theirs, ours, together, question, choices } = told as Readonly<Record<string, unknown>>;
  const words = (value: unknown) =>
    typeof value === "string" ? value.trim().slice(0, CONFLICT_WORDS) : "";
  const read = {
    theirs: words(theirs),
    ours: words(ours),
    together: words(together),
    question: words(question),
    choices: Array.isArray(choices)
      ? choices.map(words).filter(Boolean).slice(0, CONFLICT_CHOICES)
      : [],
  };
  if (!read.theirs || !read.ours) return undefined;
  if (read.question) return read.choices.length > 1 ? { ...read, together: "" } : undefined;
  return read.together ? { ...read, choices: [] } : undefined;
}

const decoded = (part: string | undefined) => Buffer.from(part ?? "", "base64").toString("utf8");

function treeEntries(listing: string): ProjectPlace["entries"] {
  const entries = listing.split("\0").flatMap((entry) => {
    const [, type, size, name] = /^\d+ (\w+) \S+ +(\S+)\t(.+)$/su.exec(entry) ?? [];
    if (!name) return [];
    return [{ name, directory: type === "tree", sizeBytes: Number(size) || 0 }];
  });
  return entries.sort(
    (one, other) =>
      Number(other.directory) - Number(one.directory) || one.name.localeCompare(other.name),
  );
}

function changedFiles(listing: string, patch: string): readonly ProjectChangedFile[] {
  const sections: string[] = [];
  let header = "";
  for (const section of patch.split(/(?<=\n)(?=diff --git )/u)) {
    const first = section.slice(0, section.indexOf("\n"));
    if (first === header) sections[sections.length - 1] += section;
    else sections.push(section);
    header = first;
  }
  const fields = listing.split("\0");
  const files: ProjectChangedFile[] = [];
  while (fields.length > 1) {
    const [added, removed, name] = (fields.shift() as string).split("\t");
    const previousPath = name === "" ? (fields.shift() as string) : null;
    const path = name === "" ? (fields.shift() as string) : (name as string);
    const section = sections[files.length] ?? PATCH_CUT;
    const cut = section.split("\n").includes(PATCH_CUT);
    const hunks =
      added === "-" || cut
        ? []
        : parsePatch(section.replace(/(?<=^|\n)diff --git [^\n]*\n/gu, "")).flatMap(
            (file) => file.hunks,
          );
    files.push({
      path,
      previousPath,
      kind: added === "-" ? "binary" : cut ? "too_large" : "lines",
      added: Number(added) || 0,
      removed: Number(removed) || 0,
      hunks: pairedHunks(hunks).hunks,
    });
  }
  return files;
}

function changesFrom(from: number | null, to: number | null, main: string | undefined): string {
  if (main !== undefined) return to === null ? "from" : `${versionTag(to)}-from`;
  return from === null ? "empty" : versionTag(from);
}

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

  async tag(line: Line, number: number, commit: string, main?: string): Promise<void> {
    await this.#git(line, "tag", versionTag(number), commit, main ?? "");
  }

  async takeMerged(line: Line, number: number): Promise<void> {
    await this.#git(line, "merged", versionTag(number));
  }

  async contracts(
    line: Line,
    branch: string,
    paths: readonly string[],
  ): Promise<{ readonly touched: readonly string[]; readonly renewed: readonly string[] }> {
    const told = await this.#git(line, "contracts", branch, ...paths);
    const changed = (which: "touched" | "renewed") => {
      const listing = new RegExp(`^${which} (.*)$`, "mu").exec(told)?.[1] ?? "";
      const files = Buffer.from(listing, "base64").toString("utf8").split("\0").filter(Boolean);
      return paths.filter((path) => files.some((file) => samePlace(path, file) !== undefined));
    };
    return { touched: changed("touched"), renewed: changed("renewed") };
  }

  main(line: Line, branch: string): Promise<string> {
    return this.#git(line, "main", branch);
  }

  async conflict(line: Line): Promise<ProjectConflictTold | undefined> {
    return conflictTold(await this.#git(line, "conflict"));
  }

  async conflictRead(line: Line): Promise<void> {
    await this.#git(line, "conflict-read");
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

  async changes(
    line: Line,
    from: number | null,
    to: number | null,
    main?: string,
  ): Promise<readonly ProjectChangedFile[]> {
    const [listing, patch] = (
      await this.#git(
        line,
        "changes",
        changesFrom(from, to, main),
        to === null ? "now" : versionTag(to),
        main ?? "",
      )
    ).split("\n");
    return changedFiles(decoded(listing), decoded(patch));
  }

  async read(line: Line, version: number | null, path: string): Promise<ProjectPlace> {
    const [kind, ...rest] = (
      await this.#git(line, "read", version === null ? "now" : versionTag(version), path)
    ).split("\n");
    const nothing = { sizeBytes: 0, text: null, entries: [] };
    if (kind === "tree")
      return { ...nothing, kind: "directory", entries: treeEntries(decoded(rest[0])) };
    if (kind !== "blob") return { ...nothing, kind: "missing" };
    const sizeBytes = Number(rest[0]);
    if (sizeBytes > FILE_BYTES) return { ...nothing, kind: "too_large", sizeBytes };
    const text = decoded(rest[1]);
    return text.includes("\0")
      ? { ...nothing, kind: "binary", sizeBytes }
      : { ...nothing, kind: "text", sizeBytes, text };
  }

  async program(line: Line): Promise<string | null> {
    const found = JSON.parse(
      await this.#run(line, [
        "bash",
        "-c",
        `exec ${PROJECT_PROGRAM} look "$HOME/work"`,
        "himawari-project",
      ]),
    ) as { readonly programs?: readonly { readonly name: string }[] };
    return found.programs?.[0]?.name ?? null;
  }

  async keep(line: Line): Promise<void> {
    await this.#options.computers.keepProjectLine?.({
      ownerId: this.#options.ownerId,
      project: line.projectId,
      line: line.threadId,
    });
  }

  #git(line: Line, command: string, ...args: string[]): Promise<string> {
    return this.#run(
      line,
      ["bash", "-c", COMMANDS, "himawari-project", command, ...args],
      command === "changes" || command === "read" ? READING_BYTES : OUTPUT_BYTES,
    );
  }

  async #run(line: Line, argv: readonly string[], maxOutputBytes = OUTPUT_BYTES): Promise<string> {
    const { computers, ownerId, now } = this.#options;
    const result = await computers.exec({
      ownerId,
      project: { project: line.projectId, line: line.threadId },
      argv,
      allowedDomains: [ANY_PUBLIC_SITE],
      deadlineAt: new Date(Date.parse(now()) + CALL_MS).toISOString(),
      maxOutputBytes,
    });
    if (result.exitCode !== 0)
      throw new Error(
        `PROJECT_REPOSITORY_FAILED:${new TextDecoder().decode(result.stderr).slice(-400)}`,
      );
    return new TextDecoder().decode(result.stdout).trim();
  }
}
