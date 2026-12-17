import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';

const plannerUrl = new URL('../index.html', import.meta.url).href;
const storageKey = 'weekly-planner-tasks-v1';
const firstDay = '#add-2025-01-06';
const lastDay = '#add-2025-01-12';
const dialog = '#task-dialog';
const confirm = '#dialog-confirm';
const cancel = '#dialog-cancel';
const oldTask = { id: 'old', date: '2025-01-06', title: 'Старая задача', note: '', done: false };
const testDate = new Date('2025-01-06T12:00:00Z');
const executablePath = process.env.PLANNER_BROWSER;
const launchOptions = {
  ...(executablePath ? { executablePath } : { channel: 'chrome' }),
  headless: process.env.PLANNER_HEADED !== '1',
  timeout: 25_000
};
let browser;

before(async () => {
  browser = await chromium.launch(launchOptions);
});

after(async () => {
  await browser?.close();
});

async function openPlanner(t, { context, fault, stored } = {}) {
  if (!context) {
    context = await browser.newContext({ timezoneId: 'Europe/Moscow' });
    t.after(() => context.close());
    await context.clock.setFixedTime(testDate);
  }
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  if (fault || stored) {
    await page.addInitScript(({ fault, stored, storageKey }) => {
      // Reopening the page restores the real APIs and leaves stored data in place.
      if (sessionStorage.getItem('task-test-initialized')) return;
      sessionStorage.setItem('task-test-initialized', '1');
      if (stored) localStorage.setItem(storageKey, stored);
      if (fault === 'read') {
        Storage.prototype.getItem = () => { throw new DOMException('Blocked', 'SecurityError'); };
      }
      if (fault === 'write') {
        Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError'); };
      }
      if (fault === 'lock') Object.defineProperty(navigator, 'locks', { value: undefined });
      if (fault === 'lock-rejected') {
        navigator.locks.request = () => Promise.reject(new DOMException('Lock request failed', 'AbortError'));
      }
    }, { fault, stored, storageKey });
  }
  await page.goto(plannerUrl);
  return page;
}

async function addTask(page, { title, note, time, day = firstDay }) {
  await page.locator(day).click();
  await page.locator('#task-title').fill(title);
  if (note !== undefined) await page.locator('#task-note').fill(note);
  if (time !== undefined) await selectTime(page, time);
  await page.locator(confirm).click();
  await page.locator(dialog).waitFor({ state: 'hidden' });
}

async function selectTime(page, time) {
  const [hour, minute] = time.split(':');
  await page.locator('#task-fields').getByLabel('Часы').selectOption(hour);
  if (hour && hour !== '24') await page.locator('#task-fields').getByLabel('Минуты').selectOption(minute);
}

function readCards(scope) {
  return scope.locator('.task-card').evaluateAll(cards => cards.map(card => ({
    date: card.querySelector('.task-origin')?.dateTime ?? card.closest('.day').querySelector('.day-date').dateTime,
    title: card.querySelector('.task-title').textContent,
    note: card.querySelector('.task-note')?.textContent ?? '',
    time: card.querySelector('.task-time')?.textContent ?? '',
    done: card.querySelector('input[type="checkbox"]').checked
  })));
}

const card = (title, { note = '', time = '', done = false, date = '2025-01-06' } = {}) =>
  ({ date, title, note, time, done });

test('Создание задач, проверка названия и отмена формы', async t => {
  const page = await openPlanner(t);
  await page.locator(firstDay).click();
  assert.equal(await page.locator('.add-task:enabled').count(), 7);
  for (const title of ['', '   ']) {
    await page.locator('#task-title').fill(title);
    await page.locator(confirm).click();
    assert.ok(await page.locator(dialog).isVisible());
    assert.ok(await page.locator('#dialog-error').isVisible());
    assert.deepEqual(await readCards(page), []);
  }
  await page.locator('#task-title').fill('Черновик');
  await page.locator(cancel).click();
  assert.deepEqual(await readCards(page), []);

  const title = '<b>Встреча</b>';
  const note = '<i>Адрес</i>\nВторой подъезд';
  await addTask(page, { title, note, time: '09:30' });
  await addTask(page, { title: 'Выходные', day: lastDay });
  await page.reload();
  await page.locator(`${firstDay}:enabled`).waitFor();
  assert.deepEqual(await readCards(page), [card(title, { note, time: '09:30' }),
    card('Выходные', { date: '2025-01-12' })]);
});

