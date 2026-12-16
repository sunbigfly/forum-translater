import { X_COLUMN, X_POST, X_TEXT } from './x-dom';
import { isOwnedMutation } from './dom-mutations';
const adLabel = /^(广告|廣告|推广|推廣|Ad|Promoted|Sponsored)$/i;
const headerActions = '.x-middot-group ~ div';
function hasAdCard(article: Element): boolean {
  // X also lists a "-promoted" ID in aria-labelledby on organic posts.
  // Require an actual label owned by this post, not the reference alone.
  const own = (node: Element): boolean => node.closest('article') === article && !node.closest(`${X_TEXT},[data-ft-owned]`);
  for (const label of article.querySelectorAll('[id$="-promoted"]')) {
    if (own(label) && label.textContent?.trim()) return true;
  }
  // The ad link next to the post menu may arrive before its promoted ID.
  // Only inspect the action side of the header, never the author or body.
  for (const actions of article.querySelectorAll(headerActions)) {
    if (!own(actions) || !actions.querySelector('button[aria-haspopup="menu"]')) continue;
    for (const label of actions.querySelectorAll('a,span,div')) {
      if (!label.closest('button') && adLabel.test(label.textContent?.trim() ?? '') && own(label)) return true;
    }
  }
  for (const time of article.querySelectorAll('a[id$="-time"],a[aria-current="page"][href*="/status/"]')) {
    if (own(time)) return false;
  }
  // Some carousel links sit outside the attachments wrapper. Require a
  // real tracking parameter on the card itself, outside quoted posts and text.
  for (const link of article.querySelectorAll<HTMLAnchorElement>('a[href*="twclid="]')) {
    if (!own(link) || !link.closest('[id$="-attachments"],[class~="group/slides"],.snap-center')) continue;
    if (/^https?:$/.test(link.protocol) && new URL(link.href).searchParams.get('twclid')) return true;
  }
  for (const card of article.querySelectorAll('[id$="-attachments"]')) {
    if (!own(card)) continue;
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
    if (!promoted && !adLabel.test(marker.textContent?.trim() ?? '')) continue;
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
  // Classify only the affected rows before paint, even during momentum scrolling.
  update(records: MutationRecord[]): void {
    const roots = new Set<Element>();
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (!target?.isConnected || record.attributeName === 'src' || record.attributeName === 'aria-label' || isOwnedMutation(record)) continue;
      if (record.attributeName === 'data-ft-x-ad' && target.hasAttribute('data-ft-x-ad')) continue;
      if (record.type === 'characterData' && !target.closest(`[id$="-promoted"],[id$="-attachments"],[data-testid="tweet"],${headerActions}`)) continue;
      const row = target.closest('[data-navigation-stop],[data-testid="cellInnerDiv"]') ?? target.closest('[data-ft-x-ad]');
      if (row) roots.add(row);
      else if (record.type === 'attributes') roots.add(target.closest('article') ?? target);
      else {
        const article = target.closest('article');
        if (article) roots.add(article);
        else for (const node of record.addedNodes) if (node instanceof Element && node.isConnected) roots.add(node);
      }
    }
    if (!roots.size && !this.hidden.size) return;
    const articles = new Set<HTMLElement>();
    for (const root of roots) {
      if (root instanceof HTMLElement && root.matches('article')) articles.add(root);
      for (const article of root.querySelectorAll<HTMLElement>('article')) articles.add(article);
    }
    this.apply(articles, roots);
  }
  reconcile(enabled: boolean): void {
    if (!enabled) { this.destroy(); return; }
    this.apply(document.querySelectorAll<HTMLElement>(`${X_COLUMN} ${X_POST}`));
  }
  private apply(articles: Iterable<HTMLElement>, roots?: Set<Element>): void {
    const next = new Set<HTMLElement>();
    for (const article of articles) {
      if (roots && (!article.matches(X_POST) || !article.closest(X_COLUMN))) continue;
      if (article.parentElement?.closest('article') || !isXAd(article)) continue;
      const row = article.closest<HTMLElement>('[data-navigation-stop]');
      next.add(row && article.parentElement === row && row.querySelectorAll(':scope > article').length === 1
        ? row : article.closest<HTMLElement>('[data-testid="cellInnerDiv"]') ?? article);
    }
    const changed = roots && [...roots];
    for (const node of this.hidden) {
      if (next.has(node) || (changed && node.isConnected && !changed.some(root => root.contains(node)))) continue;
      node.removeAttribute('data-ft-x-ad');
      this.hidden.delete(node);
    }
    for (const node of next) {
      node.toggleAttribute('data-ft-x-ad', true);
      this.hidden.add(node);
    }
  }
  destroy(): void { for (const node of this.hidden) node.removeAttribute('data-ft-x-ad'); this.hidden.clear(); }
}
