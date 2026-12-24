// A page's text links to neighbouring areas (/<location page>/<area>). When
// one of them is a draft or deleted, its link would open a 404, so it is shown
// as plain text until that area is published again.
export function unlinkMissingAreas(html: string, parentSlug: string, publishedSlugs: Iterable<string>) {
  const published = new Set(publishedSlugs);
  const prefix = `/${parentSlug}/`;
  return html.replace(/<a\b[^>]*\bhref="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (link: string, href: string, text: string) => {
    const path = href.replace(/^https?:\/\/(?:www\.)?citycalls\.in(?=\/)/i, '').split(/[?#]/)[0].replace(/\/+$/, '').toLowerCase();
    return path.startsWith(prefix) && !published.has(path.slice(prefix.length)) ? text : link;
  });
}
