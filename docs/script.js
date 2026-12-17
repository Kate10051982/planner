'use strict';

const week = document.querySelector('#week');
const weekRange = document.querySelector('#week-range');
const previousWeek = document.querySelector('#previous-week');
const currentWeek = document.querySelector('#current-week');
const nextWeek = document.querySelector('#next-week');
const storageStatus = document.querySelector('#storage-status');
const saveError = document.querySelector('#save-error');
const overdue = document.querySelector('#overdue-tasks');
const overdueList = document.querySelector('#overdue-list');
const dialog = document.querySelector('#task-dialog');
const form = document.querySelector('#task-form');
const dialogTitle = document.querySelector('#dialog-title');
const dialogContext = document.querySelector('#dialog-context');
const taskFields = document.querySelector('#task-fields');
const titleInput = document.querySelector('#task-title');
const hourSelect = document.querySelector('#task-hour');
const minuteSelect = document.querySelector('#task-minute');
const noteInput = document.querySelector('#task-note');
const moveFields = document.querySelector('#move-fields');
const moveDate = document.querySelector('#move-date');
const moveHour = document.querySelector('#move-hour');
const moveMinute = document.querySelector('#move-minute');
const openDatePicker = document.querySelector('#open-date-picker');
const dialogError = document.querySelector('#dialog-error');
const cancelButton = document.querySelector('#dialog-cancel');
const confirmButton = document.querySelector('#dialog-confirm');

const rangeFormat = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'
});
const weekdayFormat = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const firstDate = '0001-01-01';
const lastDate = '9999-12-31';
const storageKey = 'weekly-planner-tasks-v1';
const readError = 'Не удалось прочитать сохранённые задачи. Обнови страницу, чтобы повторить попытку.';
const writeError = 'Не удалось сохранить изменение. Попробуй ещё раз.';
const busyMessage = 'Планировщик редактируется в другой вкладке. Закрой её и обнови эту страницу.';
const unsupportedLock = 'Блокировка редактирования (Web Locks) недоступна в этом браузере или режиме открытия. Задачи можно просматривать. Для редактирования открой планировщик в поддерживаемом браузере.';
const lockRequestError = 'Не удалось получить блокировку редактирования. Задачи можно просматривать. Обнови страницу, чтобы повторить попытку.';
const pastMoveError = 'Задачу можно перенести только на сегодня или на будущую дату.';

let tasks = [];
let editing = false;
let storageSession;
let dialogAction;
let midnightTimer;
let taskDrag;
let renderedToday;

function dateKey(date) {
  return date.toISOString().split('T')[0];
}

function isCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      value < firstDate || value > lastDate) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && dateKey(date) === value;
}

function isTaskTime(value) {
  return typeof value === 'string' && (value === '' || /^(?:([01]\d|2[0-3]):[0-5]\d|24:00)$/.test(value));
}

function getToday(now = new Date()) {
  const date = new Date(0);
  date.setUTCFullYear(now.getFullYear(), now.getMonth(), now.getDate());
  return date;
}

// Use UTC arithmetic for calendar days, without converting a chosen day to local time.
function addDays(date, amount) {
  const result = new Date(date);
  result.setUTCDate(result.getUTCDate() + amount);
  return result;
}

