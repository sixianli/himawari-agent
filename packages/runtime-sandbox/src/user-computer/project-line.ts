import { createHash } from "node:crypto";

export interface ProjectLine {
  readonly ownerId: string;
  readonly project: string;
  readonly line: string;
}

export const PROJECT_RELAY_HOST = "relay.himawari.internal";
export const PROJECT_LINE_HEADER = "x-himawari-project-line";

const LONGEST_NAME = 200;

function name(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= LONGEST_NAME &&
    !value.includes("\0")
  );
}

export function isProjectLine(value: unknown): value is ProjectLine {
  if (!value || typeof value !== "object") return false;
  const line = value as Partial<ProjectLine>;
  return name(line.ownerId) && name(line.project) && name(line.line);
}

export function encodeProjectLine(line: ProjectLine): string {
  return Buffer.from(
    JSON.stringify({ ownerId: line.ownerId, project: line.project, line: line.line }),
  ).toString("base64url");
}

export function decodeProjectLine(header: string | readonly string[] | undefined) {
  if (typeof header !== "string") return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
    return isProjectLine(value) ? value : null;
  } catch {
    return null;
  }
}

const digest = (value: string) =>
  createHash("sha256").update(`himawari-project:${value}`).digest("hex").slice(0, 16);

export function projectKey(ownerKey: string, project: string): string {
  return `${ownerKey}-project-${digest(project)}`;
}

export function projectLineKey(ownerKey: string, project: string, line: string): string {
  return `${projectKey(ownerKey, project)}-${digest(line)}`;
}
