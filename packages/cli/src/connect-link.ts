export const connectLink = (site: string, address: string, token: string): string => `${site.replace(/\/+$/, "")}/#connect=${encodeURIComponent(address)}&key=${token}`;