function mondayOf(date) {
  return addDays(date, -((date.getUTCDay() + 6) % 7));
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, className, onClick) {
  const node = element('button', className, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function showMessage(node, message) {
  node.textContent = message;
  node.hidden = !message;
}

function readTasks() {
  try {
    const stored = localStorage.getItem(storageKey);
    const list = stored === null ? [] : JSON.parse(stored);
    if (!Array.isArray(list) || !list.every(task =>
      task && typeof task.id === 'string' && task.id !== '' &&
      isCalendarDate(task.date) && typeof task.title === 'string' && task.title.trim() &&
      typeof task.note === 'string' && typeof task.done === 'boolean' &&
      (task.time === undefined || isTaskTime(task.time))
    ) || new Set(list.map(task => task.id)).size !== list.length) {
      throw new Error('Invalid task list');
    }
    tasks = list;
    return true;
  } catch {
    showMessage(storageStatus, readError);
    return false;
  }
}

async function connectStorage() {
  const session = {};
  storageSession = session;
  editing = false;
  showMessage(storageStatus, 'Загружаем задачи…');
  renderWeek();

  function readOnly(message) {
    if (storageSession !== session) return;
    editing = false;
    if (readTasks()) showMessage(storageStatus, message);
    renderWeek();
  }

  try {
    const locks = navigator.locks;
    if (typeof locks?.request !== 'function') {
      readOnly(unsupportedLock);
      return;
    }
    await locks.request(storageKey, { ifAvailable: true }, lock => {
      if (storageSession !== session) return;
      const loaded = readTasks();
      editing = Boolean(lock && loaded);
      if (loaded) showMessage(storageStatus, lock ? '' : busyMessage);
      renderWeek();
      if (editing) {
        // Keep the exclusive lock until the page gives up editing.
        return new Promise(resolve => { session.release = resolve; });
      }
    });
  } catch {
    readOnly(lockRequestError);
  }
}

function saveTasks(list, errorTarget) {
  if (!editing) return false;
  try {
    localStorage.setItem(storageKey, JSON.stringify(list));
  } catch {
    showMessage(errorTarget, writeError);
    return false;
  }
  tasks = list;
  showMessage(saveError, '');
  return true;
}

window.addEventListener('pagehide', () => {
  cancelTaskDrag();
  clearTimeout(midnightTimer);
  editing = false;
  storageSession?.release?.();
  storageSession = undefined;
});
window.addEventListener('pageshow', event => {
  scheduleTodayUpdate();
  if (event.persisted) {
    if (dialog.open) dialog.close();
    connectStorage();
  }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) scheduleTodayUpdate();
});

let monday = mondayOf(getToday());

function updateTodayMarker(today) {
  for (const day of week.children) {
    const isToday = day.querySelector('.day-date').dateTime === today;
    if (isToday) day.setAttribute('aria-current', 'date');
    else day.removeAttribute('aria-current');
    day.querySelector('.today-label').hidden = !isToday;
  }
}

function scheduleTodayUpdate() {
  clearTimeout(midnightTimer);
  const now = new Date();
  const today = dateKey(getToday(now));
  moveDate.min = today;
  if (today !== renderedToday && tasks.some(task => isOverdue(task, today) !== isOverdue(task, renderedToday))) {
    const focusedId = document.activeElement?.id;
    renderWeek();
    if (focusedId) document.getElementById(focusedId)?.focus({ preventScroll: true });
  } else {
    updateTodayMarker(today);
    renderedToday = today;
  }

  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  midnightTimer = setTimeout(scheduleTodayUpdate, midnight - now);
}

function renderWeek() {
  cancelTaskDrag();
  const today = dateKey(getToday());
  renderedToday = today;
  const sunday = addDays(monday, 6);
  weekRange.textContent = rangeFormat.formatRange(monday, sunday);
  previousWeek.disabled = dateKey(monday) === firstDate;
  nextWeek.disabled = sunday.getUTCFullYear() >= 10000;

  const days = [];
  for (let offset = 0; offset < 7; offset += 1) {
    const date = addDays(monday, offset);
    days.push(renderDay(date, today));
  }
  renderOverdue(today);
  week.replaceChildren(...days);
  updateTodayMarker(today);
}

function isOverdue(task, today) {
  return !task.done && task.date < today;
}

function renderOverdue(today) {
  const pending = tasks.filter(task => isOverdue(task, today))
    .sort((first, second) => first.date.localeCompare(second.date));
  overdueList.replaceChildren(...pending.map(task => renderTask(task, true)));
  overdue.hidden = pending.length === 0;
}

function renderDay(date, today) {
  const key = dateKey(date);
  const day = element('section', 'day');
  day.dataset.date = key;
  const header = element('header', 'day-header');
  const weekday = weekdayFormat.format(date);
  const heading = element('h3', 'day-name', weekday[0].toUpperCase() + weekday.slice(1));
  heading.id = 'day-' + key;
  day.setAttribute('aria-labelledby', heading.id);

  const dayDate = element('time', 'day-date');
  dayDate.dateTime = key;
  dayDate.append(
    element('span', 'day-number', String(date.getUTCDate())),
    element('span', '', monthFormat.formatToParts(date).find(part => part.type === 'month').value)
  );
  const todayLabel = element('span', 'today-label', 'Сегодня');
  todayLabel.hidden = true;
  header.append(heading, dayDate, todayLabel);
  day.append(header);

  const dayTasks = tasks.filter(task => task.date === key && !isOverdue(task, today));
  if (dayTasks.length) {
    const list = element('ul', 'task-list');
    list.append(...dayTasks.map(task => renderTask(task)));
    day.append(list);
  }
  const add = button('+ Добавить', 'add-task', () => openEditor(key));
  add.id = 'add-' + key;
  add.setAttribute('aria-label', 'Добавить задачу, ' + rangeFormat.format(date));
  add.disabled = !editing || !isCalendarDate(key);
  day.append(add);
  return day;
}

function renderTask(task, showOrigin = false) {
  const card = element('li', task.done ? 'task-card is-done' : 'task-card');
  const heading = element('div', 'task-heading');
  const checkLabel = element('label', 'task-check');
  const checkbox = element('input');
  checkbox.type = 'checkbox';
  checkbox.id = 'check-' + task.id;
  checkbox.checked = task.done;
  checkbox.disabled = !editing;
  checkbox.addEventListener('change', () => {
    const updated = tasks.map(item => item.id === task.id ? { ...item, done: checkbox.checked } : item);
    if (saveTasks(updated, saveError)) {
      renderWeek();
      focusAfterTaskChange(checkbox.id);
    } else {
      checkbox.checked = task.done;
    }
  });
  checkLabel.append(checkbox, element('span', 'task-title', task.title));
  heading.append(checkLabel);
  if (editing) heading.append(renderDragHandle(task, card));
  card.append(heading);
  if (showOrigin) {
    const origin = element('time', 'task-origin', rangeFormat.format(new Date(task.date + 'T00:00:00Z')));
    origin.dateTime = task.date;
    card.append(origin);
  }
  if (task.time) {
    const time = task.time === '24:00'
      ? element('span', 'task-time', task.time)
      : element('time', 'task-time', task.time);
    if (time.tagName === 'TIME') time.dateTime = task.time;
    card.append(time);
  }
  if (task.note.trim()) card.append(element('p', 'task-note', task.note));

  if (editing) {
    const actions = element('div', 'task-actions');
    const edit = button('Изменить', '', () => openEditor(task.date, task));
    edit.id = 'edit-' + task.id;
    edit.setAttribute('aria-label', 'Изменить задачу «' + task.title + '»');
    const move = button('Перенести', '', () => openMove(task));
    move.id = 'move-' + task.id;
    move.setAttribute('aria-label', 'Перенести задачу «' + task.title + '»');
    const remove = button('Удалить', '', () => confirmDelete(task));
    remove.setAttribute('aria-label', 'Удалить задачу «' + task.title + '»');
    actions.append(edit, move, remove);
    card.append(actions);
  }
  return card;
}

function renderDragHandle(task, card) {
  const handle = element('span', 'task-drag-handle', '⠿');
  handle.setAttribute('aria-hidden', 'true');
  handle.title = 'Перетащить задачу на другой день';
  handle.addEventListener('pointerdown', event => {
    if (!editing || taskDrag || !event.isPrimary || event.button !== 0) return;
    handle.setPointerCapture(event.pointerId);
    taskDrag = {
      task, card, handle, pointerId: event.pointerId,
      startX: event.clientX, startY: event.clientY,
      x: event.clientX, y: event.clientY
    };
  });
  handle.addEventListener('pointermove', trackTaskDrag);
  handle.addEventListener('pointerup', dropTask);
  handle.addEventListener('pointercancel', cancelTaskDragForPointer);
  handle.addEventListener('lostpointercapture', cancelTaskDragForPointer);
  return handle;
}

function trackTaskDrag(event) {
  const drag = taskDrag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  drag.x = event.clientX;
  drag.y = event.clientY;
  if (!drag.preview) {
    if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 6) return;
    drag.preview = element('div', 'task-drag-preview', drag.task.title);
    drag.preview.setAttribute('aria-hidden', 'true');
    document.body.append(drag.preview);
    drag.card.classList.add('is-dragging');
    const [firstDay, secondDay] = week.children;
    if (overdue.contains(drag.card) || firstDay.offsetTop !== secondDay.offsetTop) {
      drag.frame = requestAnimationFrame(scrollDuringTaskDrag);
    }
  }
  const halfWidth = drag.preview.offsetWidth / 2;
  const previewX = Math.max(halfWidth, Math.min(drag.x, document.documentElement.clientWidth - halfWidth));
  drag.preview.style.left = previewX + 'px';
  drag.preview.style.top = Math.max(drag.preview.offsetHeight + 8, drag.y - 12) + 'px';
  updateDropDay(drag);
}

