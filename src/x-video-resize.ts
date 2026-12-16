import { X_COLUMN, X_POST, X_TEXT, X_WEB_COLUMN } from './x-dom';
const DEFAULT_WIDTH = 420;
const X_VIDEO = 'video,[data-testid="videoPlayer"],[data-testid="videoComponent"],img[src*="pbs.twimg.com/amplify_video_thumb/"],img[src*="pbs.twimg.com/ext_tw_video_thumb/"],img[src*="pbs.twimg.com/tweet_video_thumb/"]';
const TILE = '.overflow-x-auto > .snap-center';
const GALLERY_SIZE = 'ft:x-gallery-height:v1';
const GALLERY_HEIGHT = '--ft-x-gallery-height';

function videoRatio(root: HTMLElement): string | undefined {
  const video = root.querySelector('video');
  const css = root.style.aspectRatio || root.querySelector<HTMLElement>('[style*="aspect-ratio"]')?.style.aspectRatio || '';
  const [width, height = 1] = css.split('/').map(Number);
  const ratio = video?.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : Number(width) / height;
  // X rounds the poster's CSS ratio (e.g. 1.77778) before metadata arrives.
  return Number.isFinite(ratio) && ratio > 0 ? ratio.toFixed(3) : undefined;
}

function updateTileRatio(tile: HTMLElement): void {
  const video = tile.querySelector('video');
  const image = tile.querySelector<HTMLImageElement>('img[src*="pbs.twimg.com/media/"]');
  const width = video ? video.videoWidth : Number(image?.getAttribute('width')) || image?.naturalWidth;
  const height = video ? video.videoHeight : Number(image?.getAttribute('height')) || image?.naturalHeight;
  const fallback = video?.closest<HTMLElement>('[role="group"]')?.style.aspectRatio || tile.style.aspectRatio;
  const [w, h = 1] = fallback.split('/').map(Number);
  const ratio = width && height ? width / height : Number(w) / h;
  const value = Number.isFinite(ratio) && ratio > 0 ? String(ratio) : '1';
  if (tile.style.getPropertyValue('--ft-ratio') !== value) tile.style.setProperty('--ft-ratio', value);
}
const X_IMAGE = 'img[src*="pbs.twimg.com/media/"],img[data-testid="card_img"],[data-testid="card.layoutLarge.media"] img';

// X Web puts its portrait width cap on the outer aspect-ratio box. The
// nested player can have its own ratio and role="group" for playback controls.
function webMediaFrame(player: HTMLElement): HTMLElement | undefined {
  // The initial detail view precedes X's data-navigation-stop wrapper.
  const post = player.closest(`:is([data-navigation-stop],${X_WEB_COLUMN}) article`);
  if (!post) return;
  const slides = player.closest<HTMLElement>('[class~="group/slides"]');
  if (slides && post.contains(slides)) {
    // Keep the native scroller at post width. Each tile owns its controls,
    // even when the same row contains both photos and videos.
    const tile = player.closest<HTMLElement>(TILE);
    if (tile && slides.contains(tile) && !tile.querySelector(X_TEXT)) return tile;
    // A percentage spacer (sometimes calc()) controls the whole gallery.
    // Other carousels take their height directly from the slides.
    const spacer = slides.closest<HTMLElement>('[style*="padding-bottom"]');
    const child = spacer?.style.paddingBottom.includes('%') && post.contains(spacer) ? spacer : slides;
    const group = child.parentElement;
    if (group && group !== post && !group.querySelector(X_TEXT)
      && [...group.children].every(item => item === child || item.matches('[data-ft-owned="video-resize"]'))) return group;
  }
  let frame: HTMLElement | undefined;
  for (let node = player.parentElement; node && node !== post; node = node.parentElement) {
    if (!node.style.aspectRatio) continue;
    if (node.querySelector(X_TEXT)) break;
    frame = node;
  }
  // Link cards paint the border/background on a full-width anchor. Keep
  // its caption outside the resize area and the border against the image.
  const link = frame?.parentElement;
  if (link?.matches('a.overflow-hidden') && link.firstElementChild === frame
    && [...link.children].every(item => item === frame || item.matches('[data-ft-owned="video-resize"]'))) return link;
  return frame;
}

