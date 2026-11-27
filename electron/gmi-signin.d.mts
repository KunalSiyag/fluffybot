export const GMI_API_BASE: string;
export const GMI_DEPLOYMENT: string;
export const GMI_KEY_PATTERN: RegExp;

export interface GmiSignInDeps {
  apiBase?: string;
  deployment?: string;
  fetcher?: typeof fetch;
  timeoutMs?: number;
}

export function discoverFluffyBotEndpoint(key: string, deps?: GmiSignInDeps): Promise<string>;
export function gmiPairingLink(key: string, deps?: GmiSignInDeps): Promise<string>;