test('Редактирование и отметка сохраняют порядок, удаление требует подтверждения', async t => {
  const page = await openPlanner(t, { stored: JSON.stringify([oldTask]) });
  const second = card('Вторая задача');
  await addTask(page, { title: second.title });
  const edit = page.locator('#edit-old');
  await edit.click();
  assert.equal(await page.locator('#task-fields').getByLabel('Часы').inputValue(), '');
  await page.locator('#task-title').fill('Отменённое изменение');
  await page.locator(cancel).click();
  assert.deepEqual(await readCards(page), [card(oldTask.title), second]);

  await edit.click();
  await page.locator('#task-title').fill('Обновлена');
  await page.locator('#task-note').fill('Новая заметка');
  await selectTime(page, '18:05');
  await page.locator(confirm).click();
  const updated = card('Обновлена', { note: 'Новая заметка', time: '18:05' });
  const checkbox = page.locator('#check-old');
  await checkbox.check();
  await page.reload();
  await page.locator(`${firstDay}:enabled`).waitFor();
  assert.deepEqual(await readCards(page), [{ ...updated, done: true }, second]);
  await checkbox.uncheck();
  await edit.click();
  await selectTime(page, '');
  await page.locator(confirm).click();
  await page.reload();
  await page.locator(`${firstDay}:enabled`).waitFor();
  assert.deepEqual(await readCards(page), [{ ...updated, time: '' }, second]);

  const remove = page.locator('.task-card').first().getByRole('button', { name: /Удалить/ });
  await remove.click();
  assert.ok((await page.locator('#dialog-context').innerText()).includes(updated.title));
  await page.locator(cancel).click();
  assert.equal((await readCards(page)).length, 2);
  await remove.click();
  await page.locator(confirm).click();
  await page.reload();
  await page.locator(`${firstDay}:enabled`).waitFor();
  assert.deepEqual(await readCards(page), [second]);
});

test('Время выбирается из списков от 00:00 до 24:00 и сохраняется', async t => {
  const page = await openPlanner(t);
  await addTask(page, { title: 'Начало дня', time: '00:00' });
  await page.locator(firstDay).click();
  await page.locator('#task-title').fill('Конец дня');
  await selectTime(page, '23:59');
  await page.locator('#task-fields').getByLabel('Часы').selectOption('24');
  assert.ok(await page.locator('#task-fields').getByLabel('Минуты').isDisabled());
  assert.equal(await page.locator('#task-fields').getByLabel('Минуты').inputValue(), '00');
  await page.locator(confirm).click();
  await page.reload();
  await page.locator(`${firstDay}:enabled`).waitFor();
  assert.deepEqual(await readCards(page), [
    card('Начало дня', { time: '00:00' }),
    card('Конец дня', { time: '24:00' })
  ]);
  await page.getByRole('button', { name: /Изменить.*Конец дня/ }).click();
  assert.equal(await page.locator('#task-fields').getByLabel('Часы').inputValue(), '24');
});

