import { activeXPostColumn, isXPostBackground, isXPostPath } from './x-post-modal';

interface AnchorTarget { route: string; width: number; anchor: string }
interface ViewportSnapshot extends AnchorTarget { top: number; container: HTMLElement | null; entry: HTMLElement; column: Element | null }
type AnchorRequest = { kind: 'open'; target: AnchorTarget; source: ViewportSnapshot | undefined }
  | { kind: 'return'; target: ViewportSnapshot; origin: string };
interface AnchorState { request: AnchorRequest; anchor?: HTMLElement; column?: Element; positioned: boolean }
const route = (): string => `${location.pathname}${location.search ?? ''}`;
const unavailable = '[aria-hidden="true"],[hidden],[inert]';
function postId(article: HTMLElement): string | undefined {
  const timestamp = article.querySelector<HTMLAnchorElement>('a[href*="/status/"]:has(time)');
  const link = timestamp ?? article.querySelector<HTMLAnchorElement>('a[href*="/status/"]');
  return /\/status\/(\d+)/.exec(link?.getAttribute('href') ?? '')?.[1];
}
function scrollContainer(article: HTMLElement): HTMLElement | null {
  for (let parent = article.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    if (parent.hasAttribute('data-ft-x-native-post')) return parent;
    if (parent.scrollHeight > parent.clientHeight && /^(?:auto|scroll|overlay)$/.test(getComputedStyle(parent).overflowY)) return parent;
  }
  return null;
}
function scrollByOffset(container: HTMLElement | null, delta: number): void {
  if (container) container.scrollTo({ top: Math.max(0, container.scrollTop + delta), left: container.scrollLeft, behavior: 'instant' });
  else window.scrollTo({ top: Math.max(0, scrollY + delta), left: scrollX, behavior: 'instant' });
}

