export const CONTAINER_FOLDER_NAME = 'Lesezeichenleisten';
export const DEFAULT_BAR_NAME = 'Standard';
export const ACTIVE_MARKER_TITLE = '● Aktive Leiste (FliptheBar)';
export const ACTIVE_MARKER_URL =
  'https://flipthebar.local/#active-bar-marker';
export const PENDING_MARKER_TITLE = '○ Wechsel läuft (FliptheBar)';
export const PENDING_MARKER_URL =
  'https://flipthebar.local/#pending-switch-marker';

/**
 * A pending marker younger than this may belong to a switch that is still
 * running on (or still syncing from) another device, so it is left alone.
 */
export const PENDING_GRACE_MS = 30_000;

let switchInProgress = false;

/**
 * Checks if a bookmark node is the internal active-bar marker.
 */
export function isActiveMarker(node) {
  return Boolean(node && node.url === ACTIVE_MARKER_URL);
}

/**
 * Checks if a bookmark node marks the target of an unfinished switch.
 */
export function isPendingMarker(node) {
  return Boolean(node && node.url === PENDING_MARKER_URL);
}

/**
 * Checks if a bookmark node is any internal marker (i.e. not a user bookmark).
 */
export function isInternalMarker(node) {
  return isActiveMarker(node) || isPendingMarker(node);
}

/**
 * Resolves the IDs of the Bookmarks Bar and Other Bookmarks folders.
 * Never caches numeric IDs across devices since Chromium assigns device-local IDs.
 */
export async function getSystemFolderIds(bookmarksApi = chrome.bookmarks) {
  const tree = await bookmarksApi.getTree();
  const root = tree[0];
  const children = root?.children ?? [];

  const barFolder =
    children.find((node) => node.folderType === 'bookmarks-bar') ||
    children.find((node) => node.id === '1') ||
    children[0];

  const otherFolder =
    children.find((node) => node.folderType === 'other') ||
    children.find((node) => node.id === '2') ||
    children[1];

  if (!barFolder || !otherFolder) {
    throw new Error('System-Lesezeichenordner konnten nicht gefunden werden.');
  }

  return {
    bookmarksBarId: barFolder.id,
    otherBookmarksId: otherFolder.id,
  };
}

/**
 * Finds or creates the container folder ("Lesezeichenleisten") under Other Bookmarks.
 * If Chrome Sync created duplicate empty container folders on two machines,
 * prefers the populated/marked one and safely removes empty duplicates.
 */
async function resolveContainerFolder(bookmarksApi = chrome.bookmarks) {
  const { otherBookmarksId } = await getSystemFolderIds(bookmarksApi);
  const otherChildren = await bookmarksApi.getChildren(otherBookmarksId);

  const matchingContainers = otherChildren.filter(
    (node) => !node.url && node.title === CONTAINER_FOLDER_NAME
  );

  if (matchingContainers.length === 0) {
    return bookmarksApi.create({
      parentId: otherBookmarksId,
      title: CONTAINER_FOLDER_NAME,
    });
  }

  if (matchingContainers.length === 1) {
    return matchingContainers[0];
  }

  // Multiple container folders exist (e.g., offline install on Mac + Windows before sync).
  // Score each container: prefer one containing an active marker, then most children.
  const scored = await Promise.all(
    matchingContainers.map(async (folder) => {
      const children = await bookmarksApi.getChildren(folder.id);
      let hasMarker = false;
      for (const child of children) {
        if (!child.url) {
          const grandChildren = await bookmarksApi.getChildren(child.id);
          if (grandChildren.some(isActiveMarker)) {
            hasMarker = true;
            break;
          }
        }
      }
      return { folder, childCount: children.length, hasMarker };
    })
  );

  scored.sort((a, b) => {
    if (a.hasMarker !== b.hasMarker) return a.hasMarker ? -1 : 1;
    return b.childCount - a.childCount;
  });

  const primary = scored[0].folder;

  // Safely clean up completely empty duplicate container folders
  for (let i = 1; i < scored.length; i++) {
    if (scored[i].childCount === 0) {
      try {
        await bookmarksApi.remove(scored[i].folder.id);
      } catch {
        // Ignore if already removed by sync
      }
    }
  }

  return primary;
}

