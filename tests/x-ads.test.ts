// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { XAds, isXAd } from '../src/x-ads';
afterEach(() => document.body.replaceChildren());
const post = (label: string, body: string): string => `<article data-testid="tweet"><header><div data-testid="User-Name">Author</div><span>${label}</span><button data-testid="caret">More</button></header><div data-testid="tweetText">${body}</div></article>`;
it('recognizes a header ad label but not ordinary text or video tracking', () => {
  document.body.innerHTML = post('广告', 'Sponsored post') + post('', '<span>广告</span><div data-testid="placementTracking">Video</div>') + post('Ad', 'Another sponsor');
  expect([...document.querySelectorAll('article')].map(isXAd)).toEqual([true, false, true]);
  document.body.innerHTML = post('', 'Normal post').replace('Author', '<span>Ad</span>');
  const namedAd = document.querySelector('article'); if (!namedAd) throw new Error('Missing post');
  expect(isXAd(namedAd)).toBe(false);
});
it('checks the actual X Web ad marker or attachment and collapses only its navigation row', () => {
  const row = (content: string): string => `<li><div data-navigation-stop aria-labelledby="p-promoted p-time"><article>${content}</article></div></li>`;
  const card = (content: string): string => `<div id="p-attachments">${content}</div>`;
  const paid = '<a href="https://example.com/?twclid=123">Details</a>';
  document.body.innerHTML = `<main class="max-w-(--x-main-column-width)"><ul>${[
    '<a id="a-promoted">Ad</a>', card('<div>Ad from example.com</div>'), card(paid),
    '<div lang="en" dir="auto" class="whitespace-pre-wrap">Ad from example.com</div>',
    '<article><a id="b-promoted">Ad</a></article>',
    '<a id="p-time" href="/a/status/1">Yesterday</a>' + card(paid),
    card('<a href="https://example.com/?tag=twclid=1">Details</a>'),
    card('<span>来自 example.com</span>'),
  ].map(row).join('')}</ul></main>`;
  const ads = new XAds(); ads.reconcile(true);
  const rows = [...document.querySelectorAll('[data-navigation-stop]')];
  expect(rows.map(item => item.hasAttribute('data-ft-x-ad'))).toEqual([true, true, true, false, false, false, false, false]);
  rows[0]?.replaceChildren(document.createElement('article')); ads.reconcile(true);
  expect(document.querySelectorAll('[data-ft-x-ad]')).toHaveLength(2);
  ads.reconcile(false);
  expect(document.querySelector('[data-ft-x-ad]')).toBeNull();
});

it('recognizes a promoted header or tracked carousel without matching a name, quote or ordinary link', () => {
  const header = (name: string, label: string) => `<div><div class="x-middot-group"><a>${name}</a></div>
    <div><a>${label}</a><button aria-haspopup="menu">More</button></div></div>`;
  const card = '<div class="group/slides"><a href="https://example.com/product?twclid=123&utm_content=carousel">Product</a></div>';
  const time = '<a id="p-time" href="/a/status/1">Yesterday</a>';
  const cases = [
    header('Shop', '广告') + card, header('Shop', 'Ad'), card,
    '<article>' + time + '</article>' + card,
    header('Ad', ''), '<article>' + header('Shop', '广告') + card + '</article>',
    time + card, '<div dir="auto" lang="en" class="whitespace-pre-wrap">' + card + '</div>',
    card.replace('?twclid=', '?tag=twclid='),
  ];
  document.body.innerHTML = cases.map(body => `<div data-navigation-stop><article>${body}</article></div>`).join('');
  expect([...document.querySelectorAll('[data-navigation-stop] > article')].map(isXAd))
    .toEqual([true, true, true, true, false, false, false, false, false]);
});

it('hides only the ad cell and restores it when the virtualized cell is reused or disabled', () => {
  document.body.innerHTML = `<div data-testid="primaryColumn"><div data-testid="cellInnerDiv">${post('广告', 'Paid')}</div><div data-testid="cellInnerDiv">${post('', 'Normal')}</div></div>`;
  const ads = new XAds(); ads.reconcile(true);
  expect(document.querySelectorAll('[data-ft-x-ad]')).toHaveLength(1);
  const cell = document.querySelector('[data-ft-x-ad]'); if (!cell) throw new Error('Missing ad');
  cell.innerHTML = post('', 'Reused organic post'); ads.reconcile(true);
  expect(cell.hasAttribute('data-ft-x-ad')).toBe(false);
  cell.innerHTML = post('Ad', 'Paid'); ads.reconcile(true); ads.reconcile(false);
  expect(cell.hasAttribute('data-ft-x-ad')).toBe(false); expect(cell.textContent).toContain('Paid');
});