for (const { fault, stored, label } of [
  { fault: 'read', stored: JSON.stringify([oldTask]), label: 'Отказ чтения' },
  { stored: JSON.stringify([{ ...oldTask, done: 'нет' }]), label: 'Повреждённые данные' },
  { fault: 'lock', stored: JSON.stringify([oldTask]), label: 'Браузер без поддержки блокировки' },
  { fault: 'lock-rejected', stored: JSON.stringify([oldTask]), label: 'Ошибка запроса блокировки' }
]) {
  test(`${label}: редактирование доступно только после восстановления`, async t => {
    const page = await openPlanner(t, { fault, stored });
    if (fault?.startsWith('lock')) {
      await page.locator('.task-card').waitFor();
      assert.deepEqual(await readCards(page), [card(oldTask.title)]);
    }
    await page.locator('#storage-status').waitFor();
    assert.equal(await page.locator('.add-task:disabled').count(), 7);
    assert.equal(await page.locator('.task-actions button, .task-card input:enabled').count(), 0);
    assert.equal(await page.evaluate(key => localStorage[key], storageKey), stored);
    if (!fault) {
      await page.evaluate(({ key, stored }) => localStorage.setItem(key, stored),
        { key: storageKey, stored: JSON.stringify([oldTask]) });
    }
    await page.reload();
    await addTask(page, { title: 'После восстановления' });
    assert.deepEqual(await readCards(page), [card(oldTask.title), card('После восстановления')]);
  });
}

test('Ошибка записи сохраняет прежние задачи и отметки', async t => {
  const stored = JSON.stringify([oldTask]);
  const page = await openPlanner(t, { fault: 'write', stored });
  await page.locator(firstDay).click();
  await page.locator('#task-title').fill('Не сохранена');
  await page.locator(confirm).click();
  assert.ok(await page.locator('#dialog-error').isVisible());
  await page.locator(cancel).click();
  await page.locator('#check-old').click();
  assert.ok(await page.locator('#save-error').isVisible());
  assert.deepEqual(await readCards(page), [card(oldTask.title)]);
  assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), stored);
  await page.reload();
  await page.locator('#check-old').check();
  assert.deepEqual(await readCards(page), [card(oldTask.title, { done: true })]);
});

test('Две вкладки не пишут одновременно, вторая подхватывает последнюю запись', async t => {
  const context = await browser.newContext({ timezoneId: 'Europe/Moscow' });
  t.after(() => context.close());
  await context.clock.setFixedTime(testDate);
  const first = await openPlanner(t, { context });
  await addTask(first, { title: 'Первая запись' });
  const second = await openPlanner(t, { context });
  await second.locator('.task-card').waitFor();
  assert.deepEqual(await readCards(second), [card('Первая запись')]);
  assert.equal(await second.locator('.add-task:enabled, .task-card input:enabled, .task-actions button').count(), 0);
  await addTask(first, { title: 'Последняя запись' });
  await first.close();

  await second.reload();
  await addTask(second, { title: 'Запись во второй вкладке' });
  assert.deepEqual(await readCards(second), [card('Первая запись'), card('Последняя запись'),
    card('Запись во второй вкладке')]);
});

test('Перенос сохраняет данные задачи и добавляет её в конец дня', async t => {
  const page = await openPlanner(t);
  const remaining = card('Остаётся на понедельник');
  const moved = card('Встреча', { time: '10:15', note: 'В офисе', done: true });
  const nearby = card('Задача среды', { date: '2025-01-08' });
  const distant = card('Задача будущей недели', { date: '2025-01-15' });
  await addTask(page, remaining);
  await addTask(page, moved);
  await page.locator('.task-card').filter({ hasText: moved.title }).getByRole('checkbox').check();
  await addTask(page, { ...nearby, day: '#add-2025-01-08' });
  await page.locator('#next-week').click();
  await addTask(page, { ...distant, day: '#add-2025-01-15' });
  await page.locator('#current-week').click();

  const move = page.locator('.task-card').filter({ hasText: moved.title }).getByRole('button', { name: /Перенести/ });
  const date = page.getByLabel('Новая дата');
  await move.click();
  assert.equal(await date.inputValue(), moved.date);
  await date.fill(nearby.date);
  await page.locator(confirm).click();
  assert.deepEqual(await readCards(page), [remaining, nearby, { ...moved, date: nearby.date }]);

  await move.click();
  await date.fill(distant.date);
  await page.locator(confirm).click();
  const expected = [distant, { ...moved, date: distant.date }];
  assert.deepEqual(await readCards(page), expected);
  await page.reload();
  await page.locator(`${firstDay}:enabled`).waitFor();
  assert.deepEqual(await readCards(page), [remaining, nearby]);
  await page.locator('#next-week').click();
  assert.deepEqual(await readCards(page), expected);
});

