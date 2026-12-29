import { signTranscript, transcriptSignedBy, type Identity } from "./device-key.ts";

export const PAGE_CHANNEL_LABEL = "navvied page channel v1";
export const PAGE_CHANNEL_FILE = "channel.json";
const SHA256_HEX = /^[0-9a-f]{64}$/;
const ENGINE_VERSION = /^\d+(?:\.\d+){2,3}$/;

export interface PageManifest { bundle: string; needs: string; sig: string }

export const isPageManifest = (v: unknown): v is PageManifest => {
  const m = v as Partial<PageManifest> | null;
  return typeof m === "object" && m !== null && typeof m.bundle === "string" && SHA256_HEX.test(m.bundle) && typeof m.needs === "string" && ENGINE_VERSION.test(m.needs) && typeof m.sig === "string" && m.sig.length > 0;
};

export const isPageFiles = (v: unknown): v is Record<string, string> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && typeof (v as Record<string, unknown>)["/index.html"] === "string" && Object.entries(v).every(([path, text]) => path.startsWith("/") && typeof text === "string");

export const pageBundleName = (bundle: string): string => `${bundle}.json`;

export const signPage = async (identity: Identity, bundle: string, needs: string): Promise<PageManifest> => ({ bundle, needs, sig: await signTranscript(identity, PAGE_CHANNEL_LABEL, bundle, needs) });

export const pageSigned = (publicKey: string, m: PageManifest): Promise<boolean> => transcriptSignedBy(publicKey, m.sig, PAGE_CHANNEL_LABEL, m.bundle, m.needs);
