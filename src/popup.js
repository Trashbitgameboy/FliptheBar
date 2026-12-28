import { createBar, getSwitcherState } from './bookmarkManager.js';

const barListEl = document.getElementById('bar-list');
const activeBarHeaderEl = document.getElementById('active-bar-header');
const statusBannerEl = document.getElementById('status-banner');
const openManagerBtn = document.getElementById('open-manager-btn');
const showCreateBtn = document.getElementById('show-create-btn');
const createBarForm = document.getElementById('create-bar-form');
const newBarInput = document.getElementById('new-bar-input');
const cancelCreateBtn = document.getElementById('cancel-create-btn');

let currentContainerId = null;
let isBusy = false;

function showStatus(message, type = 'success') {
  statusBannerEl.textContent = message;
  statusBannerEl.className = `status-banner ${type}`;
}

function clearStatus() {
  statusBannerEl.textContent = '';
  statusBannerEl.className = 'status-banner hidden';
}

// Switching runs in the service worker so that closing the popup cannot interrupt it
async function requestFromWorker(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) {
    throw new Error(response?.error || 'Wechsel fehlgeschlagen.');
  }
  if (response.result.reason === 'busy') {
    showStatus(
      'Ein Wechsel ist noch nicht abgeschlossen. Bitte gleich noch einmal versuchen.',
      'error'
    );
  }
  return response.result;
}

function formatItemCount(count) {
  return count === 1 ? '1 Eintrag' : `${count} Einträge`;
}

function createCheckIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const polyline = document.createElementNS(
    'http://www.w3.org/2000/svg',
    'polyline'
  );
  polyline.setAttribute('points', '20 6 9 17 4 12');
  svg.appendChild(polyline);
  return svg;
}

function createFolderIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute(
    'd',
    'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z'
  );
  svg.appendChild(path);
  return svg;
}

async function renderBars() {
  const state = await getSwitcherState();
  currentContainerId = state.containerFolderId;

  const activeBar = state.bars.find((b) => b.isActive);
  if (activeBar) {
    activeBarHeaderEl.textContent = activeBar.title;
    activeBarHeaderEl.title = activeBar.title;
    activeBarHeaderEl.classList.remove('hidden');
  } else {
    activeBarHeaderEl.textContent = '';
    activeBarHeaderEl.classList.add('hidden');
  }

  barListEl.innerHTML = '';

  if (state.bars.length === 0) {
    const emptyLi = document.createElement('li');
    emptyLi.className = 'empty-hint';
    emptyLi.textContent = 'Noch keine Lesezeichenleisten vorhanden.';
    barListEl.appendChild(emptyLi);
    return;
  }

  for (const bar of state.bars) {
    const li = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = bar.isActive ? 'bar-item active' : 'bar-item';
    button.setAttribute('role', 'option');
    button.setAttribute('aria-selected', String(bar.isActive));
    button.disabled = isBusy;

    const left = document.createElement('span');
    left.className = 'bar-item-left';

    const indicator = document.createElement('span');
    indicator.className = 'bar-indicator';
    indicator.appendChild(
      bar.isActive ? createCheckIcon() : createFolderIcon()
    );

    const title = document.createElement('span');
    title.className = 'bar-title';
    title.textContent = bar.title;

    left.append(indicator, title);

    const meta = document.createElement('span');
    meta.className = 'bar-meta';

    if (bar.isActive) {
      const activeBadge = document.createElement('span');
      activeBadge.className = 'badge-active';
      activeBadge.textContent = 'Aktiv';
      meta.appendChild(activeBadge);
    }

    const countEl = document.createElement('span');
    countEl.className = 'item-count';
    countEl.textContent = formatItemCount(bar.itemCount);
    meta.appendChild(countEl);

    button.append(left, meta);

    button.addEventListener('click', () => handleSwitchBar(bar));

    li.appendChild(button);
    barListEl.appendChild(li);
  }
}

async function handleSwitchBar(bar) {
  if (isBusy || bar.isActive) return;

  isBusy = true;
  clearStatus();
  for (const btn of barListEl.querySelectorAll('button')) {
    btn.disabled = true;
  }

  try {
    await requestFromWorker({ type: 'SWITCH_BAR', barId: bar.id });
  } catch (err) {
    showStatus(err.message || 'Wechsel fehlgeschlagen.', 'error');
  } finally {
    isBusy = false;
    await renderBars();
  }
}

openManagerBtn.addEventListener('click', () => {
  const url = currentContainerId
    ? `chrome://bookmarks/?id=${currentContainerId}`
    : 'chrome://bookmarks/';
  chrome.tabs.create({ url });
});

showCreateBtn.addEventListener('click', () => {
  showCreateBtn.classList.add('hidden');
  createBarForm.classList.remove('hidden');
  newBarInput.value = '';
  newBarInput.focus();
});

cancelCreateBtn.addEventListener('click', () => {
  createBarForm.classList.add('hidden');
  showCreateBtn.classList.remove('hidden');
});

createBarForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearStatus();

  try {
    await createBar(newBarInput.value);
    createBarForm.classList.add('hidden');
    showCreateBtn.classList.remove('hidden');
    await renderBars();
  } catch (err) {
    showStatus(err.message || 'Leiste konnte nicht erstellt werden.', 'error');
  }
});

async function init() {
  try {
    await requestFromWorker({ type: 'RESUME_SWITCH' });
  } catch (err) {
    showStatus(err.message, 'error');
  }
  await renderBars();
}

init().catch((err) => {
  showStatus(err.message || 'Fehler beim Laden der Leisten.', 'error');
});