test('Время можно выбрать при переносе, изменить на той же дате и убрать', async t => {
  const page = await openPlanner(t);
  await addTask(page, { title: 'Первая', time: '09:15', note: 'Заметка' });
  await addTask(page, { title: 'Вторая' });
  const move = page.getByRole('button', { name: /Перенести.*Первая/ });
  const hour = page.locator('#move-hour');
  const minute = page.locator('#move-minute');
  const date = page.getByLabel('Новая дата');
  await move.click();
  assert.equal(await hour.inputValue(), '09');
  assert.equal(await minute.inputValue(), '15');
  await hour.selectOption('11');
  await minute.selectOption('45');
  await page.locator(cancel).click();
  assert.deepEqual(await readCards(page), [card('Первая', { time: '09:15', note: 'Заметка' }), card('Вторая')]);
  await move.click();
  await hour.selectOption('24');
  assert.equal(await minute.inputValue(), '00');
  assert.ok(await minute.isDisabled());
  await page.locator(confirm).click();
  assert.deepEqual(await readCards(page), [card('Первая', { time: '24:00', note: 'Заметка' }), card('Вторая')]);
  await move.click();
  await date.fill('2025-01-08');
  await hour.selectOption('12');
  await minute.selectOption('30');
  await page.locator(confirm).click();
  await page.reload();
  await page.locator(`${firstDay}:enabled`).waitFor();
  assert.deepEqual(await readCards(page), [card('Вторая'), card('Первая', { date: '2025-01-08', time: '12:30', note: 'Заметка' })]);
  await move.click();
  await hour.selectOption('');
  await page.locator(confirm).click();
  assert.deepEqual(await readCards(page), [card('Вторая'), card('Первая', { date: '2025-01-08', note: 'Заметка' })]);
});

test('Пустая и недопустимая даты, отмена и перенос на ту же дату не меняют задачи', async t => {
  const page = await openPlanner(t, { stored: JSON.stringify([oldTask]) });
  await addTask(page, { title: 'Вторая задача' });
  await page.locator('#move-old').click();
  const date = page.getByLabel('Новая дата');
  const expected = await readCards(page);
  for (const invalid of ['', '10000-01-01']) {
    await date.fill(invalid);
    await page.locator(confirm).click();
    assert.ok(await page.locator(dialog).isVisible());
    assert.ok(await page.locator('#dialog-error').isVisible());
    assert.deepEqual(await readCards(page), expected);
  }
  await date.fill('2025-01-15');
  await page.locator(cancel).click();
  assert.deepEqual(await readCards(page), expected);
  await page.locator('#move-old').click();
  await page.locator(confirm).click();
  assert.ok(await page.locator(dialog).isHidden());
  assert.deepEqual(await readCards(page), expected);
});

async function centerOf(locator) {
  const box = await locator.boundingBox();
  assert.ok(box, 'Элемент для жеста должен быть виден');
  return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
}

test('Перетаскивание мышью сохраняет задачу, а отмена и сброс вне дня ничего не меняют', async t => {
  const moved = { ...oldTask, note: 'В офисе', time: '10:15', done: true };
  const neighbor = { ...oldTask, id: 'neighbor', date: '2025-01-08', title: 'Задача среды' };
  const page = await openPlanner(t, { stored: JSON.stringify([moved, neighbor]) });
  const handle = page.locator('.task-card').filter({ hasText: moved.title }).locator('.task-drag-handle');
  const target = page.locator('[aria-labelledby="day-2025-01-08"] .day-header');
  await handle.scrollIntoViewIfNeeded();
  const start = await centerOf(handle);
  const end = await centerOf(target);
  const original = await readCards(page);

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual(await readCards(page), original);

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(4, start.y, { steps: 5 });
  await page.mouse.up();
  assert.deepEqual(await readCards(page), original);

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 5 });
  await page.mouse.up();
  const expected = [original[1], { ...original[0], date: neighbor.date }];
  assert.deepEqual(await readCards(page), expected);
  await page.reload();
  await page.locator(`${firstDay}:enabled`).waitFor();
  assert.deepEqual(await readCards(page), expected);
});

