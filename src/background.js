import {
  ensureInitialized,
  getSwitcherState,
  resumeInterruptedSwitch,
  switchToBar,
} from './bookmarkManager.js';

let titleUpdateTimer = null;
let switchQueue = Promise.resolve();

// Runs switch operations one after another, independent of the popup's lifetime
function enqueueSwitch(task) {
  const result = switchQueue.then(task);
  switchQueue = result.catch(() => {});
  return result;
}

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
    await enqueueSwitch(() => resumeInterruptedSwitch());
    await updateActionTitle();
  } catch (err) {
    console.error('Fehler bei der Initialisierung:', err);
  }
});

chrome.runtime.onStartup.addListener(async () => {
  try {
    await ensureInitialized();
    await enqueueSwitch(() => resumeInterruptedSwitch());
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
  let task;
  if (message?.type === 'SWITCH_BAR') {
    task = () => switchToBar(message.barId);
  } else if (message?.type === 'RESUME_SWITCH') {
    task = () => resumeInterruptedSwitch();
  } else {
    return;
  }

  enqueueSwitch(task)
    .then(async (result) => {
      await updateActionTitle();
      sendResponse({ ok: true, result });
    })
    .catch((err) => sendResponse({ ok: false, error: err.message }));
  return true;
});
