export const allowedInternalDependencies: ReadonlyMap<string, ReadonlySet<string>>;
export const nodeImportAllowedPackages: ReadonlySet<string>;
export const piDependencyOwner: string;
export const egressProxyDependencyOwner: string;

export function packageSpecifier(specifier: string): string;
export function isExactExternalVersion(version: string): boolean;
export function installedDependency(
  name: string,
  version: string,
): { readonly name: string; readonly version: string };
export function isInternalDependencyAllowed(packageName: string, dependency: string): boolean;
export function isNodeImportAllowed(packageName: string): boolean;

export function isComputerImportAllowed(packageName: string, specifier: string): boolean;
export const retiredWebInterfacePackages: ReadonlySet<string>;
export function isRetiredWebInterfacePackage(dependency: string): boolean;
