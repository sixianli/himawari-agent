import { HOST_FILE_ERROR_CODES, type HostDirectoryGrant } from "../ports/index.js";
import { normalizeRelativePath } from "./file-operation-service.js";

export function resolveHostFileReadPath(grant: HostDirectoryGrant, requestedPath: string): string {
  const root = grant.displayPath.replace(/\/+$/, "") || "/";
  if (
    !grant.displayPath.startsWith("/") ||
    !requestedPath ||
    requestedPath.includes("\\") ||
    Array.from(requestedPath).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) ||
    requestedPath.startsWith("~") ||
    requestedPath.startsWith("@")
  ) {
    throw new Error(HOST_FILE_ERROR_CODES.PATH_UNSAFE);
  }
  const prefix = root === "/" ? "/" : `${root}/`;
  if (requestedPath.startsWith("/") && !requestedPath.startsWith(prefix)) {
    throw new Error(HOST_FILE_ERROR_CODES.PATH_ESCAPE_BLOCKED);
  }
  let relativePath: string;
  try {
    relativePath = normalizeRelativePath(
      requestedPath.startsWith("/") ? requestedPath.slice(prefix.length) : requestedPath,
    );
  } catch {
    throw new Error(HOST_FILE_ERROR_CODES.PATH_UNSAFE);
  }
  return relativePath;
}
