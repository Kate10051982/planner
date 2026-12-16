import assert from 'node:assert/strict';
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
let browser;

before(async () => {
  const executablePath = process.env.PLANNER_BROWSER;
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : { channel: 'chrome' }),
    timeout: 20_000
  });
});

after(async () => {
  await browser?.close();
});

async function openPlanner(t, { context, fault, stored } = {}) {
  if (!context) {
    context = await browser.newContext({ timezoneId: 'Europe/Moscow' });
    t.after(() => context.close());
  }
  const page = await context.newPage();
  page.setDefaultTimeout(5_000);
  await page.clock.setFixedTime(new Date('2025-01-08T12:00:00Z'));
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
    }, { fault, stored, storageKey });
  }
  await page.goto(plannerUrl);
  return page;
}

async function addTask(page, { title, note, time, day = firstDay }) {
  await page.locator(day).click();
  await page.locator('#task-title').fill(title);
  if (note !== undefined) await page.locator('#task-note').fill(note);
  if (time !== undefined) await page.locator('#task-time').fill(time);
  await page.locator(confirm).click();
  await page.locator(dialog).waitFor({ state: 'hidden' });
}

function readCards(page) {
  return page.locator('.task-card').evaluateAll(cards => cards.map(card => ({
    date: card.closest('.day').querySelector('.day-date').dateTime,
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
  assert.equal(await page.locator('#task-time').inputValue(), '');
  await page.locator('#task-title').fill('Отменённое изменение');
  await page.locator(cancel).click();
  assert.deepEqual(await readCards(page), [card(oldTask.title), second]);

  await edit.click();
  await page.locator('#task-title').fill('Обновлена');
  await page.locator('#task-note').fill('Новая заметка');
  await page.locator('#task-time').fill('18:05');
  await page.locator(confirm).click();
  const updated = card('Обновлена', { note: 'Новая заметка', time: '18:05' });
  const checkbox = page.locator('#check-old');
  await checkbox.check();
  await page.reload();
  await page.locator(`${firstDay}:enabled`).waitFor();
  assert.deepEqual(await readCards(page), [{ ...updated, done: true }, second]);
  await checkbox.uncheck();
  await edit.click();
  await page.locator('#task-time').fill('');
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

for (const { fault, stored, label } of [
  { fault: 'read', stored: JSON.stringify([oldTask]), label: 'Отказ чтения' },
  { stored: JSON.stringify([{ ...oldTask, done: 'нет' }]), label: 'Повреждённые данные' },
  { fault: 'lock', stored: JSON.stringify([oldTask]), label: 'Недоступная блокировка' }
]) {
  test(`${label}: редактирование доступно только после восстановления`, async t => {
    const page = await openPlanner(t, { fault, stored });
    await page.locator('#storage-status').waitFor();
    assert.equal(await page.locator('.add-task:disabled').count(), 7);
    assert.equal(await page.locator('.task-actions button, .task-card input:enabled').count(), 0);
    assert.equal(await page.evaluate(key => localStorage[key], storageKey), stored);
    if (fault === 'lock') {
      await page.locator('.task-card').waitFor();
      assert.deepEqual(await readCards(page), [card(oldTask.title)]);
    }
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
