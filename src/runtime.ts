import { X_POST, X_WEB_COLUMN } from './x-dom';
import { redditContext } from './reddit-context';
import { mountVocabulary } from './vocabulary-ui';
import { xParagraphs } from './x-paragraphs';
import { nativeMoreButton, XLongPosts, X_NATIVE_MORE } from './x-long-posts';
import { activeXPostColumn, isXPostBackground, isXPostBackgroundRoute, isXPostPath } from './x-post-modal';
import { FeedDeduplicator } from './feed-deduplicator';
import { TabTitle } from './tab-title';
import { contentIdentity, discover, isReadable, OWNED, sourceSnapshot } from './reddit';
import { OriginalVisibility } from './original-visibility';
import { isXSite, loadTranslationOnly, type Kind, type Settings, type TranslationTheme } from './settings';
import { TranslationService } from './translation/service';
import { applyTranslationVisualState, renderTranslationText, showTranslationResult, TranslationSectionsRenderer, translationBlockNeedsTranslation, translationLoadingPlaceholder, translationSectionPlans, translationTextPlan } from './translation/translation-text';
import { TRANSLATION_PROMPT_VERSION } from './translation/translation-prompt';
import { isOwnedMutation } from './dom-mutations';
interface Entry {
  element: HTMLElement; kind: Kind; box: HTMLDivElement | null; controller: AbortController | null;
  near: boolean; visible: boolean; interactive?: boolean; state: 'idle' | 'loading' | 'done' | 'error';
  signature: string; sourceSignature: string | null; identity: string; owner: string; completed: Map<number, string>; inlineBoxes: HTMLDivElement[]; originals: OriginalVisibility; learning: ReturnType<typeof mountVocabulary> | null;
  route: string; restoreView?: (element: HTMLElement) => boolean;
}
function viewIsMounted(entry: Entry): boolean {
  return entry.element.isConnected && !!entry.box?.isConnected && entry.inlineBoxes.every(box => box.isConnected);
}
function placeBox(element: HTMLElement, box: HTMLElement): void {
  const link = element.closest('a');
  const anchor = link ?? element;
  const slot = anchor.getAttribute('slot');
  if (slot === null) box.removeAttribute('slot'); else box.setAttribute('slot', slot);
  // Keep translations outside clickable title links.
  if (!link && element.matches('li,td,th')) element.append(box); else anchor.after(box);
}
function placeInlineBox(element: HTMLElement, box: HTMLElement, placement: { anchor: HTMLElement | undefined; range: Range | undefined }): void {
  if (placement.range) {
    const insertion = placement.range.cloneRange(); insertion.collapse(false);
    // Exit terminal inline ancestors so translations never become link labels.
    for (;;) {
      const node = insertion.startContainer;
      const end = node instanceof Text ? node.length : node.childNodes.length;
      if (node === element || insertion.startOffset !== end || !element.contains(node)) break;
      insertion.setStartAfter(node); insertion.collapse(true);
    }
    insertion.insertNode(box);
  } else if (placement.anchor?.matches('li,td,th')) placement.anchor.append(box); else placement.anchor?.after(box);
}
function learningAnchor(element: HTMLElement, box: HTMLElement): HTMLElement {
  return element.closest('[data-ft-long-post]')?.querySelector<HTMLElement>(':scope > [data-ft-owned="long-post-toggle"]') ?? box;
}
function matchTextStyle(target: HTMLElement, source: Element): void {
  const style = getComputedStyle(source);
  for (const property of ['font-size', 'font-family', 'font-weight', 'font-style', 'line-height', 'letter-spacing']) {
    const value = style.getPropertyValue(property);
    if (value) target.style.setProperty(property, value);
  }
}
function prefetchRange(settings: Pick<Settings, 'before' | 'after'>): { before: number; after: number } {
  const configured = settings.before + settings.after;
  const limit = Math.floor(innerHeight * 3);
  if (configured <= limit) return { before: settings.before, after: settings.after };
  const scale = limit / configured;
  return { before: Math.floor(settings.before * scale), after: Math.floor(settings.after * scale) };
}
export class RedditRuntime {
  private entries = new Map<HTMLElement, Entry>();
  private longPosts = new XLongPosts(remainder => this.onLongPostExpanded(remainder));
  private detached = new Map<Entry, number>();
  private completedParagraphs = new Map<string, string>();
  private nearObserver: IntersectionObserver;
  private nearRange: ReturnType<typeof prefetchRange>;
  private visibleObserver: IntersectionObserver;
  private mutations: MutationObserver;
  private roots = new Set<ParentNode>();
  private pendingStarts = new Map<Entry, boolean>();
  private reconcileTimer: ReturnType<typeof setTimeout> | undefined;
  private startTimer: ReturnType<typeof setTimeout> | undefined;
  private viewportOrder = new Map<string, number>();
  private sequence = 0;
  private viewportScrollY = window.scrollY;
  private scrollingUp = false;
  private destroyed = false;
  private nativeExpansions = new Map<HTMLElement, number>();
  private nativePreviewNodes = new WeakSet<Node>();
  private protectPreview(source: HTMLElement, more: HTMLElement | null): boolean {
    // X may reuse the wrapper but replace the preview text on expansion.
    // Only protect text that X can still update in place.
    const walker = document.createTreeWalker(source, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim() || node.parentElement?.closest(`button,${OWNED}`)) continue;
      if (more) this.nativePreviewNodes.add(node);
      return this.nativePreviewNodes.has(node);
    }
    return !!more;
  }
  private nativeExpansionQueued = false;
  private route = location.href;
  private observedXRoute = this.route;
  private postBackgroundRoutes: string[] = [];
  private returningFromPost = false;
  private cachedPostRoute: string | undefined;
  private translationOnly: boolean;
  private tabTitle = new TabTitle();
  private feed = new FeedDeduplicator();
  setTranslationTheme(theme: TranslationTheme): void {
    this.settings.translationTheme = theme;
    for (const entry of this.entries.values()) for (const box of [entry.box, ...entry.inlineBoxes]) if (box) box.dataset.translationTheme = theme;
  }
  constructor(readonly settings: Settings, readonly service: TranslationService) {
    this.translationOnly = settings.translationOnly;
    this.nearRange = prefetchRange(settings);
    this.nearObserver = this.observeNear();
    this.visibleObserver = new IntersectionObserver(changes => {
      for (const change of changes) {
        const entry = this.entries.get(change.target as HTMLElement);
        if (!entry || isXPostBackground(entry.element)) continue;
        entry.visible = change.isIntersecting;
        if (entry.visible) { this.service.promote(entry.owner, 'visible'); this.start(entry); }
        else if (!entry.interactive) {
          this.service.deprioritize(entry.owner);
          this.cancelDistantPrefetch(entry);
        }
      }
      this.updateForeground();
    });
    this.mutations = new MutationObserver(records => this.onMutations(records));
    this.mutations.observe(document.body, { childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['hidden', 'collapsed', 'aria-hidden', 'aria-expanded', 'open', 'class', 'style', 'slot', 'id', 'thingid', 'post-id', 'lang', 'data-testid'] });
    document.addEventListener('visibilitychange', this.onVisibility);
    document.addEventListener('click', this.onCommentExpansion, true);
    document.addEventListener('toggle', this.onCommentExpansion, true);
    window.addEventListener('popstate', this.onRoute);
    window.addEventListener('resize', this.onResize);
    this.roots.add(document); this.reconcile();
  }
  private observeNear(): IntersectionObserver {
    const { before, after } = this.nearRange;
    const observer = new IntersectionObserver(changes => {
      if (observer !== this.nearObserver) return;
      for (const change of changes) {
        const entry = this.entries.get(change.target as HTMLElement);
        if (!entry || isXPostBackground(entry.element)) continue;
        entry.near = change.isIntersecting;
        if (entry.near) this.start(entry);
        else this.cancelDistantPrefetch(entry);
      }
      if (this.settings.provider === 'ai') this.updateForeground();
    }, { rootMargin: `${before}px 0px ${after}px 0px` });
    return observer;
  }
  private cancelDistantPrefetch(entry: Entry): void {
    if (this.settings.provider === 'ai' && !entry.near && !entry.visible && !entry.interactive && entry.state === 'loading') this.cancel(entry);
  }
  private onResize = (): void => {
    const next = prefetchRange(this.settings);
    const changed = next.before !== this.nearRange.before || next.after !== this.nearRange.after;
    if (changed) {
      this.nearObserver.disconnect();
      this.nearRange = next;
      this.nearObserver = this.observeNear();
    }
    for (const entry of this.entries.values()) {
      if (changed) this.nearObserver.observe(entry.element);
      if ((!entry.near && !entry.visible) || isXPostBackground(entry.element)) continue;
      const rect = entry.element.getBoundingClientRect();
      if (rect.bottom <= -next.before || rect.top >= innerHeight + next.after) {
        entry.visible = false;
        entry.near = false;
        this.cancelDistantPrefetch(entry);
      }
    }
    this.updateForeground();
  };
  private onMutations(records: MutationRecord[]): void {
    this.trackPostNavigation();
    let relevant = location.href !== this.route;
    let expanded = false;
    for (const record of records) {
      const target = record.target instanceof Element ? record.target : record.target.parentElement;
      if (!target || isOwnedMutation(record)) continue;
      for (const [article, expires] of this.nativeExpansions) {
        if (expires < Date.now() || !article.isConnected) this.nativeExpansions.delete(article);
        else if (article.contains(target)) expanded = true;
      }
      if (record.type === 'childList') {
        for (const node of record.addedNodes) if (node instanceof Element && !node.matches(OWNED)) this.roots.add(node);
      }
      relevant = true;
      let owner: Entry | undefined;
      for (let node: Element | null = target; node && !owner; node = node.parentElement) {
        if (node instanceof HTMLElement) owner = this.entries.get(node);
      }
      if (owner) {
        if (record.type !== 'attributes' || !['class', 'style', 'collapsed', 'open', 'aria-expanded'].includes(record.attributeName ?? '')) owner.sourceSignature = null;
        this.roots.add(owner.element);
      } else if (record.type !== 'childList') this.roots.add(target);
    }
    if (relevant && (this.returningFromPost || this.cachedPostRoute !== location.href && this.activePostIdentity())) {
      queueMicrotask(() => this.showPostCacheBeforePaint());
    }
    if (expanded && !this.nativeExpansionQueued) {
      this.nativeExpansionQueued = true;
      queueMicrotask(() => {
        this.nativeExpansionQueued = false;
        if (this.destroyed) return;
        for (const [article, expires] of this.nativeExpansions) if (expires >= Date.now() && article.isConnected) this.prioritizeExpanded(article);
      });
    } else if (relevant) this.schedule();
  }
  private sourceMatches(entry: Entry): boolean {
    // Catch host mutations even if a promise resolves before the observer callback.
    const pending = this.mutations.takeRecords();
    if (pending.length) this.onMutations(pending);
    entry.sourceSignature ??= sourceSnapshot(entry.element).innerHTML;
    return entry.sourceSignature === entry.signature;
  }
  private onCommentExpansion = (event: Event): void => {
    // Reddit's expansion controls can live in shadow DOM; use the composed path.
    for (const node of event.composedPath()) {
      if (!(node instanceof Element)) continue;
      if (node.closest(OWNED)) return;
      const owner = node.closest(`${X_POST},shreddit-comment,.thing.comment,[data-testid="comment"],details`);
      if (!owner) continue;
      if (event.type === 'click' && owner instanceof HTMLElement && owner.matches(X_POST)) {
        if (!node.closest(X_NATIVE_MORE)) return;
        this.longPosts.rememberPreview(node);
        const expires = Date.now() + 3000;
        this.nativeExpansions.set(owner, expires);
        setTimeout(() => { if (this.nativeExpansions.get(owner) === expires) this.nativeExpansions.delete(owner); }, 3000);
      }
      this.roots.add(owner); this.schedule(); return;
    }
  };
  private onRoute = (): void => {
    this.trackPostNavigation();
    if (this.returningFromPost || this.activePostIdentity()) queueMicrotask(() => this.showPostCacheBeforePaint());
    this.schedule();
  };
  private onVisibility = (): void => {
    for (const entry of this.entries.values()) {
      if (!document.hidden) this.start(entry);
    }
  };
  private onLongPostExpanded(remainder: HTMLElement): void {
    if (this.destroyed || !remainder.isConnected || remainder.hidden) return;
    this.prioritizeExpanded(remainder);
  }
  private prioritizeExpanded(root: HTMLElement): void {
    this.roots.add(root);
    this.reconcile();
    for (const entry of this.entries.values()) {
      if (!root.contains(entry.element) || !isReadable(entry.element)) continue;
      if (entry.state === 'loading') {
        entry.interactive = true;
        this.service.promote(entry.owner, 'interactive');
      }
      else if (entry.state === 'idle' || entry.state === 'error') {
        this.service.worker.release(`start:${entry.owner}`);
        this.begin(entry, true);
      }
    }
  }
  private schedule(): void {
    if (this.settings.provider !== 'ai') {
      this.service.worker.render('reconcile', () => this.reconcile(), 16);
      return;
    }
    this.reconcileTimer ??= setTimeout(() => {
      this.reconcileTimer = undefined;
      this.reconcile();
    }, 16);
  }
  private updateForeground(): void {
    // IntersectionObserver already supplies visibility. Reading rects while sorting
    // every visible post can force layout during a swipe, especially inside dialogs.
    const ai = this.settings.provider === 'ai';
    const ordered = [...this.entries.values()].filter(entry => (entry.visible || ai && entry.near) && (entry.state === 'idle' || entry.state === 'loading')
      && !isXPostBackground(entry.element) && isReadable(entry.element, false));
    ordered.sort((a, b) => {
      const position = a.element.compareDocumentPosition(b.element);
      if (position & Node.DOCUMENT_POSITION_PRECEDING) return 1;
      return position & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 0;
    });
    const visible = ordered.filter(entry => entry.visible).map(entry => entry.owner);
    if (!ai) { this.service.setViewport(visible); return; }
    const scrollY = window.scrollY;
    if (scrollY !== this.viewportScrollY) this.scrollingUp = scrollY < this.viewportScrollY;
    this.viewportScrollY = scrollY;
    if (this.scrollingUp) ordered.reverse();
    const firstVisible = ordered.findIndex(entry => entry.visible);
    const ahead = ordered.slice(Math.max(0, firstVisible + 1)).filter(entry => !entry.visible);
    const behind = firstVisible >= 0 ? ordered.slice(0, firstVisible).reverse() : [];
    const nearby = [...ahead, ...behind].map(entry => entry.owner);
    this.viewportOrder = new Map([...visible, ...nearby].map((owner, index) => [owner, index]));
    this.service.setViewport(visible, nearby);
  }
  private remove(entry: Entry): void {
    this.detached.delete(entry);
    entry.learning?.(); entry.learning = null;
    this.cancel(entry); entry.originals.restore(); for (const item of entry.inlineBoxes) item.remove(); entry.box?.remove(); this.nearObserver.unobserve(entry.element);
    this.visibleObserver.unobserve(entry.element); this.service.release(entry.owner); this.entries.delete(entry.element);
  }
  private trackPostNavigation(): void {
    const route = location.href;
    if (route === this.observedXRoute || !isXSite()) return;
    this.cachedPostRoute = undefined;
    const backgroundIndex = this.postBackgroundRoutes.indexOf(route);
    this.returningFromPost = backgroundIndex >= 0;
    if (this.returningFromPost) this.postBackgroundRoutes.splice(backgroundIndex);
    else if (isXPostPath(new URL(route).pathname)) {
      this.postBackgroundRoutes.push(this.observedXRoute);
      if (this.postBackgroundRoutes.length > 20) this.postBackgroundRoutes.shift();
    } else this.postBackgroundRoutes = [];
    this.observedXRoute = route;
  }
  private activePostIdentity(): string | undefined {
    const path = location.pathname ?? '';
    if (!isXSite() || !isXPostPath(path)) return;
    const id = /\/(\d+)\/?$/.exec(path)?.[1];
    return id ? `x:status:${id}` : undefined;
  }
  private paragraphCachePrefix(identity: string, kind: Kind): string {
    const ai = this.settings.provider === 'ai' ? this.settings.ai : undefined;
    const profile = ai ? [ai.baseUrl.replace(/\/+$/, ''), ai.model, ai.prompt, TRANSLATION_PROMPT_VERSION, this.settings.vocabulary] : null;
    return `paragraph:v1:${JSON.stringify([this.settings.provider, profile, identity, kind]).slice(0, -1)},`;
  }
  private hasCachedParagraphs(identity: string, kind: Kind): boolean {
    const prefix = this.paragraphCachePrefix(identity, kind);
    return this.service.cache.matching(prefix).length > 0 || [...this.completedParagraphs.keys()].some(key => key.startsWith(prefix));
  }
  private showPostCacheBeforePaint(): void {
    if (this.destroyed || location.href !== this.observedXRoute || !this.roots.size) return;
    // A replacement row can first appear during touch or native scroll restoration.
    // Reattach its completed view in the host DOM batch, ahead of scroll-idle work.
    if (this.returningFromPost) for (const entry of this.entries.values()) {
      if (entry.route === this.observedXRoute && entry.state === 'done' && entry.restoreView && !viewIsMounted(entry)) {
        this.reconcile();
        return;
      }
    }
    if (this.cachedPostRoute === this.observedXRoute) return;
    const identity = this.activePostIdentity();
    if (!identity) return;
    if (!this.hasCachedParagraphs(identity, 'body')) { this.cachedPostRoute = this.observedXRoute; return; }
    const column = activeXPostColumn();
    const article = [...(column?.querySelectorAll<HTMLElement>(X_POST) ?? [])]
      .find(node => contentIdentity(node) === identity && !isXPostBackground(node));
    if (!article) return;
    this.cachedPostRoute = this.observedXRoute;
    this.roots.add(article);
    this.reconcile();
  }
  private reconcile(): void {
    if (this.destroyed) return;
    this.trackPostNavigation();
    this.longPosts.reconcile();
    this.feed.reconcile();
    if (this.route !== location.href) {
      const x = isXSite();
      const nativePostNavigation = x && document.documentElement.hasAttribute('data-ft-x-post-layout')
        && (isXPostPath(new URL(this.route, location.href).pathname) || isXPostPath(location.pathname ?? ''));
      this.tabTitle.reset();
      this.route = location.href; this.translationOnly = loadTranslationOnly();
      // X may keep the feed tree while showing a Post. Do not tear down its
      // translations, vocabulary listeners, or task manager just because the URL changed.
      if (!x) {
        for (const entry of this.entries.values()) this.remove(entry);
        this.service.resetPending();
      }
      // Native Post navigation retains the background. Mutation roots already
      // identify new/changed content; route-only returns need no full rescan.
      // On X Web the URL changes before the previous timeline unmounts.
      // Process incoming rows from mutation roots instead of rescanning the old feed.
      if (!nativePostNavigation && !(x && document.querySelector(X_WEB_COLUMN))) { this.roots.clear(); this.roots.add(document); }
    }
    for (const entry of this.entries.values()) {
      if (entry.element.isConnected) { this.detached.delete(entry); continue; }
      // A completed feed subtree can be detached and reattached by X's router.
      // Keep its actual nodes briefly; cap retention to avoid collecting virtualized history.
      if (isXSite() && entry.state === 'done') {
        const since = this.detached.get(entry) ?? Date.now(); this.detached.set(entry, since);
        if (Date.now() - since < 60000 || this.postBackgroundRoutes.includes(entry.route) || this.returningFromPost && entry.route === this.route) continue;
      }
      this.remove(entry);
    }
    while (this.detached.size > 50) { const oldest = this.detached.keys().next().value; if (oldest) this.remove(oldest); }
    const retained = new Map<string, Entry[]>();
    if (this.returningFromPost) for (const entry of this.entries.values()) {
      if (entry.route !== this.route || !entry.identity || entry.state !== 'done' || !entry.restoreView || viewIsMounted(entry)) continue;
      const matches = retained.get(entry.identity);
      if (matches) matches.push(entry); else retained.set(entry.identity, [entry]);
    }
    for (const root of this.roots) {
      if (root instanceof Element && !root.isConnected) continue;
      for (const candidate of discover(root)) {
        // Native Post modals aria-hide the live feed. Keep its translation DOM
        // and in-flight work instead of treating the background as collapsed content.
        if (isXPostBackground(candidate.element)) continue;
        const { kind } = candidate;
        if (!this.settings[kind]) continue;
        const known = this.entries.get(candidate.element);
        if (known && known.sourceSignature === known.signature && known.identity === contentIdentity(candidate.element)
          && !/^zh(?:-|$)/i.test(candidate.element.lang) && (known.state !== 'done' || viewIsMounted(known))) {
          if (known.state !== 'done') { if (isReadable(known.element)) this.start(known); else this.cancel(known); }
          continue;
        }
        const element = this.longPosts.prepare(candidate.element);
        // Full post data can arrive after the native preview was translated.
        if (element !== candidate.element && known) this.remove(known);
        const snapshot = sourceSnapshot(element);
        const signature = snapshot.innerHTML;
        const identity = contentIdentity(element);
        const existing = this.entries.get(element);
        if (/^zh(?:-|$)/i.test(element.lang)) { if (existing) this.remove(existing); continue; }
        const matches = retained.get(identity);
        const restore = matches?.find(entry => entry.kind === kind && entry.signature === signature && (!existing || existing === entry));
        if (restore && (isXPostPath(location.pathname) || !element.closest('[role="dialog"]')) && restore.restoreView?.(element)) {
          matches?.splice(matches.indexOf(restore), 1);
          continue;
        }
        if (existing && (existing.signature !== signature || existing.identity !== identity || existing.state === 'done' && !viewIsMounted(existing))) this.remove(existing);
        if (this.entries.has(element)) {
          const current = this.entries.get(element);
          if (current) {
            current.sourceSignature = signature;
            if (current.state !== 'done') { if (isReadable(element)) this.start(current); else this.cancel(current); }
          }
          continue;
        }
        if (!translationSectionPlans(snapshot).some(plan => translationBlockNeedsTranslation(plan.text, true))) continue;
        // A newly inserted parent owner supersedes a previously discovered child.
        for (const entry of this.entries.values()) if (element.contains(entry.element)) this.remove(entry);
        if ([...this.entries.keys()].some(other => other.contains(element))) continue;
        const sameContent = existing?.identity === identity;
        // Seed visibility now instead of waiting for the first observer callback.
        const rect = element.getBoundingClientRect();
        const visibleNow = !document.hidden && rect.width > 0 && rect.height > 0
          && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
        const entry: Entry = { element, kind, box: null, controller: null, near: sameContent ? existing.near : false, visible: sameContent ? existing.visible : false,
          state: 'idle', completed: new Map(), inlineBoxes: [], originals: new OriginalVisibility(), learning: null, signature, sourceSignature: signature, identity, route: this.route, owner: sameContent ? existing.owner : String(++this.sequence) };
        if (visibleNow) { entry.visible = true; entry.near = true; }
        this.entries.set(element, entry); this.nearObserver.observe(element); this.visibleObserver.observe(element);
        if (entry.near || entry.visible) this.start(entry);
      }
    }
    this.roots.clear();
    this.updateForeground();
  }
  private cancel(entry: Entry): void {
    this.service.worker.release(`start:${entry.owner}`);
    this.pendingStarts.delete(entry);
    if (!this.pendingStarts.size) { clearTimeout(this.startTimer); this.startTimer = undefined; }
    entry.controller?.abort(); entry.controller = null; delete entry.interactive;
    if (entry.state === 'loading') {
      entry.state = 'idle';
      if (entry.completed.size && entry.box) {
        for (const container of [entry.box, ...entry.inlineBoxes]) {
          for (const placeholder of container.querySelectorAll('.hnr-translation-placeholder')) {
            placeholder.parentElement?.removeAttribute('data-ft-translation-lines');
            placeholder.remove();
          }
        }
      } else { entry.box?.remove(); for (const item of entry.inlineBoxes) item.remove(); entry.inlineBoxes = []; entry.box = null; }
    }
    this.service.release(entry.owner);
  }
  private start(entry: Entry, manual = false): void {
    if (this.destroyed || entry.state !== 'idle' && !(manual && entry.state === 'error')) return;
    if (entry.visible && entry.identity && this.activePostIdentity() && this.hasCachedParagraphs(entry.identity, entry.kind)) {
      this.pendingStarts.delete(entry);
      this.service.worker.release(`start:${entry.owner}`);
      this.begin(entry, manual);
      return;
    }
    if (this.settings.provider !== 'ai') {
      this.service.worker.render(`start:${entry.owner}`, () => this.begin(entry, manual), 0);
      return;
    }
    this.pendingStarts.set(entry, manual || this.pendingStarts.get(entry) === true);
    this.scheduleStarts();
  }
  private scheduleStarts(delay = 0): void {
    // Let requests advance during scrolling. The paint queue still coalesces visual updates.
    this.startTimer ??= setTimeout(() => {
      this.startTimer = undefined;
      const starts = [...this.pendingStarts].sort(([a, manualA], [b, manualB]) => Number(manualB) - Number(manualA)
        || Number(b.visible) - Number(a.visible)
        || (this.viewportOrder.get(a.owner) ?? Number.MAX_SAFE_INTEGER) - (this.viewportOrder.get(b.owner) ?? Number.MAX_SAFE_INTEGER));
      const deadline = performance.now() + 8;
      for (const [entry, manual] of starts.slice(0, 8)) {
        this.pendingStarts.delete(entry);
        this.begin(entry, manual);
        if (performance.now() >= deadline) break;
      }
      if (this.pendingStarts.size) this.scheduleStarts(16);
    }, delay);
  }
  private begin(entry: Entry, manual = false): void {
    if (this.entries.get(entry.element) !== entry) return;
    if (this.destroyed || entry.state !== 'idle' && !(manual && entry.state === 'error')) return;
    if (!isReadable(entry.element) || (!entry.near && !entry.visible && !manual)) return;
    const controller = new AbortController(); entry.controller = controller; entry.state = 'loading';
    if (manual) entry.interactive = true;
    const origins = new Map<Node, HTMLElement>();
    const more = nativeMoreButton(entry.element);
    const x = xParagraphs(entry.element);
    const protectPreview = (more || x) && this.protectPreview(entry.element, more);
    const snapshot = x?.snapshot ?? sourceSnapshot(entry.element, origins);
    const plans = translationSectionPlans(snapshot);
    // Reuse completed paragraphs across feed/detail navigation, even after a reload.
    // Expanded context is excluded; source text, protected content and provider remain scoped.
    const paragraphPrefix = this.paragraphCachePrefix(entry.identity || `node:${entry.owner}`, entry.kind);
    const paragraphKeys = plans.map(plan => {
      let node: Node | undefined = snapshot;
      for (const index of plan.path) node = node?.childNodes[index];
      const protectedNodes = node instanceof Element ? translationTextPlan(node).protectedNodes.map(item => item instanceof Element ? item.outerHTML : item.textContent) : [];
      return paragraphPrefix + JSON.stringify([plan.text, protectedNodes]).slice(1);
    });
    const postContext = plans.map(item => item.text).join('\n\n').slice(0, 24000);
    const previews = new Map<number, string>();
    let previous: Map<string, string> | undefined;
    plans.forEach(plan => {
      const key = paragraphKeys[plan.index] ?? '';
      const cached = this.completedParagraphs.get(key) ?? (entry.identity ? this.service.cache.get(key) : undefined);
      if (cached !== undefined) { entry.completed.set(plan.index, cached); return; }
      if (!entry.identity) return;
      previous ??= new Map([
        ...this.service.cache.matching(paragraphPrefix),
        ...[...this.completedParagraphs].filter(([oldKey]) => oldKey.startsWith(paragraphPrefix)),
      ]);
      let longest = 0;
      for (const [oldKey, value] of previous) {
        try {
          const parsed: unknown = JSON.parse(oldKey.slice('paragraph:v1:'.length));
          if (!Array.isArray(parsed)) continue;
          const parts: unknown[] = parsed;
          const source = parts[4];
          if (typeof source !== 'string' || !Array.isArray(parts[5]) || parts[5].length) continue;
          const prefix = source.replace(/(?:\.{3}|…)\s*$/, '').trimEnd();
          if (!prefix || prefix.length <= longest || plan.text.length <= prefix.length || !plan.text.startsWith(prefix)) continue;
          parts[4] = plan.text;
          if (`paragraph:v1:${JSON.stringify(parts)}` !== key) continue;
          longest = prefix.length; previews.set(plan.index, value);
        } catch { /* Ignore malformed optional cache entries. */ }
      }
    });
    const thread = redditContext(entry.element, entry.kind);
    const translations = new Map([...previews, ...entry.completed]);
    const pending = new Set(plans.filter(plan => !entry.completed.has(plan.index)).map(plan => plan.index));
    const failed = new Set<number>();
    const failureReasons = new Map<number, string>();
    const streaming = new Set<number>();
    const deferInitialPaint = !manual && !translations.size && !!pending.size && this.service.worker.isScrolling;
    const visualState = { pending, failed, streaming };
    const rendered = new Map<number, string>();
    let renderedState: string | undefined;
    let hasRenderedTranslation = false;
    let sectionRenderer: TranslationSectionsRenderer | undefined;
    const scheduleVocabulary = (): void => {
      if (entry.kind === 'title' || failed.size || !current()) return;
      const translated = plans.map(plan => entry.completed.get(plan.index) ?? plan.text).join('\n\n');
      this.service.scheduleVocabulary(postContext, translated);
    };
    const box = document.createElement('div'); box.dataset.ftOwned = 'translation'; box.className = `ft-translation${this.translationOnly ? ' ft-translation-only' : ''}${entry.kind === 'title' ? ' ft-translation-title' : ''}`;
    box.hidden = deferInitialPaint;
    if (entry.kind === 'title') {
      const title = entry.element.querySelector('h1,h2,h3') ?? entry.element;
      const size = Number.parseFloat(getComputedStyle(title).fontSize);
      if (Number.isFinite(size) && size > 0) box.style.setProperty('--ft-title-size', `${size * 0.9}px`);
    }
    if (entry.kind !== 'title') matchTextStyle(box, entry.element);
    box.dataset.translationTheme = this.settings.translationTheme;
    box.dataset.ftFont = entry.kind === 'title' || entry.element.matches('h1,h2,h3,h4,h5,h6') ? 'title' : 'body';
    box.lang = 'zh-CN'; box.setAttribute('aria-label', '中文翻译');
    placeBox(entry.element, box);
    entry.box?.remove(); entry.box = box;
    for (const item of entry.inlineBoxes) item.remove(); entry.inlineBoxes = [];
    const locatePlacements = (source: HTMLElement, originals: Map<Node, HTMLElement>, ranges?: Range[]) => plans.map(plan => {
      let node: Node | undefined = source;
      for (const index of plan.path) node = node?.childNodes[index];
      return { node, anchor: node ? originals.get(node) : undefined, range: ranges?.[plan.index] };
    });
    const placements = locatePlacements(snapshot, origins, x?.ranges);
    // X can expand the first Text node in place. Splitting it for inline translations
    // would leave the remaining preview text behind when X writes the full body.
    const inline = !protectPreview
      && plans.length > 1 && placements.every(item => (item.anchor || item.range) && item.node instanceof Element);
    if (inline) {
      box.hidden = true;
      for (const placement of placements) {
        const part = document.createElement('div'); part.dataset.ftOwned = 'translation'; part.className = `ft-translation${this.translationOnly ? ' ft-translation-only' : ''}`; part.lang = 'zh-CN'; part.setAttribute('aria-label', '本段中文翻译');
        part.hidden = deferInitialPaint;
        matchTextStyle(part, placement.anchor ?? entry.element);
        part.dataset.translationTheme = this.settings.translationTheme;
        part.dataset.ftFont = placement.anchor?.matches('h1,h2,h3,h4,h5,h6') || box.dataset.ftFont === 'title' ? 'title' : 'body';
        placeInlineBox(entry.element, part, placement);
        entry.inlineBoxes.push(part);
      }
    }
    const restoreView = (element: HTMLElement): boolean => {
      if (element.tagName !== entry.element.tagName || box.classList.contains('ft-translation-only') !== this.translationOnly) return false;
      const previous = entry.element;
      const nextMore = nativeMoreButton(element);
      if (nextMore) this.protectPreview(element, nextMore);
      if (inline && nextMore) return false;
      entry.originals.restore();
      // Recompute attachment points from the new host source. The translated DOM
      // and the vocabulary component keep their rendered children and listeners.
      let nextPlacements: typeof placements = [];
      let nextSeparators: Range[] = [];
      if (inline) {
        for (const part of entry.inlineBoxes) part.remove();
        const next = xParagraphs(element);
        const nextOrigins = new Map<Node, HTMLElement>();
        nextPlacements = locatePlacements(next?.snapshot ?? sourceSnapshot(element, nextOrigins), nextOrigins, next?.ranges);
        if (nextPlacements.some(placement => !placement.anchor && !placement.range)) return false;
        nextSeparators = next?.separators ?? [];
      }
      placeBox(element, box);
      for (const [index, part] of entry.inlineBoxes.entries()) {
        const placement = nextPlacements[index];
        if (placement) placeInlineBox(element, part, placement);
      }
      for (const separator of nextSeparators) entry.originals.hideRange(separator);
      if (this.translationOnly) {
        if (inline) for (const [index, placement] of nextPlacements.entries()) {
          if (!entry.completed.has(index)) continue;
          if (placement.anchor) entry.originals.hide(placement.anchor); else if (placement.range) entry.originals.hideRange(placement.range);
        }
        else if (!element.contains(nextMore)) entry.originals.hide(element);
      }
      if (previous !== element) {
        this.nearObserver.unobserve(previous); this.visibleObserver.unobserve(previous); this.entries.delete(previous);
        this.nearObserver.observe(element); this.visibleObserver.observe(element); this.entries.set(element, entry);
      }
      entry.element = element; entry.sourceSignature = entry.signature; this.detached.delete(entry);
      entry.learning?.move(learningAnchor(element, box), element);
      return true;
    };
    const current = (): boolean => !controller.signal.aborted && !this.destroyed
      && (this.route === location.href || isXPostBackground(entry.element) || isXPostBackgroundRoute(entry.element))
      && entry.element.isConnected && box.isConnected && contentIdentity(entry.element) === entry.identity
      && this.sourceMatches(entry);
    const running = new Set<number>();
    const render = (): void => {
      if (!current()) return;
      hasRenderedTranslation ||= translations.size > 0;
      if (box.hidden !== inline) box.hidden = inline;
      if (entry.kind !== 'title' && this.settings.vocabulary && !entry.learning) {
        const owner = entry.element.closest(`${X_POST},shreddit-post,.thing.link,[data-testid="post-container"],[data-testid="search-post-with-content-preview"]`);
        const permalink = owner?.querySelector('time')?.closest('a')?.getAttribute('href') ?? owner?.getAttribute('permalink') ?? owner?.querySelector('a[href*="/comments/"]')?.getAttribute('href') ?? location.href;
        entry.learning = mountVocabulary(learningAnchor(entry.element, box), postContext, new URL(permalink, location.href).href, this.service, { original: entry.element, translations: entry.inlineBoxes.length ? entry.inlineBoxes : [box] });
      }
      if (isXSite() && !pending.size && !failed.size) entry.restoreView = restoreView;
      if (inline) {
        if (!rendered.size) for (const separator of x?.separators ?? []) entry.originals.hideRange(separator);
        for (const plan of plans) {
          const target = entry.inlineBoxes[plan.index]; const source = placements[plan.index]?.node;
          if (!target || !(source instanceof Element)) continue;
          target.hidden = !translationBlockNeedsTranslation(plan.text, true);
          if (this.translationOnly && entry.completed.has(plan.index)) { const placement = placements[plan.index]; if (placement?.anchor) entry.originals.hide(placement.anchor); else if (placement?.range) entry.originals.hideRange(placement.range); }
          const value = translations.get(plan.index);
          target.toggleAttribute('data-ft-streaming', streaming.has(plan.index));
          const stamp = JSON.stringify([value, pending.has(plan.index), failed.has(plan.index), streaming.has(plan.index), failureReasons.get(plan.index)]);
          if (rendered.get(plan.index) === stamp) continue;
          rendered.set(plan.index, stamp);
          if (value !== undefined) { const fragment = renderTranslationText(source, value, streaming.has(plan.index)); if (fragment) showTranslationResult(target, fragment); }
          else if (pending.has(plan.index)) {
            if (failed.has(plan.index)) {
              const status = document.createElement('span'); status.className = 'hnr-translation-failure';
              status.textContent = `翻译失败：${failureReasons.get(plan.index) ?? '未知错误'}（已保留原文）`; target.replaceChildren(status);
            } else target.replaceChildren(translationLoadingPlaceholder(document, plan));
          }
          applyTranslationVisualState(target, plan, visualState);
          if (failed.has(plan.index)) { const retry = document.createElement('button'); retry.type = 'button'; retry.textContent = '重试本段'; retry.onclick = event => { event.preventDefault(); event.stopPropagation(); void run(plan.index, true); }; target.append(retry); }
          else if (value === undefined && !pending.has(plan.index)) target.replaceChildren();
        }
        return;
      }
      const stamp = JSON.stringify(plans.map(plan => [translations.get(plan.index), pending.has(plan.index), failed.has(plan.index), streaming.has(plan.index), failureReasons.get(plan.index)]));
      if (renderedState === stamp) return;
      renderedState = stamp;
      box.toggleAttribute('data-ft-streaming', streaming.size > 0);
      if (this.translationOnly && pending.size === 0 && failed.size === 0 && !entry.element.contains(more)) entry.originals.hide(entry.element);
      sectionRenderer ??= new TranslationSectionsRenderer(snapshot, box);
      sectionRenderer.render(translations, visualState);
      for (const status of box.querySelectorAll(':scope > [data-ft-owned="translation-status"]')) status.remove();
      if (failed.size) {
        const reason = document.createElement('span'); reason.dataset.ftOwned = 'translation-status'; reason.className = 'hnr-translation-failure'; reason.setAttribute('role', 'status');
        reason.textContent = [...new Set(failureReasons.values())].join('；'); box.append(reason);
      }
      if (entry.kind === 'title' && pending.size === 0 && failed.size === 0) this.tabTitle.update(snapshot.textContent ?? '', box.textContent ?? '');
      if (failed.size) { const retry = document.createElement('button'); retry.dataset.ftOwned = 'translation-status'; retry.type = 'button'; retry.textContent = '翻译失败 · 点击重试'; retry.onclick = () => { for (const index of [...failed]) void run(index, true); }; box.append(retry); }
    };
    const priority = manual ? 'interactive' : entry.visible ? 'visible' : 'prefetch';
    const paintTranslation = (): void => {
      if (!hasRenderedTranslation && (entry.visible || entry.interactive) && !this.service.worker.isScrolling) {
        this.service.worker.release(entry.owner);
        render();
      } else this.service.worker.render(entry.owner, render);
    };
    const run = async (index: number, retry = false): Promise<void> => {
      const plan = plans[index];
      if (!plan || running.has(index) || entry.completed.has(index) || !current()) return;
      if (!translationBlockNeedsTranslation(plan.text.replace(/⟦\d+⟧/g, ''), true)) { pending.delete(index); this.service.worker.render(entry.owner, render); return; }
      running.add(index); failed.delete(index); failureReasons.delete(index); pending.add(index); if (!previews.has(index)) translations.delete(index);
      entry.controller = controller; entry.state = 'loading';
      if (retry || manual) {
        entry.interactive = true;
        this.service.promote(entry.owner, 'interactive');
      }
      if (retry) this.service.worker.render(entry.owner, render);
      try {
        const value = await this.service.section(plan.text, entry.owner, manual || retry ? 'interactive' : entry.visible ? 'visible' : priority, controller.signal, partial => {
          if (controller.signal.aborted || !box.isConnected || previews.has(index)) return;
          translations.set(index, partial); streaming.add(index);
          paintTranslation();
        }, { before: '', after: '', post: postContext, index, ...(thread ? { thread } : {}) });
        if (!current()) return;
        previews.delete(index); streaming.delete(index); entry.completed.set(index, value); translations.set(index, value); pending.delete(index);
        const key = paragraphKeys[index];
        if (key) {
          if (entry.identity) this.service.cache.set(key, value);
          this.completedParagraphs.delete(key); this.completedParagraphs.set(key, value);
          while (this.completedParagraphs.size > 500) { const oldest = this.completedParagraphs.keys().next().value; if (oldest === undefined) break; this.completedParagraphs.delete(oldest); }
        }
        paintTranslation();
      } catch (error) {
        if (!current()) return;
        let message = error instanceof Error ? `${error.name}: ${error.message}` : '未知错误';
        if (this.settings.ai.apiKey) message = message.replaceAll(this.settings.ai.apiKey, '[已隐藏]');
        failureReasons.set(index, message.replace(/https?:\/\/\S+/g, '[服务地址]').slice(0, 180));
        streaming.delete(index); if (!previews.has(index)) translations.delete(index); failed.add(index); this.service.worker.render(entry.owner, render);
      } finally {
        running.delete(index);
        if (current() && !running.size) {
          entry.controller = null; entry.state = failed.size ? 'error' : 'done'; delete entry.interactive; this.service.release(entry.owner); this.updateForeground();
          this.service.worker.render(entry.owner, render);
          scheduleVocabulary();
        }
        else if (!running.size && !controller.signal.aborted && entry.controller === controller) {
          // A route/DOM transition can invalidate the result before reconciliation.
          // Do not leave an entry permanently loading after its last request ends.
          this.cancel(entry); this.roots.add(entry.element); this.schedule();
        }
      }
    };
    if (deferInitialPaint) this.service.worker.render(entry.owner, render);
    else render();
    for (const plan of plans) void run(plan.index);
    if (!running.size) { entry.controller = null; entry.state = failed.size ? 'error' : 'done'; delete entry.interactive; this.service.release(entry.owner); scheduleVocabulary(); }
  }

  destroy(): void {
    this.destroyed = true; this.tabTitle.destroy(); this.feed.reset(); this.mutations.disconnect(); this.nearObserver.disconnect(); this.visibleObserver.disconnect();
    clearTimeout(this.reconcileTimer); clearTimeout(this.startTimer);
    document.removeEventListener('click', this.onCommentExpansion, true);
    document.removeEventListener('toggle', this.onCommentExpansion, true);
    document.removeEventListener('visibilitychange', this.onVisibility); window.removeEventListener('popstate', this.onRoute); window.removeEventListener('resize', this.onResize);
    for (const entry of this.entries.values()) { this.cancel(entry); entry.learning?.(); entry.originals.restore(); for (const item of entry.inlineBoxes) item.remove(); entry.box?.remove(); }
    this.entries.clear(); this.detached.clear(); this.nativeExpansions.clear(); this.longPosts.destroy(); this.completedParagraphs.clear(); this.roots.clear(); this.service.destroy();
  }
}