function findDropDay(x, y, task) {
  const day = document.elementFromPoint(x, y)?.closest('.day');
  if (day?.parentElement !== week || day.dataset.date === task.date || !isCalendarDate(day.dataset.date)) return null;
  return day;
}

function updateDropDay(drag) {
  const day = findDropDay(drag.x, drag.y, drag.task);
  const target = day && !isPastDate(day.dataset.date) ? day : null;
  if (drag.target === target) return;
  drag.target?.classList.remove('is-drop-target');
  target?.classList.add('is-drop-target');
  drag.target = target;
}

function scrollDuringTaskDrag() {
  const drag = taskDrag;
  if (!drag?.preview) return;
  const height = window.innerHeight;
  const edge = 72;
  if (drag.x >= 0 && drag.x < document.documentElement.clientWidth && drag.y >= 0 && drag.y < height) {
    const distance = Math.max(0, drag.y - (height - edge)) - Math.max(0, edge - drag.y);
    if (distance) {
      window.scrollBy(0, distance / 4);
      updateDropDay(drag);
    }
  }
  drag.frame = requestAnimationFrame(scrollDuringTaskDrag);
}

function dropTask(event) {
  const drag = taskDrag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  const target = drag.preview && findDropDay(event.clientX, event.clientY, drag.task);
  cancelTaskDrag();
  if (!target) return;
  const date = target.dataset.date;
  if (isPastDate(date)) {
    showMessage(saveError, pastMoveError);
    return;
  }
  if (saveTasks(tasksAfterMove(drag.task, date), saveError)) renderWeek();
}