/**
 * Scans all bar subfolders inside the container folder for active-bar markers.
 * Self-heals if a sync race condition produced multiple markers:
 * - Removes markers from folders that contain real bookmarks (not actually active)
 * - If multiple empty folders have markers, keeps the most recently added marker
 */
async function resolveActiveBarFolder(
  barFolders,
  bookmarksApi = chrome.bookmarks
) {
  const markedEntries = [];

  for (const folder of barFolders) {
    const children = await bookmarksApi.getChildren(folder.id);
    const markers = children.filter(isActiveMarker);
    const realItems = children.filter((c) => !isInternalMarker(c));

    if (markers.length > 0) {
      // Remove duplicate markers inside the same folder, keeping newest
      markers.sort((a, b) => (b.dateAdded || 0) - (a.dateAdded || 0));
      for (let i = 1; i < markers.length; i++) {
        await bookmarksApi.remove(markers[i].id);
      }

      markedEntries.push({
        folder,
        marker: markers[0],
        realItemCount: realItems.length,
      });
    }
  }

  if (markedEntries.length === 0) {
    return null;
  }

  if (markedEntries.length === 1) {
    return markedEntries[0].folder;
  }

  // Sync race self-healing: prefer a marked folder with 0 real items (its items are in the bar),
  // then the one with the newest marker timestamp.
  markedEntries.sort((a, b) => {
    const aEmpty = a.realItemCount === 0 ? 1 : 0;
    const bEmpty = b.realItemCount === 0 ? 1 : 0;
    if (aEmpty !== bEmpty) return bEmpty - aEmpty;
    return (b.marker.dateAdded || 0) - (a.marker.dateAdded || 0);
  });

  const winner = markedEntries[0];
  for (let i = 1; i < markedEntries.length; i++) {
    try {
      await bookmarksApi.remove(markedEntries[i].marker.id);
    } catch {
      // Ignore if already removed
    }
  }

  return winner.folder;
}

/**
 * Ensures the active-bar marker exists inside folderId (and nowhere else in that folder).
 */
async function placeActiveMarker(folderId, bookmarksApi = chrome.bookmarks) {
  const children = await bookmarksApi.getChildren(folderId);
  const existingMarkers = children.filter(isActiveMarker);
  if (existingMarkers.length > 0) {
    for (let i = 1; i < existingMarkers.length; i++) {
      await bookmarksApi.remove(existingMarkers[i].id);
    }
    return existingMarkers[0];
  }

  return bookmarksApi.create({
    parentId: folderId,
    title: ACTIVE_MARKER_TITLE,
    url: ACTIVE_MARKER_URL,
  });
}

/**
 * Removes any active-bar markers from folderId.
 */
async function removeActiveMarkers(folderId, bookmarksApi = chrome.bookmarks) {
  const children = await bookmarksApi.getChildren(folderId);
  for (const child of children) {
    if (isActiveMarker(child)) {
      await bookmarksApi.remove(child.id);
    }
  }
}

/**
 * Ensures the container folder exists and that at least one bar folder exists.
 * Completely stateless (reads live bookmark tree so Windows & Mac never drift out of sync).
 */
export async function ensureInitialized(bookmarksApi = chrome.bookmarks) {
  const containerFolder = await resolveContainerFolder(bookmarksApi);
  const containerChildren = await bookmarksApi.getChildren(containerFolder.id);
  const barFolders = containerChildren.filter((node) => !node.url);

  if (barFolders.length === 0) {
    // First-time setup: create "Standard" and mark it active so current Bookmarks Bar is untouched
    const defaultBar = await bookmarksApi.create({
      parentId: containerFolder.id,
      title: DEFAULT_BAR_NAME,
    });
    await placeActiveMarker(defaultBar.id, bookmarksApi);
    return {
      containerFolderId: containerFolder.id,
      activeBarId: defaultBar.id,
    };
  }

  const activeFolder = await resolveActiveBarFolder(barFolders, bookmarksApi);
  return {
    containerFolderId: containerFolder.id,
    activeBarId: activeFolder ? activeFolder.id : null,
  };
}

