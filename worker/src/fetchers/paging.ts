/**
 * Build the list of paged URLs for the Eightfold pcsx search API.
 * The API paginates with `$skip` (sent as `%24skip`); a captured XHR may also
 * use `start`. Whatever offset params the base URL carries are rewritten for
 * each page, and `$top` is set consistently to `pageSize`. Pure, so the list
 * can be computed outside page.evaluate and passed in.
 */
export function buildPagedUrls(baseUrl: string, pageSize = 100, maxPages = 12): string[] {
  const urls: string[] = [];
  for (let i = 0; i < maxPages; i++) {
    const u = new URL(baseUrl);
    const offset = String(i * pageSize);
    // URLSearchParams decodes %24 to "$", so "$skip" covers both spellings.
    u.searchParams.delete("$skip");
    u.searchParams.delete("$top");
    if (u.searchParams.has("start")) u.searchParams.set("start", offset);
    u.searchParams.set("$top", String(pageSize));
    u.searchParams.set("$skip", offset);
    urls.push(u.toString());
  }
  return urls;
}