test('На телефоне касание позволяет перетащить задачу на день за пределами экрана', async t => {
  const viewport = { width: 390, height: 670 };
  const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true });
  t.after(() => context.close());
  await context.clock.setFixedTime(testDate);
  const page = await openPlanner(t, { context, stored: JSON.stringify([oldTask]) });
  const handle = page.locator('.task-drag-handle');
  await handle.scrollIntoViewIfNeeded();
  const start = await centerOf(handle);
  const target = page.locator('[aria-labelledby="day-2025-01-10"]');
  assert.ok((await target.boundingBox()).y >= viewport.height);
  const device = await context.newCDPSession(page);
  const touch = (type, point) => device.send('Input.dispatchTouchEvent', {
    type, touchPoints: point ? [point] : []
  });

  await touch('touchStart', start);
  await touch('touchMove', { x: start.x, y: viewport.height - 12 });
  await page.waitForFunction(() => {
    const day = document.querySelector('[aria-labelledby="day-2025-01-10"]').getBoundingClientRect();
    return day.top + day.height / 2 < innerHeight - 100;
  });
  await touch('touchMove', await centerOf(target));
  await touch('touchEnd');
  const expected = [card(oldTask.title, { date: '2025-01-10' })];
  assert.deepEqual(await readCards(page), expected);
  await page.reload();
  await page.locator(`${firstDay}:enabled`).waitFor();
  assert.deepEqual(await readCards(page), expected);
});

