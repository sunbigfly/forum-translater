import { X_COLUMN, X_POST, X_TEXT } from './x-dom';
function hasAdCard(article: Element): boolean {
  // X also lists a "-promoted" ID in aria-labelledby on organic posts.
  // Require an actual label owned by this post, not the reference alone.
  const own = (node: Element): boolean => node.closest('article') === article && !node.closest(`${X_TEXT},[data-ft-owned]`);
  for (const label of article.querySelectorAll('[id$="-promoted"]')) {
    if (own(label) && label.textContent?.trim()) return true;
  }
  if (article.querySelector('a[id$="-time"],a[aria-current="page"][href*="/status/"]')) return false;
  for (const card of article.querySelectorAll('[id$="-attachments"]')) {
    if (!own(card)) continue;
    for (const link of card.querySelectorAll<HTMLAnchorElement>('a[href*="twclid="]')) {
      if (own(link) && /^https?:$/.test(link.protocol) && new URL(link.href).searchParams.get('twclid')) return true;
    }
    for (const label of card.querySelectorAll('span,div,a')) {
      if (label.childElementCount) continue;
      if (/^(?:Ad from\s+[\w.-]+\.[a-z]{2,}|(?:来自|來自)\s*[\w.-]+\.[a-z]{2,}\s*的(?:廣告|广告))$/i.test(label.textContent?.trim() ?? '') && own(label)) return true;
    }
  }
  return false;
}
export function isXAd(article: Element): boolean {
  if (article.closest('[data-navigation-stop]') && !article.matches('[data-testid="tweet"]')) return hasAdCard(article);
  const candidates = article.querySelectorAll('[data-testid="promotedIndicator"],span');
  for (const marker of candidates) {
    const promoted = marker.matches('[data-testid="promotedIndicator"]');
    if (!promoted && !/^(广告|廣告|推广|推廣|Ad|Promoted|Sponsored)$/i.test(marker.textContent?.trim() ?? '')) continue;
    if (marker.closest('article') !== article || marker.closest(`${X_TEXT},[data-testid="User-Name"],[data-ft-owned],a,time`)) continue;
    if (promoted) return true;
    for (let header = marker.parentElement; header && header !== article; header = header.parentElement) {
      if (header.querySelector(X_TEXT)) break;
      if (header.querySelector('[data-testid="User-Name"]') && header.querySelector('[data-testid="caret"]')) return true;
    }
  }
  return false;
}

export class XAds {
  private hidden = new Set<HTMLElement>();
  reconcile(enabled: boolean): void {
    const next = new Set<HTMLElement>();
    if (enabled) for (const article of document.querySelectorAll<HTMLElement>(`${X_COLUMN} ${X_POST}`)) {
      if (article.parentElement?.closest('article') || !isXAd(article)) continue;
      const row = article.closest<HTMLElement>('[data-navigation-stop]');
      next.add(row && article.parentElement === row && row.querySelectorAll(':scope > article').length === 1
        ? row : article.closest<HTMLElement>('[data-testid="cellInnerDiv"]') ?? article);
    }
    for (const node of this.hidden) if (!next.has(node)) node.removeAttribute('data-ft-x-ad');
    for (const node of next) node.setAttribute('data-ft-x-ad', '');
    this.hidden = next;
  }
  destroy(): void { for (const node of this.hidden) node.removeAttribute('data-ft-x-ad'); this.hidden.clear(); }
}