/**
 * Returns the live state directly from the Bookmark tree for the popup UI.
 */
export async function getSwitcherState(bookmarksApi = chrome.bookmarks) {
  const { containerFolderId, activeBarId } =
    await ensureInitialized(bookmarksApi);
  const { bookmarksBarId } = await getSystemFolderIds(bookmarksApi);

  const [containerChildren, currentBarChildren] = await Promise.all([
    bookmarksApi.getChildren(containerFolderId),
    bookmarksApi.getChildren(bookmarksBarId),
  ]);

  const visibleBarItems = currentBarChildren.filter(
    (c) => !isInternalMarker(c)
  );
  const folders = containerChildren.filter((node) => !node.url);

  const bars = await Promise.all(
    folders.map(async (folder) => {
      const isActive = folder.id === activeBarId;
      const realItems = isActive
        ? visibleBarItems
        : (await bookmarksApi.getChildren(folder.id)).filter(
            (c) => !isInternalMarker(c)
          );

      return {
        id: folder.id,
        title: folder.title || '(Ohne Namen)',
        isActive,
        itemCount: realItems.length,
      };
    })
  );

  return {
    containerFolderId,
    activeBarId,
    currentBarItemCount: visibleBarItems.length,
    bars,
  };
}

/**
 * Checks whether a bookmark node exists and is a folder.
 */
async function getFolderIfExists(id, bookmarksApi = chrome.bookmarks) {
  if (!id) return null;
  try {
    const nodes = await bookmarksApi.get(id);
    const node = nodes?.[0];
    return node && !node.url ? node : null;
  } catch {
    return null;
  }
}

/**
 * Finds the pending marker of an unfinished switch. If several exist (sync race),
 * keeps the newest and removes the others.
 */
async function findPendingSwitch(containerFolderId, bookmarksApi) {
  const folders = (await bookmarksApi.getChildren(containerFolderId)).filter(
    (node) => !node.url
  );
  const pending = [];
  for (const folder of folders) {
    const children = await bookmarksApi.getChildren(folder.id);
    for (const marker of children.filter(isPendingMarker)) {
      pending.push({ folder, marker });
    }
  }
  pending.sort((a, b) => (b.marker.dateAdded || 0) - (a.marker.dateAdded || 0));
  for (const { marker } of pending.slice(1)) {
    await bookmarksApi.remove(marker.id);
  }
  return pending[0] ?? null;
}

function isWithinGracePeriod(marker) {
  return Math.abs(Date.now() - (marker.dateAdded || 0)) < PENDING_GRACE_MS;
}

/**
 * Carries out a switch whose target folder already holds the pending marker.
 * The markers always tell which half is unfinished, so this can be re-run after
 * an interruption at any point:
 * - another folder is still marked active: the bar holds that folder's items
 * - no other folder is marked active: the bar holds (part of) the target's items
 */
async function completeSwitch(targetFolder, activeBarId, bookmarksApi) {
  const { bookmarksBarId } = await getSystemFolderIds(bookmarksApi);

  if (activeBarId !== targetFolder.id) {
    if (activeBarId) {
      // Phase 1: put the bar's items back into the previously active folder
      await moveRealItems(bookmarksBarId, activeBarId, bookmarksApi);
      await removeActiveMarkers(activeBarId, bookmarksApi);
    }

    // Phase 2: move the target's items into the bar
    await moveRealItems(targetFolder.id, bookmarksBarId, bookmarksApi);
    await placeActiveMarker(targetFolder.id, bookmarksApi);
  }

  const children = await bookmarksApi.getChildren(targetFolder.id);
  for (const marker of children.filter(isPendingMarker)) {
    await bookmarksApi.remove(marker.id);
  }
}

/**
 * Appends all user items of one folder to another, preserving order and nesting.
 */
async function moveRealItems(fromId, toId, bookmarksApi) {
  const items = (await bookmarksApi.getChildren(fromId)).filter(
    (c) => !isInternalMarker(c)
  );
  let index = (await bookmarksApi.getChildren(toId)).length;
  for (const item of items) {
    await bookmarksApi.move(item.id, { parentId: toId, index: index++ });
  }
}

