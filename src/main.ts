import { mountFontStyles } from './fonts';
import { isXSite, loadSettings, saveSettings, loadTranslationOnly, saveTranslationOnly } from './settings';
import { RedditRuntime } from './runtime';
import { TranslationCache, TranslationService } from './translation/service';
import { mountControls } from './ui';
import { XLayout } from './x-layout';
import { XSearch } from './x-search';
import { XInterface } from './x-interface';
import { RedditMediaResize } from './reddit-media-resize';
import { RedditAds } from './reddit-ads';

function boot(): void {
  if (document.querySelector('[data-ft-owned="style"]')) return;
  const style = document.createElement('style'); style.dataset.ftOwned = 'style'; style.textContent = __FT_CSS__; document.head.append(style);
  let settings = loadSettings();
  const xUI = isXSite() ? new XInterface() : undefined;
  xUI?.update(settings.xTranslateUI);
  const fonts = mountFontStyles(settings.fonts);
  const layout = new XLayout(settings, collapsed => { settings = { ...settings, xCollapseSidebar: collapsed }; saveSettings(settings); });
  const search = new XSearch();
  const redditMedia = new RedditMediaResize();
  const redditAds = new RedditAds();
  const cache = new TranslationCache();
  let runtime: RedditRuntime | undefined;
  const restart = (): void => {
    runtime?.destroy(); runtime = undefined;
    if (settings.enabled) runtime = new RedditRuntime(settings, new TranslationService(settings, cache));
  };
  const removeControls = mountControls(() => ({ ...settings, translationOnly: loadTranslationOnly() }), next => {
    const styleOnly = JSON.stringify({ ...settings, fonts: next.fonts, translationTheme: next.translationTheme, xCollapseSidebar: next.xCollapseSidebar, xHideFloatingIcons: next.xHideFloatingIcons, xHideRightSidebar: next.xHideRightSidebar, xHideAds: next.xHideAds, xTranslateUI: next.xTranslateUI }) === JSON.stringify(next);
    settings = next; saveTranslationOnly(next.translationOnly); saveSettings(next);
    layout.update(next); xUI?.update(next.xTranslateUI); fonts.update(next.fonts);
    if (styleOnly && runtime) runtime.setTranslationTheme(next.translationTheme); else restart();
  }, () => cache.clear(), (baseUrl, apiKey) => {
    const next = { ...settings, ai: { ...settings.ai, baseUrl, apiKey } };
    saveSettings(next); settings = next;
  }, kind => layout.mediaSize(kind));
  restart();
  window.addEventListener('pagehide', event => {
    cache.flush();
    if (event.persisted) return;
    runtime?.destroy(); runtime = undefined;
    search.destroy(); layout.destroy(); xUI?.update(false); redditMedia.destroy(); redditAds.destroy(); removeControls(); fonts.destroy(); style.remove();
  });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