export class XVideoResize {
  private roots = new Map<HTMLElement, HTMLElement>();
  private pendingFrames = new Set<HTMLElement>();
  private parents = new WeakMap<HTMLElement, HTMLElement | null>();
  private cancelDrag: (() => void) | undefined;
  private width = DEFAULT_WIDTH;
  private ratioWidths = new Map<string, number | undefined>();
  private contentListeners = new Map<HTMLElement, () => void>();
  private coarsePointer = typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : undefined;

  private automatic(): boolean { return innerWidth <= 700 || !!this.coarsePointer?.matches; }

  private fitContent(root: HTMLElement): void {
    if (document.fullscreenElement || this.kind !== 'video' || this.site !== 'x') return;
    root.style.removeProperty('--ft-media-fit-width');
    if (this.automatic()) return;
    if (root.matches(TILE)) return;
    const player = root.querySelector<HTMLElement>('[data-testid="videoPlayer"],video');
    if (!player) return;
    const content = player.getBoundingClientRect(); const frame = root.getBoundingClientRect();
    if (content.width <= 0 || content.height <= 0 || frame.width - content.width < 3) return;
    const style = getComputedStyle(root);
    const border = (Number.parseFloat(style.borderLeftWidth) || 0) + (Number.parseFloat(style.borderRightWidth) || 0);
    root.style.setProperty('--ft-media-fit-width', `${Math.ceil(content.width + border)}px`);
  }

  private releaseRatio(root: HTMLElement): void {
    // A video can replace a thumbnail in the same tile before the image
    // controller retires its handles. Keep the new owner's measurement.
    if (!root.matches('[data-ft-image-resizable],[data-ft-video-resizable]')) root.style.removeProperty('--ft-ratio');
  }

  private unwatch(root: HTMLElement): void {
    if (this.site === 'x' && this.kind === 'video') root.style.removeProperty(this.widthProperty);
    this.contentListeners.get(root)?.(); this.contentListeners.delete(root);
    root.style.removeProperty('--ft-media-fit-width');
    this.releaseRatio(root);
  }

  private readonly sizeKey: string;
  private readonly widthProperty: string;
  private readonly attribute: string;
  constructor(private readonly kind: 'video' | 'image' = 'video', private readonly site: 'x' | 'reddit' = 'x') {
    this.sizeKey = `ft:${site}-${kind}-width:v1`;
    this.widthProperty = `--ft-${site}-${kind}-width`;
    this.attribute = `data-ft-${kind}-resizable`;
    const saved: unknown = GM_getValue(this.sizeKey, DEFAULT_WIDTH);
    if (typeof saved === 'number' && Number.isFinite(saved)) this.width = Math.max(180, Math.min(2400, saved));
    this.restoreWidth();
    window.addEventListener('resize', this.onViewportChange);
    this.coarsePointer?.addEventListener('change', this.onViewportChange);
  }

  get savedWidth(): number { return this.width; }
  private ratioKey(root: HTMLElement): string | undefined {
    if (this.site !== 'x' || this.kind !== 'video' || root.matches(TILE)) return;
    const ratio = videoRatio(root);
    return ratio && `ft:x-video-width-by-ratio:v1:${ratio}`;
  }
  private restoreVideoSize(root: HTMLElement): void {
    if (this.site !== 'x' || this.kind !== 'video' || this.cancelDrag) return;
    const key = this.ratioKey(root);
    if (key && !this.ratioWidths.has(key)) {
      const width: unknown = GM_getValue(key, null);
      this.ratioWidths.set(key, typeof width === 'number' && width >= 180 && width <= 2400 ? width : undefined);
    }
    const width = key && this.ratioWidths.get(key);
    const value = width ? `${width}px` : '';
    if (root.style.getPropertyValue(this.widthProperty) === value) return;
    root.style.removeProperty('--ft-media-fit-width');
    root.style.setProperty(this.widthProperty, value);
  }
  saveWidth(width: number): void {
    if (!Number.isFinite(width)) return;
    this.width = Math.max(180, Math.min(2400, width));
    this.applyWidth(this.width);
    GM_setValue(this.sizeKey, this.width);
  }