test('Невыполненные задачи видны над неделей и доступны для переноса только на сегодня или позже', async t => {
  const context = await browser.newContext({ timezoneId: 'Europe/Moscow', viewport: { width: 1280, height: 1100 } });
  t.after(() => context.close());
  await context.clock.setFixedTime(new Date('2025-01-07T22:30:00Z'));
  const earlier = { ...oldTask, id: 'earlier', date: '2025-01-03', title: 'Прошлая неделя' };
  const complete = { ...oldTask, id: 'complete', title: 'Выполнена раньше', done: true };
  const page = await openPlanner(t, { context, stored: JSON.stringify([oldTask, earlier, complete]) });
  const overdue = page.getByRole('region', { name: 'Невыполненные задачи' });
  const week = page.locator('#week');
  const original = [card(earlier.title, { date: earlier.date }), card(oldTask.title)];
  assert.deepEqual(await readCards(overdue), original);
  assert.deepEqual(await readCards(week), [card(complete.title, { done: true })]);

  await page.locator('#move-earlier').click();
  const date = page.getByLabel('Новая дата');
  assert.equal(await date.inputValue(), '2025-01-08');
  await date.fill('2025-01-07');
  await page.locator(confirm).click();
  assert.ok(await page.locator(dialog).isVisible());
  assert.ok(await page.locator('#dialog-error').isVisible());
  assert.deepEqual(await readCards(overdue), original);
  await date.fill('2025-01-08');
  await page.locator(confirm).click();
  assert.deepEqual(await readCards(overdue), [original[1]]);

  const handle = overdue.locator('.task-drag-handle');
  const start = await centerOf(handle);
  const yesterday = await centerOf(page.locator('#day-2025-01-07'));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(yesterday.x, yesterday.y, { steps: 5 });
  await page.mouse.up();
  assert.ok(await page.locator('#save-error').isVisible());
  assert.deepEqual(await readCards(overdue), [original[1]]);

  const nextStart = await centerOf(handle);
  const future = await centerOf(page.locator('#day-2025-01-10'));
  await page.mouse.move(nextStart.x, nextStart.y);
  await page.mouse.down();
  await page.mouse.move(future.x, future.y, { steps: 5 });
  await page.mouse.up();
  assert.ok(await overdue.isHidden());
  await page.reload();
  await page.locator(`${firstDay}:enabled`).waitFor();
  assert.deepEqual(await readCards(week), [
    card(complete.title, { done: true }),
    card(earlier.title, { date: '2025-01-08' }),
    card(oldTask.title, { date: '2025-01-10' })
  ]);
  await context.clock.setFixedTime(new Date('2025-01-08T22:30:00Z'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.deepEqual(await readCards(overdue), [card(earlier.title, { date: '2025-01-08' })]);
});

async function tabTo(page, target) {
  for (let step = 0; step < 8; step += 1) {
    if (await target.evaluate(node => node === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  assert.fail(`Элемент недоступен клавишей Tab: ${target}`);
}

test('Задачу можно создать и перенести с клавиатуры', async t => {
  const page = await openPlanner(t);
  await page.locator(firstDay).press('Enter');
  const title = page.getByRole('textbox', { name: 'Название' });
  assert.ok(await title.evaluate(input => input === document.activeElement));
  await page.keyboard.type('Keyboard task');
  await tabTo(page, page.locator('#task-fields').getByLabel('Часы'));
  await tabTo(page, page.getByRole('textbox', { name: /Заметка/ }));
  await page.getByRole('button', { name: 'Сохранить' }).press('Enter');
  await page.getByRole('button', { name: /Перенести.*Keyboard task/ }).press('Enter');
  const date = page.getByLabel('Новая дата');
  assert.ok(await date.evaluate(input => input === document.activeElement));
  const picker = page.getByRole('button', { name: 'Открыть календарь' });
  await tabTo(page, picker);
  await picker.press('Enter');
  await page.locator('#move-date:open').waitFor();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  assert.equal(await date.inputValue(), '2025-01-07');
  await page.getByRole('dialog').getByRole('button', { name: 'Перенести', exact: true }).press('Enter');
  assert.deepEqual(await readCards(page), [card('Keyboard task', { date: '2025-01-07' })]);
});

test('При одновременном старте запись доступна одной вкладке, после выхода задачи сохраняются', async () => {
  await using profile = await mkdtempDisposable(join(tmpdir(), 'planner-restart-'));
  const options = { ...launchOptions, timezoneId: 'Europe/Moscow' };
  const context = await chromium.launchPersistentContext(profile.path, options);
  const expected = [card('Первая', { note: 'Заметка', time: '19:40', done: true }), card('Вторая')];
  try {
    await context.clock.setFixedTime(testDate);
    const [first, second] = await Promise.all([openPlanner(null, { context }), openPlanner(null, { context })]);
    const delays = { timeout: 5_000 };
    const winner = await Promise.any([first, second].map(page =>
      page.locator(`${firstDay}:enabled`).waitFor(delays).then(() => page)));
    const reader = winner === first ? second : first;
    await reader.locator('#storage-status').waitFor();
    assert.equal(await reader.locator('.add-task:enabled').count(), 0);
    await addTask(winner, expected[0]);
    await winner.getByRole('checkbox', { name: 'Первая' }).check();
    await winner.close();
    await reader.reload();
    await addTask(reader, expected[1]);
    assert.deepEqual(await readCards(reader), expected);
    await reader.close();
  } finally {
    await context.close();
  }
  const reopened = await chromium.launchPersistentContext(profile.path, options);
  try {
    await reopened.clock.setFixedTime(testDate);
    const page = await openPlanner(null, { context: reopened });
    await page.locator(`${firstDay}:enabled`).waitFor();
    assert.deepEqual(await readCards(page), expected);
  } finally {
    await reopened.close();
  }
});