function cancelTaskDragForPointer(event) {
  if (taskDrag?.pointerId === event.pointerId) cancelTaskDrag();
}

function cancelTaskDrag() {
  const drag = taskDrag;
  if (!drag) return;
  taskDrag = undefined;
  if (drag.frame !== undefined) cancelAnimationFrame(drag.frame);
  drag.preview?.remove();
  drag.target?.classList.remove('is-drop-target');
  drag.card.classList.remove('is-dragging');
  if (drag.handle.hasPointerCapture(drag.pointerId)) drag.handle.releasePointerCapture(drag.pointerId);
}

window.addEventListener('blur', cancelTaskDrag);
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') cancelTaskDrag();
});

function openDialog({ title, context, actionLabel, fields, focus, onSubmit }) {
  dialogTitle.textContent = title;
  showMessage(dialogContext, context);
  showMessage(dialogError, '');
  titleInput.removeAttribute('aria-invalid');
  moveDate.removeAttribute('aria-invalid');
  taskFields.hidden = fields !== taskFields;
  moveFields.hidden = fields !== moveFields;
  confirmButton.textContent = actionLabel;
  dialogAction = onSubmit;
  dialog.showModal();
  focus.focus();
}

function showFieldError(input, message) {
  input.setAttribute('aria-invalid', 'true');
  showMessage(dialogError, message);
  input.focus();
}

function finishTaskAction(list, focusId, weekStart = monday) {
  if (!saveTasks(list, dialogError)) return;
  dialog.close();
  monday = weekStart;
  renderWeek();
  focusAfterTaskChange(focusId);
}

function focusAfterTaskChange(id) {
  (document.getElementById(id) ?? currentWeek).focus();
}

