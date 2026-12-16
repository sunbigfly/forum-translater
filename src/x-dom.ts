// X Web uses navigation stops for feed rows and plain articles for quotes.
export const X_POST = ':is(article[data-testid="tweet"],[data-navigation-stop] article)';
export const X_WEB_TEXT = '[data-navigation-stop] article div[lang][dir="auto"].whitespace-pre-wrap';
export const X_TEXT = `:is([data-testid="tweetText"],${X_WEB_TEXT})`;
const webColumn = 'main[class*="--x-main-column-width"]';
export const X_COLUMN = `:is([data-testid="primaryColumn"],${webColumn})`;
export const X_BACK = `[data-testid="app-bar-back"],${webColumn} button:is([aria-label="Back"],[aria-label="返回"]):not(article *)`;

export function postHref(article: Element): string {
  const timestamp = article.querySelector('time')?.closest('a');
  if (timestamp?.closest('article') === article) return timestamp.getAttribute('href') ?? '';
  // Prefer the header timestamp over links in the text, media and quoted posts.
  let fallback = '';
  for (const link of article.querySelectorAll('a[href*="/status/"]')) {
    if (link.closest('article') !== article || link.closest(`${X_TEXT},[data-ft-owned]`)) continue;
    const href = link.getAttribute('href') ?? '';
    if (!/^\/(?:\w+|i\/web)\/status\/\d+\/?(?:[?#].*)?$/.test(href)) continue;
    if (link.matches('[id$="-time"],[aria-current="page"]')) return href;
    fallback ||= href;
  }
  return fallback;
}
