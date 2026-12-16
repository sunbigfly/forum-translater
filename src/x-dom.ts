// X Web uses navigation stops for feed rows and plain articles for quotes.
export const X_POST = ':is(article[data-testid="tweet"],[data-navigation-stop] article)';
// X can leave lang only on Show more. The preview has a post text ID,
// while the expanded body and detail view can omit both ID and language.
export const X_WEB_TEXT = '[data-navigation-stop] article div[dir="auto"].whitespace-pre-wrap:is([lang],.letterforms-chirp.text-body,.letterforms-chirp.text-lead,:has(> span[id$="-text"]))';
export const X_TEXT = `:is([data-testid="tweetText"],${X_WEB_TEXT})`;
export const X_WEB_COLUMN = 'main[class*="--x-main-column-width"]';
export const X_COLUMN = `:is([data-testid="primaryColumn"],${X_WEB_COLUMN})`;
const webBack = 'button:is([aria-label="Back"],[aria-label="返回"]):not(article *)';
export const X_BACK = `[data-testid="app-bar-back"],${X_WEB_COLUMN} ${webBack}`;
export const X_COLUMN_BACK = `[data-testid="app-bar-back"],${webBack}`;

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