  // Restore the relevant size before paint, including posters before playback.
  prepareMedia(records: MutationRecord[]): void {
    if (this.site !== 'x') return;
    const selector = this.kind === 'video' ? X_VIDEO : X_IMAGE;
    const prepare = (media: HTMLElement): void => {
      if (!media.closest(X_COLUMN) || media.closest('[data-ft-owned]')) return;
      const frame = webMediaFrame(media);
      if (!frame) return;
      this.restoreVideoSize(frame);
      if (frame.hasAttribute(this.attribute)) return;
      if (this.kind === 'image' && (frame.closest('[data-ft-video-resizable]') || frame.querySelector(X_VIDEO))) return;
      if (frame.matches(TILE)) updateTileRatio(frame);
      frame.setAttribute(this.attribute, '');
      this.pendingFrames.add(frame);
    };
    for (const record of records) {
      if (record.attributeName === 'src' && record.target instanceof HTMLImageElement && record.target.matches(selector)) prepare(record.target);
      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement) || !node.isConnected || node.closest('[data-ft-owned]')) continue;
        if (node.matches(selector)) prepare(node);
        for (const media of node.querySelectorAll<HTMLElement>(selector)) prepare(media);
      }
    }
  }

  private clearPending(keep?: Set<HTMLElement>): void {
    for (const frame of this.pendingFrames) if (!keep?.has(frame)) {
      if (this.kind === 'video') frame.style.removeProperty(this.widthProperty);
      frame.removeAttribute(this.attribute); this.releaseRatio(frame);
    }
    this.pendingFrames.clear();
  }

  reconcile(mediaRoots?: Iterable<HTMLElement>): void {
    for (const [root, controls] of this.roots) {
      // X can detach and reuse the feed tree during Post navigation.
      if (this.site === 'x' && !root.isConnected && root.contains(controls)) continue;
      if (!root.isConnected || !root.contains(controls) || this.kind === 'image' && (root.closest('[data-ft-video-resizable]') || root.querySelector('video,[data-testid="videoPlayer"],[data-testid="videoComponent"]'))) {
        controls.remove(); root.removeAttribute(this.attribute); this.unwatch(root); this.roots.delete(root);
      }
    }
    const selector = this.kind === 'video' ? X_VIDEO : `[data-testid="tweetPhoto"],${X_IMAGE}`;
    const articleContent = '[data-testid="twitterArticleRichTextView"],[data-testid="longformRichTextComponent"],[data-block="true"]';
    const containsPost = (node: HTMLElement): boolean => node.matches(articleContent) || [...node.querySelectorAll(`${X_TEXT},[data-testid="User-Name"],[data-testid^="UserAvatar"],time,a[id$="-time"],[role="group"],${articleContent}`)]
      .some(item => !item.closest('[data-testid="videoPlayer"],[data-testid="videoComponent"],[data-ft-owned]'));
    const desired = new Set<HTMLElement>(mediaRoots);
    const posts = `:is(${X_COLUMN} ${X_POST},${X_WEB_COLUMN} article)`;
    for (const player of mediaRoots ? [] : document.querySelectorAll<HTMLElement>(`${posts} :is(${selector})`)) {
      if (this.kind === 'image' && player.closest('[data-ft-video-resizable],[data-testid="videoComponent"],[data-testid="videoPlayer"]')) continue;
      const frame = webMediaFrame(player);
      if (frame) {
        if (this.kind === 'video' || !frame.querySelector(X_VIDEO)) desired.add(frame);
        continue;
      }
      if (!player.closest(X_POST)) continue;
      const known = player.closest<HTMLElement>(`[${this.attribute}]`);
      if (known && this.roots.has(known) && this.parents.get(known) === known.parentElement
        && (desired.has(known) || !containsPost(known))) { desired.add(known); continue; }
      let root = this.kind === 'video' ? player.closest<HTMLElement>('[data-testid="videoComponent"]') ?? player.parentElement : player.closest<HTMLAnchorElement>('a') ?? player;
      // A quoted post may itself be one large link. Keep its author and text outside the media root.
      if (root && containsPost(root)) root = player.parentElement;
      // Resize the outer media card, including its aspect-ratio spacer and border.
      for (let parent = root?.parentElement; parent && !parent.matches('article,[data-testid="cellInnerDiv"]'); parent = parent.parentElement) {
        if (containsPost(parent) || (this.kind === 'video' ? parent.querySelectorAll('[data-testid="videoPlayer"]').length > 1 || parent.querySelectorAll('video').length > 1 : !!parent.querySelector('video,[data-testid="videoPlayer"]'))) break;
        root = parent;
      }
      if (!root) continue;
      desired.add(root);
    }
    this.clearPending(desired);
    for (const root of desired) {
      const gallery = this.site === 'x' && root.matches(TILE);
      if (gallery) updateTileRatio(root);
      else this.restoreVideoSize(root);
      if (this.roots.has(root)) continue;
      root.setAttribute(this.attribute, '');
      const sizeProperty = gallery ? GALLERY_HEIGHT : this.widthProperty;
      const saveSize = (size: number): void => {
        if (gallery) {
          document.documentElement.style.setProperty(GALLERY_HEIGHT, `${size}px`);
          GM_setValue(GALLERY_SIZE, size);
        } else {
          const key = this.ratioKey(root);
          if (!key) { this.saveWidth(size); return; }
          const width = Math.max(180, Math.min(2400, size));
          this.ratioWidths.set(key, width);
          GM_setValue(key, width);
          for (const peer of this.roots.keys()) if (this.ratioKey(peer) === key) {
            this.restoreVideoSize(peer);
            if (peer.isConnected) this.fitContent(peer);
          }
        }
      };
      const controls = document.createElement('div'); controls.dataset.ftOwned = 'video-resize';
      for (const edge of ['top', 'right', 'bottom', 'left'] as const) {
        const handle = document.createElement('button'); handle.type = 'button'; handle.dataset.edge = edge;
        handle.setAttribute('aria-label', `从${{ top: '上', right: '右', bottom: '下', left: '左' }[edge]}边调整${this.kind === 'video' ? '视频' : '图片'}大小`);
        handle.title = '拖动调整大小；方向键微调';
        handle.onclick = event => { event.preventDefault(); event.stopPropagation(); };
        handle.onkeydown = event => {
          if (this.automatic()) return;
          if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
          event.preventDefault(); event.stopPropagation();
          const rect = root.getBoundingClientRect();
          const delta = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 20 : -20;
          saveSize(gallery ? Math.max(135, Math.min(2400, rect.height + delta)) : this.clamp(root, rect.width + delta));
        };
        handle.onpointerdown = event => {
          if (event.button !== 0 || document.fullscreenElement || this.automatic() || event.pointerType === 'touch') return;
          event.preventDefault(); event.stopPropagation(); this.cancelDrag?.();
          const rect = root.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          // Measure before writing, then keep pointermove free of layout reads.
          const available = root.parentElement?.getBoundingClientRect().width || innerWidth;
          const preview = gallery ? root.parentElement! : root;
          const previousWidth = preview.style.getPropertyValue(sizeProperty);
          const previousPriority = preview.style.getPropertyPriority(sizeProperty);
          const fitWidth = root.style.getPropertyValue('--ft-media-fit-width');
          let nextSize = gallery ? rect.height : rect.width;
          let frame: number | undefined;
          const controller = new AbortController();
          controls.setAttribute('data-dragging', '');
          if (fitWidth) root.style.removeProperty('--ft-media-fit-width');
          const cleanup = (): void => {
            controller.abort(); if (frame !== undefined) cancelAnimationFrame(frame);
            if (previousWidth) preview.style.setProperty(sizeProperty, previousWidth, previousPriority);
            else preview.style.removeProperty(sizeProperty);
            if (fitWidth) root.style.setProperty('--ft-media-fit-width', fitWidth);
            controls.removeAttribute('data-dragging'); this.cancelDrag = undefined;
          };
          const cancel = (): void => { cleanup(); };
          this.cancelDrag = cancel;
          const move = (next: PointerEvent): void => {
            if (next.pointerId !== event.pointerId) return;
            const delta = edge === 'left' ? event.clientX - next.clientX : edge === 'right' ? next.clientX - event.clientX : (edge === 'top' ? event.clientY - next.clientY : next.clientY - event.clientY) * rect.width / rect.height;
            nextSize = gallery ? Math.max(135, Math.min(2400, rect.height + delta * rect.height / rect.width))
              : this.clampAvailable(available, rect.width + delta);
            frame ??= requestAnimationFrame(() => {
              frame = undefined;
              if (!root.isConnected || !root.contains(controls)) { cancel(); return; }
              const value = `${nextSize}px`;
              if (preview.style.getPropertyValue(sizeProperty) !== value) preview.style.setProperty(sizeProperty, value);
            });
          };
          window.addEventListener('pointermove', move, { signal: controller.signal });
          window.addEventListener('pointerup', next => {
            if (next.pointerId !== event.pointerId) return;
            if (!root.isConnected || !root.contains(controls)) { cancel(); return; }
            move(next); cleanup(); saveSize(nextSize);
          }, { signal: controller.signal });
          window.addEventListener('pointercancel', next => { if (next.pointerId === event.pointerId) cancel(); }, { signal: controller.signal });
          window.addEventListener('blur', cancel, { signal: controller.signal });
          document.addEventListener('fullscreenchange', cancel, { signal: controller.signal });
        };
        controls.append(handle);
      }
      root.append(controls); this.roots.set(root, controls); this.parents.set(root, root.parentElement);
      if (gallery) {
        const event = this.kind === 'video' ? 'loadedmetadata' : 'load';
        const update = (): void => updateTileRatio(root);
        root.addEventListener(event, update, true);
        this.contentListeners.set(root, () => root.removeEventListener(event, update, true));
      } else if (this.kind === 'video' && this.site === 'x') {
        const fit = (): void => { this.restoreVideoSize(root); this.fitContent(root); };
        // Only external changes trigger fitting. Observing the player's dimensions
        // while changing its parent's width creates a resize feedback loop.
        root.addEventListener('loadedmetadata', fit, true);
        this.contentListeners.set(root, () => root.removeEventListener('loadedmetadata', fit, true));
        this.fitContent(root);
      }
    }
    for (const [root, controls] of this.roots) if (!desired.has(root) && (this.site !== 'x' || root.isConnected)) {
      controls.remove(); root.removeAttribute(this.attribute); this.unwatch(root); this.roots.delete(root);
    }
    const detached = [...this.roots.keys()].filter(root => !root.isConnected);
    for (const root of detached.slice(0, Math.max(0, detached.length - 50))) {
      this.roots.get(root)?.remove(); root.removeAttribute(this.attribute); this.unwatch(root); this.roots.delete(root);
    }
  }

  private refit = (): void => { for (const root of this.roots.keys()) if (root.isConnected) this.fitContent(root); };
  private onViewportChange = (): void => { this.cancelDrag?.(); this.refit(); };
  private clamp(root: HTMLElement, width: number): number {
    const available = root.parentElement?.getBoundingClientRect().width || innerWidth;
    return this.clampAvailable(available, width);
  }
  private clampAvailable(available: number, width: number): number {
    return Math.max(Math.min(180, available), Math.min(2400, available, width));
  }
  restoreWidth(): void {
    const style = document.documentElement.style;
    if (this.site === 'x' && this.kind === 'image' && !style.getPropertyValue(this.widthProperty)) {
      const height: unknown = GM_getValue(GALLERY_SIZE, null);
      if (typeof height === 'number' && Number.isFinite(height) && height >= 135 && height <= 2400)
        style.setProperty(GALLERY_HEIGHT, `${height}px`);
    }
    this.applyWidth(this.width);
  }
  private applyWidth(width: number): void {
    const next = `${width}px`;
    if (document.documentElement.style.getPropertyValue(this.widthProperty) === next) return;
    document.documentElement.style.setProperty(this.widthProperty, next);
    this.refit();
  }
  destroy(): void {
    if (this.site === 'x' && this.kind === 'image') document.documentElement.style.removeProperty(GALLERY_HEIGHT);
    this.clearPending();
    window.removeEventListener('resize', this.onViewportChange);
    this.coarsePointer?.removeEventListener('change', this.onViewportChange);
    this.cancelDrag?.();
    for (const [root, controls] of this.roots) { controls.remove(); root.removeAttribute(this.attribute); this.unwatch(root); }
    this.roots.clear(); document.documentElement.style.removeProperty(this.widthProperty);
  }
}