// Keep the active Post or the restored comment at its reading position.
export class XPostViewport {
  private snapshots: ViewportSnapshot[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private restoreFrame: number | undefined;
  private restoreObserver: MutationObserver | undefined;
  private sizeObserver: ResizeObserver | undefined;
  private pendingAnchor: AnchorState | undefined;
  private focusTimer: ReturnType<typeof setTimeout> | undefined;
  private currentRoute = route();
  private returningRoute: string | undefined;
  constructor() {
    document.addEventListener('click', this.capture, true);
    window.addEventListener('wheel', this.cancel, { capture: true, passive: true });
    window.addEventListener('touchstart', this.cancel, { capture: true, passive: true });
    window.addEventListener('pointerdown', this.cancel, { capture: true, passive: true });
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('resize', this.cancel);
  }
  private capture = (event: MouseEvent): void => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.defaultPrevented) return;
    const target = event.target instanceof Element ? event.target : null;
    if (isXPostPath(location.pathname) && target?.closest('[data-testid="app-bar-back"]')) { this.restore(); return; }
    const article = target?.closest<HTMLElement>('article[data-testid="tweet"]');
    if (!article || target?.closest('[data-ft-owned]')) return;
    const link = target?.closest<HTMLAnchorElement>('a[href]');
    const control = target?.closest('button,[role="button"],input,textarea,video');
    if (link && (!isXPostPath(link.pathname) || link.target === '_blank')) return;
    if (!link && control && control !== article && article.contains(control)) return;
    this.cancel();
    const anchor = postId(article); const rect = article.getBoundingClientRect();
    if (!anchor || rect.height <= 0 || rect.bottom <= 0 || rect.top >= innerHeight) return;
    const currentRoute = route(); const existing = this.snapshots.findIndex(snapshot => snapshot.route === currentRoute);
    if (existing >= 0) this.snapshots.splice(existing);
    this.snapshots.push({
      route: currentRoute, width: innerWidth, anchor, top: rect.top, container: scrollContainer(article),
      entry: article, column: article.closest('[data-testid="primaryColumn"]'),
    });
    if (this.snapshots.length > 20) this.snapshots.shift();
  };
  reconcile(): void {
    const currentRoute = route();
    this.alignAnchor();
    if (currentRoute === this.currentRoute) return;
    const previousRoute = this.currentRoute;
    this.currentRoute = currentRoute;
    clearTimeout(this.focusTimer); this.focusTimer = undefined;
    const snapshotIndex = this.snapshots.findIndex(snapshot => snapshot.route === currentRoute);
    const returning = this.returningRoute === currentRoute || snapshotIndex >= 0;
    if (snapshotIndex >= 0 && !this.pendingAnchor) {
      const [snapshot] = this.snapshots.splice(snapshotIndex);
      if (snapshot && snapshot.width === innerWidth) this.beginRestore(snapshot);
    }
    this.returningRoute = undefined;
    if (returning || !isXPostPath(location.pathname)) return;
    const id = /\/(\d+)\/?$/.exec(location.pathname)?.[1];
    if (!id) return;
    const source = this.snapshots.at(-1);
    const request: Extract<AnchorRequest, { kind: 'open' }> = {
      kind: 'open', target: { route: currentRoute, width: innerWidth, anchor: id },
      source: source?.route === previousRoute ? source : undefined,
    };
    const deadline = Date.now() + 5000;
    const focus = (settled = false): void => {
      this.focusTimer = undefined;
      if (route() !== currentRoute || Date.now() >= deadline) return;
      const anchor = this.findOpenedPost(request);
      const surface = anchor ? scrollContainer(anchor) : null;
      if (!anchor || surface && surface.getBoundingClientRect().height <= 0 || anchor.getBoundingClientRect().height <= 0) {
        this.focusTimer = setTimeout(() => focus(), 100); return;
      }
      // Let the native thread and media layout settle, then re-query the live target.
      if (!settled) { this.focusTimer = setTimeout(() => focus(true), 200); return; }
      this.trackAnchor(request);
    };
    this.focusTimer = setTimeout(() => focus(), 0);
  }
  private findOpenedPost(request: Extract<AnchorRequest, { kind: 'open' }>): HTMLElement | undefined {
    const column = activeXPostColumn();
    if (!column) return;
    return [...column.querySelectorAll<HTMLElement>('article[data-testid="tweet"]')].find(node =>
      postId(node) === request.target.anchor && !node.closest(unavailable) && !isXPostBackground(node)
      && (!request.source || node !== request.source.entry || column !== request.source.column));
  }
  restore(): void {
    if (this.pendingAnchor?.request.kind === 'return' && !this.pendingAnchor.positioned) return;
    const snapshot = this.snapshots.at(-1);
    if (!snapshot || snapshot.route === route() || snapshot.width !== innerWidth) return;
    this.snapshots.pop();
    this.beginRestore(snapshot);
  }
  private beginRestore(snapshot: ViewportSnapshot): void {
    this.returningRoute = snapshot.route;
    this.trackAnchor({ kind: 'return', target: snapshot, origin: route() });
  }
  private trackAnchor(request: AnchorRequest): void {
    this.cancel();
    const pending: AnchorState = { request, positioned: false };
    this.pendingAnchor = pending;
    this.restoreObserver = new MutationObserver(records => {
      if (pending.positioned && this.restoreFrame !== undefined) return;
      const column = pending.column;
      if (!column?.isConnected || records.some(record => column.contains(record.target) || record.target.contains(column))) this.alignAnchor();
    });
    this.restoreObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-hidden', 'hidden', 'style', 'data-ft-x-native-post'] });
    window.addEventListener('scroll', this.onNativeScroll, { capture: true, passive: true });
    // Bound the wait for the source thread. Once found, protect its anchor
    // across later DOM batches until the user interacts or leaves the route.
    this.timer = setTimeout(this.cancel, 2000);
    this.alignAnchor();
    this.checkOnFrame();
  }
  private alignAnchor(): void {
    const pending = this.pendingAnchor;
    if (!pending) return;
    const { request } = pending;
    const currentRoute = route();
    if (innerWidth !== request.target.width || currentRoute !== request.target.route) {
      if (innerWidth !== request.target.width || request.kind !== 'return' || pending.positioned || currentRoute !== request.origin) this.cancel();
      return;
    }
    if (!this.correctOffset(pending) || pending.positioned) return;
    pending.positioned = true;
    clearTimeout(this.timer); this.timer = undefined;
    // Recheck this native DOM batch without waiting for a potentially throttled frame.
    queueMicrotask(() => {
      if (this.pendingAnchor === pending) this.alignAnchor();
    });
    this.checkOnFrame();
  }
  private checkOnFrame(): void {
    if (!this.pendingAnchor || this.restoreFrame !== undefined) return;
    this.restoreFrame = requestAnimationFrame(() => {
      this.restoreFrame = undefined;
      this.alignAnchor();
    });
  }
  private onNativeScroll = (event: Event): void => {
    const pending = this.pendingAnchor;
    if (!pending || route() !== pending.request.target.route) return;
    const target = event.target;
    if (target === document || target === window || target instanceof Element && target.contains(pending.anchor ?? pending.column ?? null)) {
      this.checkOnFrame();
    }
  };
  private findReturningPost(snapshot: ViewportSnapshot, previous?: HTMLElement): HTMLElement | undefined {
    const root = snapshot.container?.isConnected ? snapshot.container : document;
    const matches = (node: HTMLElement): boolean => root.contains(node) && !node.closest(unavailable) && postId(node) === snapshot.anchor;
    return previous && matches(previous) ? previous
      : [...root.querySelectorAll<HTMLElement>('[data-testid="primaryColumn"] article[data-testid="tweet"]')].find(matches);
  }
  private correctOffset(pending: AnchorState): boolean {
    const { request, anchor: previous } = pending;
    const anchor = request.kind === 'open' ? this.findOpenedPost(request) : this.findReturningPost(request.target, previous);
    if (!anchor) { delete pending.anchor; return false; }
    pending.anchor = anchor;
    const rect = anchor.getBoundingClientRect();
    if (rect.height <= 0) return false;
    const column = anchor.closest('[data-testid="primaryColumn"]') ?? anchor;
    if (column !== pending.column || anchor !== previous) {
      pending.column = column;
      if (typeof ResizeObserver === 'function') {
        this.sizeObserver ??= new ResizeObserver(() => this.alignAnchor());
        this.sizeObserver.disconnect();
        this.sizeObserver.observe(column);
        if (anchor !== column) this.sizeObserver.observe(anchor);
      }
    }
    const container = scrollContainer(anchor);
    const top = request.kind === 'return' ? request.target.top : this.topBelowToolbar(column, container);
    const delta = rect.top - top;
    if (Math.abs(delta) > 1) {
      scrollByOffset(container, delta);
      const corrected = anchor.getBoundingClientRect();
      return corrected.height > 0 && Math.abs(corrected.top - top) <= 1;
    }
    return true;
  }
  private topBelowToolbar(column: Element, container: HTMLElement | null): number {
    let top = container?.getBoundingClientRect().top ?? 0;
    for (let node = column.querySelector<HTMLElement>('[data-testid="app-bar-back"]'); node && node !== column; node = node.parentElement) {
      if (['sticky', 'fixed'].includes(getComputedStyle(node).position)) top = Math.max(top, node.getBoundingClientRect().bottom);
    }
    return top + 12;
  }
  private cancel = (): void => {
    clearTimeout(this.timer); this.timer = undefined;
    if (this.restoreFrame !== undefined) cancelAnimationFrame(this.restoreFrame); this.restoreFrame = undefined;
    this.restoreObserver?.disconnect(); this.restoreObserver = undefined; this.pendingAnchor = undefined;
    this.sizeObserver?.disconnect(); this.sizeObserver = undefined;
    window.removeEventListener('scroll', this.onNativeScroll, true);
    clearTimeout(this.focusTimer); this.focusTimer = undefined;
  };

  private onKey = (event: KeyboardEvent): void => { if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) this.cancel(); };
  destroy(): void {
    this.cancel(); this.snapshots = [];
    document.removeEventListener('click', this.capture, true);
    window.removeEventListener('wheel', this.cancel, true); window.removeEventListener('touchstart', this.cancel, true);
    window.removeEventListener('pointerdown', this.cancel, true); window.removeEventListener('keydown', this.onKey, true); window.removeEventListener('resize', this.cancel);
  }
}
