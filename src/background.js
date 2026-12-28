import { ensureInitialized, getSwitcherState } from './bookmarkManager.js';

let titleUpdateTimer = null;

async function updateActionTitle() {
  try {
    const state = await getSwitcherState();
    const activeBar = state.bars.find((b) => b.isActive);
    const title = activeBar
      ? `FliptheBar – Aktiv: ${activeBar.title}`
      : 'FliptheBar';
    await chrome.action.setTitle({ title });
  } catch (err) {
    console.error('Fehler beim Aktualisieren des Extension-Titels:', err);
  }
}

function scheduleTitleUpdate() {
  if (titleUpdateTimer) {
    clearTimeout(titleUpdateTimer);
  }
  titleUpdateTimer = setTimeout(() => {
    titleUpdateTimer = null;
    updateActionTitle();
  }, 400);
}

chrome.runtime.onInstalled.addListener(async () => {
  try {
    await ensureInitialized();
    await updateActionTitle();
  } catch (err) {
    console.error('Fehler bei der Initialisierung:', err);
  }
});

chrome.runtime.onStartup.addListener(async () => {
  try {
    await ensureInitialized();
    await updateActionTitle();
  } catch (err) {
    console.error('Fehler beim Start:', err);
  }
});

// Keep tooltip in sync when another device (Windows/Mac) switches the bar via Chrome Sync
chrome.bookmarks.onCreated.addListener(scheduleTitleUpdate);
chrome.bookmarks.onRemoved.addListener(scheduleTitleUpdate);
chrome.bookmarks.onMoved.addListener(scheduleTitleUpdate);
chrome.bookmarks.onChanged.addListener(scheduleTitleUpdate);

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'UPDATE_ACTION_TITLE') {
    updateActionTitle()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }
});
