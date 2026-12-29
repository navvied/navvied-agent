import { WEB_ASSETS } from "./web-assets.ts";
import { keptPage, pageVersion, takeNewestPage, type Page, type PageChannel } from "./page-channel.ts";

export interface ServedPages { file(path: string): string | undefined; ready: Promise<void> }

export function servedPages(c: PageChannel, builtIn: Page = WEB_ASSETS): ServedPages {
  let page: Page = builtIn, before: Page = {};
  const use = (next: Page): void => { before = { ...before, ...page }; page = next; };
  const ready = (async (): Promise<void> => {
    const kept = await keptPage(c);
    if (kept) use(kept);
    const newest = await takeNewestPage(c, pageVersion(page));
    if (newest.page) use(newest.page);
  })();
  return { file: (path) => (Object.hasOwn(page, path) ? page[path] : Object.hasOwn(before, path) ? before[path] : undefined), ready };
}