/**
 * Finishes a switch that was interrupted, e.g. because the browser was closed.
 */
export async function resumeInterruptedSwitch(bookmarksApi = chrome.bookmarks) {
  if (switchInProgress) {
    return { resumed: false, reason: 'busy' };
  }

  switchInProgress = true;
  try {
    const { containerFolderId, activeBarId } =
      await ensureInitialized(bookmarksApi);
    const pending = await findPendingSwitch(containerFolderId, bookmarksApi);
    if (!pending) {
      return { resumed: false, reason: 'nothing_pending' };
    }
    if (isWithinGracePeriod(pending.marker)) {
      return { resumed: false, reason: 'busy' };
    }
    await completeSwitch(pending.folder, activeBarId, bookmarksApi);
    return { resumed: true, activeBarId: pending.folder.id };
  } finally {
    switchInProgress = false;
  }
}

/**
 * Switches the active Bookmarks Bar to targetBarId in a sync-safe manner.
 * Preserves all nested folder structures intact using native bookmark moves,
 * and updates the in-tree marker so all synced devices (Windows/Mac) immediately know
 * which bar is active. Before anything is moved, a pending marker is placed in the
 * target folder so that an interrupted switch can be finished later.
 */
export async function switchToBar(
  targetBarId,
  bookmarksApi = chrome.bookmarks
) {
  if (switchInProgress) {
    return { switched: false, reason: 'busy' };
  }

  switchInProgress = true;
  try {
    let { containerFolderId, activeBarId } =
      await ensureInitialized(bookmarksApi);

    // Finish an interrupted switch first, otherwise two bars would get mixed
    const pending = await findPendingSwitch(containerFolderId, bookmarksApi);
    if (pending) {
      if (isWithinGracePeriod(pending.marker)) {
        return { switched: false, reason: 'busy' };
      }
      await completeSwitch(pending.folder, activeBarId, bookmarksApi);
      activeBarId = pending.folder.id;
    }

    if (targetBarId === activeBarId) {
      return { switched: false, reason: 'already_active' };
    }

    const targetFolder = await getFolderIfExists(targetBarId, bookmarksApi);
    if (!targetFolder || targetFolder.parentId !== containerFolderId) {
      throw new Error('Die ausgewählte Lesezeichenleiste existiert nicht mehr.');
    }

    // Clean up any stray marker that shouldn't be in the visible bar
    const { bookmarksBarId } = await getSystemFolderIds(bookmarksApi);
    const barChildren = await bookmarksApi.getChildren(bookmarksBarId);
    for (const child of barChildren.filter(isInternalMarker)) {
      await bookmarksApi.remove(child.id);
    }

    // If no folder is marked active (e.g., user deleted the active folder manually)
    // and the bar is non-empty, back up current items into a dedicated folder.
    if (!activeBarId && barChildren.some((c) => !isInternalMarker(c))) {
      const backupFolder = await bookmarksApi.create({
        parentId: containerFolderId,
        title: `${DEFAULT_BAR_NAME} (Gesichert)`,
      });
      await placeActiveMarker(backupFolder.id, bookmarksApi);
      activeBarId = backupFolder.id;
    }

    await bookmarksApi.create({
      parentId: targetFolder.id,
      title: PENDING_MARKER_TITLE,
      url: PENDING_MARKER_URL,
    });
    await completeSwitch(targetFolder, activeBarId, bookmarksApi);

    return {
      switched: true,
      activeBarId: targetBarId,
      activeBarTitle: targetFolder.title,
    };
  } finally {
    switchInProgress = false;
  }
}

/**
 * Creates a new empty bar folder inside the container folder.
 */
export async function createBar(title, bookmarksApi = chrome.bookmarks) {
  const trimmed = (title || '').trim();
  if (!trimmed) {
    throw new Error('Bitte gib einen Namen für die neue Leiste ein.');
  }

  const { containerFolderId } = await ensureInitialized(bookmarksApi);

  return bookmarksApi.create({
    parentId: containerFolderId,
    title: trimmed,
  });
}
