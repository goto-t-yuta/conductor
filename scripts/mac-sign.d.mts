export const DEFAULT_CONDUCTOR_BUNDLE_ID: "com.conductor.app";
export const DEFAULT_CONDUCTOR_CERT_NAME: "Conductor Local Signing";
export const KNOWN_LOCAL_CERT_NAMES: readonly string[];

export interface ParsedSecurityIdentity {
  hash: string;
  name: string;
  trusted: boolean;
  statusNote: string | null;
}

export interface SelectSigningIdentityOptions {
  requestedName?: string;
  defaultCertName?: string;
  isIsolatedKeychain?: boolean;
}

export interface LocalP12Config {
  p12Path: string;
  password: string;
}

export interface InspectedAppSignature {
  identifier: string | null;
  signatureType: string | null;
  authorities: string[];
  infoPlistBound: boolean;
  isAdhoc: boolean;
  designatedRequirement: string | null;
  usesCdHashRequirement: boolean;
  rawDisplayVerbose: string;
  rawRequirements: string;
}

export interface MacSignFileOptions {
  entitlements?: string | string[];
  hardenedRuntime?: boolean;
  timestamp?: string;
  requirements?: string;
  signatureFlags?: string | string[];
  additionalArguments?: string[];
}

export interface MacSignHookOptions {
  app: string;
  platform?: string;
  type?: string;
  version?: string;
  identity?: string;
  identityValidation?: boolean;
  keychain?: string;
  binaries?: string[];
  strictVerify?: boolean | string;
  preAutoEntitlements?: boolean;
  provisioningProfile?: string;
  ignore?: unknown;
  optionsForFile?: (filePath: string) => MacSignFileOptions;
}

export interface MacSignPackagerContext {
  appInfo?: {
    id?: string;
  };
}

export function parseSecurityIdentities(rawOutput: string): ParsedSecurityIdentity[];
export function selectSigningIdentity(
  identities: ParsedSecurityIdentity[],
  options?: SelectSigningIdentityOptions,
): ParsedSecurityIdentity | null;
export function resolveLocalP12Config(
  env?: NodeJS.ProcessEnv,
  homeDir?: string,
): LocalP12Config | null;
export function inspectAppSignature(appPath: string): Promise<InspectedAppSignature>;
export function sign(
  opts: MacSignHookOptions,
  packager?: MacSignPackagerContext,
): Promise<InspectedAppSignature>;
export default sign;