function openEditor(date, task) {
  titleInput.value = task?.title ?? '';
  const [hour, minute = '00'] = (task?.time ?? '').split(':');
  hourSelect.value = hour;
  minuteSelect.value = minute;
  updateTimeMinutes();
  noteInput.value = task?.note ?? '';
  openDialog({
    title: task ? 'Изменить задачу' : 'Добавить задачу',
    context: rangeFormat.format(new Date(date + 'T00:00:00Z')),
    actionLabel: 'Сохранить',
    fields: taskFields,
    focus: titleInput,
    onSubmit() {
      const title = titleInput.value.trim();
      if (!title) {
        showFieldError(titleInput, 'Введи название задачи.');
        return;
      }
      const time = hourSelect.value ? hourSelect.value + ':' + minuteSelect.value : '';
      const note = noteInput.value;
      if (task) {
        const list = tasks.map(item => item.id === task.id ? { ...item, title, time, note } : item);
        finishTaskAction(list, 'edit-' + task.id);
      } else {
        const added = { id: crypto.randomUUID(), date, title, time, note, done: false };
        finishTaskAction([...tasks, added], 'add-' + date);
      }
    }
  });
}

function fillNumberOptions(select, maximum) {
  for (let number = 0; number <= maximum; number += 1) {
    const value = String(number).padStart(2, '0');
    select.add(new Option(value, value));
  }
}

function updateTimeMinutes(hours = hourSelect, minutes = minuteSelect) {
  minutes.disabled = hours.value === '' || hours.value === '24';
  if (minutes.disabled) minutes.value = '00';
}

function isPastDate(date) {
  return date < dateKey(getToday());
}

function openMove(task) {
  moveDate.min = dateKey(getToday());
  moveDate.value = task.date < moveDate.min ? moveDate.min : task.date;
  const [hour, minute = '00'] = (task.time ?? '').split(':');
  moveHour.value = hour;
  moveMinute.value = minute;
  updateTimeMinutes(moveHour, moveMinute);
  openDialog({
    title: 'Перенести задачу',
    context: '«' + task.title + '»',
    actionLabel: 'Перенести',
    fields: moveFields,
    focus: moveDate,
    onSubmit() {
      const date = moveDate.value;
      if (!isCalendarDate(date)) {
        showFieldError(moveDate, 'Выбери корректную дату.');
        return;
      }
      if (isPastDate(date)) {
        showFieldError(moveDate, pastMoveError);
        return;
      }
      const time = moveHour.value ? moveHour.value + ':' + moveMinute.value : '';
      if (date === task.date && time === (task.time ?? '')) {
        dialog.close();
        return;
      }
      const list = date === task.date
        ? tasks.map(item => item.id === task.id ? { ...item, time } : item)
        : tasksAfterMove({ ...task, time }, date);
      finishTaskAction(list, 'move-' + task.id, mondayOf(new Date(date + 'T00:00:00Z')));
    }
  });
}

function tasksAfterMove(task, date) {
  return [...tasks.filter(item => item.id !== task.id), { ...task, date }];
}

function confirmDelete(task) {
  openDialog({
    title: 'Удалить задачу?',
    context: '«' + task.title + '»',
    actionLabel: 'Удалить',
    focus: cancelButton,
    onSubmit() {
      finishTaskAction(tasks.filter(item => item.id !== task.id), 'add-' + task.date);
    }
  });
}

fillNumberOptions(hourSelect, 24);
fillNumberOptions(minuteSelect, 59);
fillNumberOptions(moveHour, 24);
fillNumberOptions(moveMinute, 59);
hourSelect.addEventListener('change', () => updateTimeMinutes());
moveHour.addEventListener('change', () => updateTimeMinutes(moveHour, moveMinute));

cancelButton.addEventListener('click', () => dialog.close());
if (typeof moveDate.showPicker === 'function') {
  openDatePicker.hidden = false;
  openDatePicker.addEventListener('click', () => moveDate.showPicker());
}
form.addEventListener('input', event => {
  event.target.removeAttribute('aria-invalid');
  showMessage(dialogError, '');
});
form.addEventListener('submit', event => {
  event.preventDefault();
  if (editing && dialog.open) dialogAction();
});

previousWeek.addEventListener('click', () => {
  monday = addDays(monday, -7);
  renderWeek();
});
nextWeek.addEventListener('click', () => {
  monday = addDays(monday, 7);
  renderWeek();
});
currentWeek.addEventListener('click', () => {
  monday = mondayOf(getToday());
  renderWeek();
});

connectStorage();
