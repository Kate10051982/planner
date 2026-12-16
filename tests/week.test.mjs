import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';

const plannerUrl = new URL('../index.html', import.meta.url).href;
const daySelector = '#week > section';
let browser;

before(async () => {
  const executablePath = process.env.PLANNER_BROWSER;
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : { channel: 'chrome' }),
    timeout: 15_000
  });
});

after(async () => {
  await browser?.close();
});

async function openPlanner(t, options = {}) {
  const { instant, clockTime, ...pageOptions } = options;
  const page = await browser.newPage(pageOptions);
  t.after(() => page.close());

  if (instant) await page.clock.setFixedTime(new Date(instant));
  if (clockTime) await page.clock.install({ time: new Date(clockTime) });
  await page.goto(plannerUrl);
  return page;
}

async function assertWeek(page, expectedDates, today = null) {
  const days = await page.locator(daySelector).evaluateAll(sections => sections.map(section => {
    const date = section.querySelector('.day-header time');
    return {
      date: date.dateTime,
      displayedDay: Number(date.textContent.trim().match(/^\d+/)?.[0]),
      isToday: section.getAttribute('aria-current') === 'date'
    };
  }));

  assert.deepEqual(days, expectedDates.map(date => ({
    date,
    displayedDay: Number(date.slice(-2)),
    isToday: date === today
  })));
}

test('Местная неделя на стыке года и три кнопки навигации', async t => {
  const page = await openPlanner(t, {
    timezoneId: 'Europe/Moscow',
    instant: '2024-12-29T22:30:00Z'
  });
  const current = [
    '2024-12-30', '2024-12-31', '2025-01-01', '2025-01-02',
    '2025-01-03', '2025-01-04', '2025-01-05'
  ];
  const previous = [
    '2024-12-23', '2024-12-24', '2024-12-25', '2024-12-26',
    '2024-12-27', '2024-12-28', '2024-12-29'
  ];
  const next = [
    '2025-01-06', '2025-01-07', '2025-01-08', '2025-01-09',
    '2025-01-10', '2025-01-11', '2025-01-12'
  ];

  await assertWeek(page, current, '2024-12-30');
  const range = await page.locator('#week-range').innerText();
  assert.match(range, /\b2024\b/);
  assert.match(range, /\b2025\b/);

  await page.locator('#previous-week').click();
  await assertWeek(page, previous);
  await page.locator('#next-week').press('Enter');
  await assertWeek(page, current, '2024-12-30');
  await page.locator('#next-week').click();
  await assertWeek(page, next);
  await page.locator('#current-week').click();
  await assertWeek(page, current, '2024-12-30');
});

test('Неделя включает 29 февраля и дни следующего месяца', async t => {
  const page = await openPlanner(t, {
    timezoneId: 'America/New_York',
    instant: '2024-03-01T01:00:00Z'
  });

  await assertWeek(page, [
    '2024-02-26', '2024-02-27', '2024-02-28', '2024-02-29',
    '2024-03-01', '2024-03-02', '2024-03-03'
  ], '2024-02-29');
});

test('После полуночи метка переходит на новый день без потери фокуса', async t => {
  const page = await openPlanner(t, {
    timezoneId: 'Europe/Moscow',
    clockTime: '2025-01-11T20:59:00Z'
  });
  const currentDay = page.locator('#week [aria-current="date"]');
  assert.equal(await currentDay.locator('time').getAttribute('datetime'), '2025-01-11');
  const add = page.locator('#add-2025-01-11:enabled');
  await add.focus();

  await page.clock.fastForward(61_000);

  assert.equal(await currentDay.locator('time').getAttribute('datetime'), '2025-01-12');
  assert.equal(await page.locator('#week .today-label:visible').count(), 1);
  assert.ok(await add.evaluate(button => document.activeElement === button));
});

test('После возврата во вкладку метка обновляется, а открытая неделя сохраняется', async t => {
  const page = await openPlanner(t, {
    timezoneId: 'Europe/Moscow',
    instant: '2025-01-12T20:59:00Z'
  });
  const dates = page.locator('#week .day-date');
  const currentDay = page.locator('#week [aria-current="date"]');
  assert.equal(await currentDay.locator('time').getAttribute('datetime'), '2025-01-12');

  await page.clock.setFixedTime(new Date('2025-01-12T21:01:00Z'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

  assert.equal(await dates.first().getAttribute('datetime'), '2025-01-06');
  assert.equal(await currentDay.count(), 0);
  assert.equal(await page.locator('#week .today-label:visible').count(), 0);
  await page.locator('#current-week').click();
  assert.equal(await currentDay.locator('time').getAttribute('datetime'), '2025-01-13');
});

for (const { width, isMobile } of [
  { width: 1440, isMobile: false },
  { width: 320, isMobile: true }
]) {
  test(`Семь дней без горизонтальной прокрутки при ширине ${width} px`, async t => {
    const page = await openPlanner(t, { viewport: { width, height: 900 }, isMobile, hasTouch: isMobile });
    const { cards, pageWidth, scrollWidth } = await page.evaluate(selector => ({
      cards: [...document.querySelectorAll(selector)].map(card => card.getBoundingClientRect().toJSON()),
      pageWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth
    }), daySelector);

    assert.equal(cards.length, 7);
    assert.equal(scrollWidth, pageWidth);
    if (isMobile) assert.equal(pageWidth, width);
    for (const card of cards) {
      assert.ok(card.width > 0 && card.height > 0);
      assert.ok(card.left >= 0 && card.right <= pageWidth);
    }
    for (const [index, card] of cards.slice(1).entries()) {
      const previous = cards[index];
      if (isMobile) {
        assert.equal(card.left, previous.left);
        assert.ok(card.top >= previous.bottom);
      } else {
        assert.equal(card.top, previous.top);
        assert.ok(card.left >= previous.right);
      }
    }
  });
}
