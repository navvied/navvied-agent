const HASHED_SCRIPT = /^\/[\w-]+-[a-z0-9]{8}\.js$/;

export const ASSET_IMMUTABLE = "public, max-age=31536000, immutable";
export const ASSET_REVALIDATE = "no-cache";

export const assetCaching = (path: string): string => (HASHED_SCRIPT.test(path) ? ASSET_IMMUTABLE : ASSET_REVALIDATE);
