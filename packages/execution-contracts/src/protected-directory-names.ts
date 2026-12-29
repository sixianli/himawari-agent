export const REJECTED_PATH_COMPONENT_PREFIX = ".himawari-";

export function isRejectedPathComponent(name: string): boolean {
  return name === ".git" || name === ".env" || name.startsWith(REJECTED_PATH_COMPONENT_PREFIX);
}

export function firstRejectedPathComponent(components: readonly string[]): string | undefined {
  return components.find((name) => isRejectedPathComponent(name));
}
