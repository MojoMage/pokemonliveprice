// End-to-end tests of the whole app in a phone-sized Chrome. Outside services (prices,
// card pictures) are replaced with stand-ins so these run anywhere, including offline.
// The "camera" is a video of a card drawn from its stored fingerprint.
import { test, expect } from '@playwright/test';
import { openApp, pickPhotoOf, deckState } from './helpers.js';
import { CAMERA_CARD, CARD_RECT } from './fake-camera.js';

const badge = (page) => page.locator('#tab-count');

test.describe('first visit', () => {
  test('start screen says what the app does and gets ready', async ({ page }) => {
    await openApp(page);
    await expect(page.getByRole('heading', { name: 'What are your cards worth?' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start scanning' })).toBeEnabled();
    await expect(page.locator('#start-status')).toContainText(/Ready\. Tagg knows [\d,]+ cards/);
    await expect(badge(page)).toBeHidden();
  });

  test('help explains shop price versus sell price with the real percentages', async ({ page }) => {
    await openApp(page);
    await page.getByRole('button', { name: 'How prices work' }).click();
    const help = page.locator('#sheet-help');
    await expect(help).toBeVisible();
    await expect(help).toContainText('Shop price');
    await expect(help).toContainText('Sell price');
    await expect(help.locator('#help-rates li')).toHaveCount(5);
    await expect(help.locator('#help-rates')).toContainText('about 50%');
    await page.keyboard.press('Escape');
    await expect(help).toBeHidden();
  });
});

test.describe('scanning with the camera', () => {
  test('a card held in the frame is recognised, priced and added to the deck - once', async ({ page }) => {
    const priceCalls = await openApp(page);
    await page.getByRole('button', { name: 'Start scanning' }).click();
    await expect(page.locator('#start')).toBeHidden();

    // The test video really does put the card inside the on-screen guide.
    const guide = await page.evaluate(() => window.__pricedex.guideRect());
    expect(guide.videoWidth).toBe(640);
    const hint = `the guide frame moved (now ${JSON.stringify(guide)}): update CARD_RECT in tests/e2e/fake-camera.js`;
    expect(Math.abs(guide.x - CARD_RECT.x), hint).toBeLessThan(12);
    expect(Math.abs(guide.y - CARD_RECT.y), hint).toBeLessThan(12);
    expect(Math.abs(guide.w - CARD_RECT.w), hint).toBeLessThan(12);

    // No button pressed: auto-scan notices the card on its own.
    await expect.poll(async () => (await deckState(page)).items.length, { timeout: 30_000 }).toBe(1);
    const state = await deckState(page);
    expect(state.items[0]).toMatchObject({ id: CAMERA_CARD, qty: 1, market: 8.72, variant: 'holofoil' });
    expect(priceCalls).toContain(CAMERA_CARD);

    await expect(page.locator('#last-name')).toHaveText('Charizard ex');
    await expect(page.locator('#last-sell')).toHaveText('$4.36'); // 50% of $8.72
    await expect(page.locator('#last-shop')).toHaveText('shop price $8.72');
    await expect(badge(page)).toHaveText('1');
    await expect(page.locator('#tab-total')).toHaveText('$4.36');

    // The card is still lying there: it must not be counted again and again.
    await page.waitForTimeout(9000);
    expect((await deckState(page)).totals.count).toBe(1);
    await expect(page.locator('#hint')).toContainText('Same card again');

    // Tapping Scan on purpose adds a second copy; Undo takes it back.
    await page.getByRole('button', { name: 'Scan this card' }).click();
    await expect.poll(async () => (await deckState(page)).totals.count).toBe(2);
    await expect(page.locator('#last-sub')).toContainText('×2');
    await page.getByRole('button', { name: 'Undo' }).click();
    expect((await deckState(page)).totals.count).toBe(1);
  });

  test('auto-scan can be switched off', async ({ page }) => {
    await openApp(page);
    await page.getByRole('button', { name: 'Start scanning' }).click();
    await expect.poll(async () => (await deckState(page)).totals.count, { timeout: 30_000 }).toBe(1);
    await page.locator('#btn-auto').click();
    await expect(page.locator('#auto-label')).toHaveText('Auto off');
    // The setting sticks: after a reload nothing is scanned until Scan is tapped.
    await page.evaluate(() => window.__pricedex.deck.clear());
    await page.reload();
    await expect.poll(() => page.evaluate(() => window.__pricedex?.ready), { timeout: 60_000 }).toBe(true);
    await expect(page.locator('#auto-label')).toHaveText('Auto off');
    await page.getByRole('button', { name: 'Start scanning' }).click();
    await page.waitForTimeout(5000);
    expect((await deckState(page)).totals.count).toBe(0);
    await page.getByRole('button', { name: 'Scan this card' }).click();
    await expect.poll(async () => (await deckState(page)).totals.count).toBe(1);
  });
});

test.describe('scanning from a photo', () => {
  test('finds the card anywhere in the photo and offers its versions', async ({ page }) => {
    await openApp(page);
    await pickPhotoOf(page, 'swsh3-136');
    await expect.poll(async () => (await deckState(page)).items[0]?.id, { timeout: 30_000 }).toBe('swsh3-136');
    await expect(page.locator('#last-name')).toHaveText('Furret');
    await expect(page.locator('#last-sell')).toHaveText('$0.01'); // a 24-cent card is bulk
    const chips = page.locator('#last-variants .chip');
    await expect(chips).toHaveCount(2);
    await chips.filter({ hasText: 'Reverse holo' }).click();
    const state = await deckState(page);
    expect(state.items[0]).toMatchObject({ variant: 'reverse-holofoil', market: 0.39 });
    await expect(page.locator('#last-sell')).toHaveText('$0.04');
  });

  test('the same picture printed in two sets: asks which one instead of guessing', async ({ page }) => {
    await openApp(page);
    await pickPhotoOf(page, 'sv02-185'); // Iono: Paldea Evolved and Paldean Fates share the artwork
    const picker = page.locator('#sheet-pick');
    await expect(picker).toBeVisible({ timeout: 40_000 });
    await expect(picker).toContainText('more than one set');
    await expect(picker.locator('.pick')).toHaveCount(2);
    expect((await deckState(page)).totals.count).toBe(0);
    await picker.locator('.pick', { hasText: 'Paldean Fates' }).click();
    await expect.poll(async () => (await deckState(page)).items[0]?.id).toBe('sv04.5-080');
  });

  test('price service unreachable: the card is still added and clearly marked', async ({ page }) => {
    await openApp(page, { pricesDown: true });
    await pickPhotoOf(page, CAMERA_CARD);
    await expect.poll(async () => (await deckState(page)).items.length, { timeout: 30_000 }).toBe(1);
    await expect(page.locator('#last-sell')).toHaveText('No price');
    await expect(page.locator('#hint')).toContainText('price did not load');
    const state = await deckState(page);
    expect(state.totals).toMatchObject({ count: 1, unpriced: 1, market: 0, sell: 0 });
  });
});

test.describe('finding a card by name', () => {
  test('name + number finds the exact card; the tag shows both prices and where they come from', async ({ page }) => {
    await openApp(page);
    await page.getByRole('button', { name: 'Type a card name' }).click();
    await page.locator('#q').fill('charizard 125');
    const first = page.locator('#results .result').first();
    await expect(first).toContainText('Charizard ex');
    await expect(first).toContainText('Obsidian Flames #125/197');
    await first.click();
    const sheet = page.locator('#sheet-card');
    await expect(sheet.locator('#card-sell')).toHaveText('$17.33'); // 55% of $31.50
    await expect(sheet.locator('#card-market')).toHaveText('$31.50');
    await expect(sheet.locator('#price-tag')).toHaveClass(/is-hit/);
    await sheet.locator('summary').click();
    await expect(sheet.locator('#card-sources a', { hasText: 'TCGplayer' })).toHaveAttribute('href', 'https://www.tcgplayer.com/product/4242');
    await expect(sheet.locator('#card-sources a', { hasText: 'sold' }).first()).toHaveAttribute('href', /ebay\.com\/sch.*LH_Sold=1/);
    await expect(sheet.locator('#card-sources')).toContainText('Selling it on eBay yourself');
    // A worn card is worth less.
    await sheet.getByRole('radio', { name: 'Played a lot' }).click();
    await expect(sheet.locator('#card-market')).toHaveText('$22.05');
    await expect(sheet.locator('#card-sell')).toHaveText('$12.13');
    await sheet.getByRole('button', { name: 'Add to my deck' }).click();
    await expect(sheet).toBeHidden();
    expect((await deckState(page)).items[0]).toMatchObject({ id: 'sv03-125', condition: 'mp', market: 31.5 });
  });

  test('a name nobody has gives a helpful message', async ({ page }) => {
    await openApp(page);
    await page.getByRole('button', { name: 'Type a card name' }).click();
    await page.locator('#q').fill('zzzzqqq');
    await expect(page.locator('#search-status')).toContainText('No card called');
    await expect(page.locator('#results .result')).toHaveCount(0);
  });
});

test.describe('my deck', () => {
  async function addBySearch(page, query, expected) {
    await page.locator('.tab[data-go=search]').click();
    await page.locator('#q').fill(query);
    await expect(page.locator('#results .result').first()).toContainText(expected);
    await page.locator('#results .result').first().click();
    await page.getByRole('button', { name: 'Add to my deck' }).click();
    await expect(page.locator('#sheet-card')).toBeHidden();
  }

  test('lists every card with its prices and keeps a running total', async ({ page }) => {
    await openApp(page);
    await addBySearch(page, 'charizard ex 006/165', '151 #006/165');
    await addBySearch(page, 'furret 136', 'Darkness Ablaze #136/189');
    await addBySearch(page, 'charizard 4/102', 'Base Set #4/102');
    await page.locator('#tab-deck').click();
    await expect(page.locator('#deck-list .row')).toHaveCount(3);
    await expect(page.locator('#total-count')).toHaveText('3 cards');
    await expect(page.locator('#total-market')).toHaveText('$1,000'); // 8.72 + 0.24 + 991.32 = 1000.28
    await expect(page.locator('#total-sell')).toHaveText('$599.16'); // 4.36 + 0.01 + 594.79
    const furret = page.locator('#deck-list .row', { hasText: 'Furret' });
    await expect(furret.locator('.row-sell')).toHaveText('$0.01');
    await expect(furret.locator('.row-shop')).toHaveText('shop $0.24');

    // The US and European prices for the old Charizard are far apart: the card page says so.
    await page.locator('#deck-list .row', { hasText: 'Base Set' }).locator('[data-open]').click();
    await expect(page.locator('#card-why')).toContainText('double-check before you sell');
    await page.locator('#sheet-card [data-close]').click();

    // Two more Furrets.
    await furret.getByRole('button', { name: /One more/ }).click();
    await furret.getByRole('button', { name: /One more/ }).click();
    await expect(page.locator('#total-count')).toHaveText('5 cards');
    await expect(furret.locator('.row-shop')).toHaveText('shop $0.72');
    await expect(page.locator('#total-sell')).toHaveText('$599.18');

    // Still there after closing and reopening the app.
    await page.reload();
    await expect.poll(() => page.evaluate(() => window.__pricedex?.deck.totals().count)).toBe(5);
    await expect(page.locator('#start-status')).toContainText('5 cards in your deck');

    // Open a card from the deck, change how many, remove another.
    await page.locator('#tab-deck').click();
    await page.locator('#deck-list .row', { hasText: 'Furret' }).locator('[data-open]').click();
    const sheet = page.locator('#sheet-card');
    await expect(sheet.locator('#qty')).toHaveText('3');
    await sheet.locator('#qty-minus').click();
    await expect(sheet.locator('#qty')).toHaveText('2');
    await expect(sheet.locator('#card-variants .chip')).toHaveCount(2); // versions load when opened
    await sheet.getByRole('button', { name: 'Remove from deck' }).click();
    await expect(page.locator('#deck-list .row')).toHaveCount(2);

    // Emptying the deck asks first.
    await page.getByRole('button', { name: 'Empty my deck' }).click();
    await page.getByRole('button', { name: 'Keep my deck' }).click();
    await expect(page.locator('#deck-list .row')).toHaveCount(2);
    await page.getByRole('button', { name: 'Empty my deck' }).click();
    await page.getByRole('button', { name: 'Empty it' }).click();
    await expect(page.locator('#deck-empty')).toBeVisible();
    await expect(page.locator('#total-sell')).toHaveText('$0.00');
    await expect(badge(page)).toBeHidden();
  });

  test('"Update prices" re-checks every card', async ({ page }) => {
    const calls = await openApp(page);
    await addBySearch(page, 'furret 136', 'Darkness Ablaze #136/189');
    await addBySearch(page, 'charizard ex 006/165', '151 #006/165');
    await page.locator('#tab-deck').click();
    const before = calls.length;
    await page.getByRole('button', { name: 'Update prices' }).click();
    await expect(page.locator('#toast')).toContainText('All prices are fresh');
    expect(calls.length - before).toBe(2);
  });
});

test.describe('fits real phones', () => {
  for (const size of [{ width: 320, height: 568 }, { width: 360, height: 640 }, { width: 430, height: 932 }]) {
    test(`${size.width}x${size.height}: nothing spills sideways and buttons are finger-sized`, async ({ page }) => {
      await page.setViewportSize(size);
      await openApp(page);
      await page.getByRole('button', { name: 'Start scanning' }).click();
      await expect(page.locator('#start')).toBeHidden();
      const guide = await page.locator('#guide').boundingBox();
      expect(guide.height, 'guide frame is big enough to aim with').toBeGreaterThan(200);
      expect(Math.abs(guide.width / guide.height - 63 / 88)).toBeLessThan(0.02);
      expect(guide.x).toBeGreaterThanOrEqual(0);
      expect(guide.x + guide.width).toBeLessThanOrEqual(size.width);
      await pickPhotoOf(page, 'swsh3-136', { input: '#file' }); // fills the price tag (with its version chips)
      await expect.poll(async () => (await deckState(page)).totals.count, { timeout: 30_000 }).toBeGreaterThan(0);
      await expect(page.locator('#last-variants .chip')).toHaveCount(2);
      for (const screen of ['scan', 'deck', 'search']) {
        await page.locator(`.tab[data-go=${screen}]`).click();
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `${screen} screen scrolls sideways`).toBeLessThanOrEqual(0);
      }
      await page.locator('.tab[data-go=scan]').click();
      for (const sel of ['#btn-scan', '#btn-photo', '#btn-auto', '#btn-help', '.tab[data-go=deck]', '#last-undo']) {
        const box = await page.locator(sel).boundingBox();
        expect(box, sel).not.toBeNull();
        expect(Math.min(box.width, box.height), `${sel} is too small to tap`).toBeGreaterThanOrEqual(38);
        expect(box.x + box.width, `${sel} is cut off`).toBeLessThanOrEqual(size.width + 0.5);
        expect(box.y + box.height, `${sel} is below the screen`).toBeLessThanOrEqual(size.height + 0.5);
      }
    });
  }
});
