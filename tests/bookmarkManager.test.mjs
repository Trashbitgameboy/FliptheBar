import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACTIVE_MARKER_TITLE,
  ACTIVE_MARKER_URL,
  CONTAINER_FOLDER_NAME,
  DEFAULT_BAR_NAME,
  PENDING_MARKER_TITLE,
  PENDING_MARKER_URL,
  createBar,
  ensureInitialized,
  getSwitcherState,
  isActiveMarker,
  isInternalMarker,
  resumeInterruptedSwitch,
  switchToBar,
} from '../src/bookmarkManager.js';

function createMockBookmarksApi(startId = 100) {
  let nextId = startId;
  let now = 1_700_000_000_000;
  const nodes = new Map();

  nodes.set('0', { id: '0', title: '', children: ['1', '2'] });
  nodes.set('1', {
    id: '1',
    parentId: '0',
    title: 'Lesezeichenleiste',
    folderType: 'bookmarks-bar',
    children: [],
  });
  nodes.set('2', {
    id: '2',
    parentId: '0',
    title: 'Weitere Lesezeichen',
    folderType: 'other',
    children: [],
  });

  const buildTreeNode = (id) => {
    const node = nodes.get(id);
    if (!node) return null;
    const copy = { ...node };
    if (Array.isArray(node.children)) {
      copy.children = node.children.map(buildTreeNode);
    }
    return copy;
  };

  return {
    async getTree() {
      return [buildTreeNode('0')];
    },
    async get(id) {
      const node = nodes.get(id);
      if (!node) throw new Error(`Not found: ${id}`);
      return [{ ...node }];
    },
    async getChildren(id) {
      const node = nodes.get(id);
      if (!node || !Array.isArray(node.children)) return [];
      return node.children.map((cid) => ({ ...nodes.get(cid) }));
    },
    async create({ parentId, title, url, index, dateAdded }) {
      const parent = nodes.get(parentId);
      if (!parent || !Array.isArray(parent.children)) {
        throw new Error(`Invalid parent: ${parentId}`);
      }
      const id = String(nextId++);
      const newNode = url
        ? { id, parentId, title, url, dateAdded: dateAdded ?? (now += 1000) }
        : {
            id,
            parentId,
            title,
            dateAdded: dateAdded ?? (now += 1000),
            children: [],
          };
      nodes.set(id, newNode);
      if (typeof index === 'number') {
        parent.children.splice(index, 0, id);
      } else {
        parent.children.push(id);
      }
      return { ...newNode };
    },
    async move(id, { parentId, index }) {
      const node = nodes.get(id);
      if (!node) throw new Error(`Not found: ${id}`);
      const oldParent = nodes.get(node.parentId);
      oldParent.children = oldParent.children.filter((cid) => cid !== id);

      const newParent = nodes.get(parentId);
      node.parentId = parentId;
      if (typeof index === 'number') {
        newParent.children.splice(index, 0, id);
      } else {
        newParent.children.push(id);
      }
      return { ...node };
    },
    async remove(id) {
      const node = nodes.get(id);
      if (!node) return;
      const parent = nodes.get(node.parentId);
      if (parent) {
        parent.children = parent.children.filter((cid) => cid !== id);
      }
      nodes.delete(id);
    },
  };
}

/**
 * Simulates Chrome Sync replicating a bookmark tree from Mac to Windows,
 * where Windows assigns completely different numeric IDs to every synced node!
 */
async function syncTreeToSecondDevice(sourceApi, targetStartId = 5000) {
  const targetApi = createMockBookmarksApi(targetStartId);
  const [sourceRoot] = await sourceApi.getTree();

  async function copyChildren(sourceChildren, targetParentId) {
    for (const child of sourceChildren) {
      const created = await targetApi.create({
        parentId: targetParentId,
        title: child.title,
        url: child.url,
        dateAdded: child.dateAdded,
      });
      if (Array.isArray(child.children) && child.children.length > 0) {
        await copyChildren(child.children, created.id);
      }
    }
  }

  await copyChildren(sourceRoot.children[0].children, '1');
  await copyChildren(sourceRoot.children[1].children, '2');
  return targetApi;
}

test('Mac -> Windows sync with completely different numeric IDs preserves active bar and nested folders', async () => {
  const macApi = createMockBookmarksApi(100);

  // Existing bookmarks + nested folder structure in Bookmarks Bar
  await macApi.create({
    parentId: '1',
    title: 'Google',
    url: 'https://google.com',
  });
  const nestedFolder = await macApi.create({
    parentId: '1',
    title: 'Dev Tools',
  });
  await macApi.create({
    parentId: nestedFolder.id,
    title: 'MDN',
    url: 'https://developer.mozilla.org',
  });

  await ensureInitialized(macApi);
  const workBarMac = await createBar('Arbeit', macApi);
  await macApi.create({
    parentId: workBarMac.id,
    title: 'Jira',
    url: 'https://jira.example.com',
  });
  const privateBarMac = await createBar('Privat', macApi);
  await macApi.create({
    parentId: privateBarMac.id,
    title: 'YouTube',
    url: 'https://youtube.com',
  });

  // Mac switches from Standard -> Arbeit
  const macSwitch = await switchToBar(workBarMac.id, macApi);
  assert.equal(macSwitch.switched, true);
  assert.equal(macSwitch.activeBarTitle, 'Arbeit');

  // Replicate bookmark tree to Windows (with different IDs starting at 5000)
  const windowsApi = await syncTreeToSecondDevice(macApi, 5000);

  // Windows immediately recognizes "Arbeit" is active without any local storage!
  const winState1 = await getSwitcherState(windowsApi);
  const winActive = winState1.bars.find((b) => b.isActive);
  assert.equal(winActive?.title, 'Arbeit');
  assert.equal(winActive?.itemCount, 1);

  // Windows switches from Arbeit -> Privat
  const winPrivate = winState1.bars.find((b) => b.title === 'Privat');
  await switchToBar(winPrivate.id, windowsApi);

  // Verify Bookmarks Bar now has Privat, Arbeit has Jira, Standard still has Google + Dev Tools/MDN
  assert.deepEqual(
    (await windowsApi.getChildren('1')).map((b) => b.title),
    ['YouTube']
  );

  const winState2 = await getSwitcherState(windowsApi);
  const winStandard = winState2.bars.find((b) => b.title === DEFAULT_BAR_NAME);
  const winWork = winState2.bars.find((b) => b.title === 'Arbeit');

  const workChildren = (await windowsApi.getChildren(winWork.id)).filter(
    (c) => !isActiveMarker(c)
  );
  assert.deepEqual(
    workChildren.map((b) => b.title),
    ['Jira']
  );

  const standardChildren = (
    await windowsApi.getChildren(winStandard.id)
  ).filter((c) => !isActiveMarker(c));
  assert.deepEqual(
    standardChildren.map((b) => b.title),
    ['Google', 'Dev Tools']
  );

  // Verify nested folder structure inside Standard remained 100% intact
  const devToolsChildren = await windowsApi.getChildren(standardChildren[1].id);
  assert.deepEqual(
    devToolsChildren.map((b) => b.title),
    ['MDN']
  );
});

test('self-heals duplicate markers created by offline sync race', async () => {
  const api = createMockBookmarksApi();
  const { activeBarId: standardId } = await ensureInitialized(api);
  const workBar = await createBar('Arbeit', api);
  await api.create({
    parentId: workBar.id,
    title: 'Slack',
    url: 'https://slack.com',
  });

  // Simulate sync race: stale marker appears inside Arbeit (which has real items)
  await api.create({
    parentId: workBar.id,
    title: ACTIVE_MARKER_TITLE,
    url: ACTIVE_MARKER_URL,
  });

  const state = await getSwitcherState(api);
  const activeBars = state.bars.filter((b) => b.isActive);
  assert.equal(activeBars.length, 1);
  assert.equal(activeBars[0].id, standardId);

  // Stale marker in Arbeit should be removed
  const workChildren = await api.getChildren(workBar.id);
  assert.equal(workChildren.some(isActiveMarker), false);
});

test('cleans up duplicate empty container folders created offline on two devices', async () => {
  const api = createMockBookmarksApi();
  await ensureInitialized(api);

  // Simulate second device creating an empty duplicate container folder before sync
  await api.create({
    parentId: '2',
    title: CONTAINER_FOLDER_NAME,
  });

  await ensureInitialized(api);
  const otherChildren = await api.getChildren('2');
  const containers = otherChildren.filter(
    (n) => !n.url && n.title === CONTAINER_FOLDER_NAME
  );
  assert.equal(containers.length, 1);
});

test('backs up current bookmarks if active bar folder was deleted externally', async () => {
  const api = createMockBookmarksApi();
  await api.create({
    parentId: '1',
    title: 'Wichtig',
    url: 'https://important.example.com',
  });

  const { activeBarId: standardId } = await ensureInitialized(api);
  const workBar = await createBar('Arbeit', api);
  await api.remove(standardId);

  const res = await switchToBar(workBar.id, api);
  assert.equal(res.switched, true);

  const state = await getSwitcherState(api);
  const backupBar = state.bars.find((b) => b.title.includes('Gesichert'));
  assert.ok(backupBar);
  assert.equal(backupBar.itemCount, 1);
});

/**
 * Two bars with three items each; "Standard" is active. Every write is counted,
 * and writes beyond failAfter throw, as if the browser had been closed.
 */
async function createInterruptibleSetup() {
  const api = createMockBookmarksApi();
  for (const title of ['S1', 'S2', 'S3']) {
    await api.create({ parentId: '1', title, url: `https://${title}.example` });
  }
  const { activeBarId: standardId } = await ensureInitialized(api);
  const work = await createBar('Arbeit', api);
  const other = await createBar('Privat', api);
  for (const title of ['A1', 'A2', 'A3']) {
    await api.create({
      parentId: work.id,
      title,
      url: `https://${title}.example`,
    });
  }

  const control = { writes: 0, failAfter: Infinity };
  for (const method of ['create', 'move', 'remove']) {
    const original = api[method];
    api[method] = async (...args) => {
      if (control.writes >= control.failAfter) throw new Error('interrupted');
      control.writes++;
      return original(...args);
    };
  }

  const titles = async (id) =>
    (await api.getChildren(id))
      .filter((c) => !isInternalMarker(c))
      .map((c) => c.title);
  return { api, control, titles, standardId, work, other };
}

test('an interruption after any single write never mixes two bars', async () => {
  const dry = await createInterruptibleSetup();
  await switchToBar(dry.work.id, dry.api);
  const totalWrites = dry.control.writes;
  assert.ok(totalWrites >= 9);

  for (let failAfter = 0; failAfter < totalWrites; failAfter++) {
    // Recovery on next start
    const a = await createInterruptibleSetup();
    a.control.failAfter = failAfter;
    await assert.rejects(switchToBar(a.work.id, a.api), /interrupted/);
    a.control.failAfter = Infinity;
    const { resumed } = await resumeInterruptedSwitch(a.api);
    assert.equal(resumed, failAfter > 0);
    if (!resumed) await switchToBar(a.work.id, a.api);
    assert.deepEqual(await a.titles('1'), ['A1', 'A2', 'A3']);
    assert.deepEqual(await a.titles(a.standardId), ['S1', 'S2', 'S3']);
    assert.deepEqual(await a.titles(a.work.id), []);
    const markers = (await a.api.getChildren(a.work.id)).filter(
      isInternalMarker
    );
    assert.equal(markers.length, 1);
    assert.ok(isActiveMarker(markers[0]));

    // Recovery when the user picks a third bar right away
    const b = await createInterruptibleSetup();
    b.control.failAfter = failAfter;
    await assert.rejects(switchToBar(b.work.id, b.api), /interrupted/);
    b.control.failAfter = Infinity;
    await switchToBar(b.other.id, b.api);
    assert.deepEqual(await b.titles('1'), []);
    assert.deepEqual(await b.titles(b.standardId), ['S1', 'S2', 'S3']);
    assert.deepEqual(await b.titles(b.work.id), ['A1', 'A2', 'A3']);
  }
});

test('leaves a fresh pending switch alone, since another device may be running it', async () => {
  const { api, titles, work, other } = await createInterruptibleSetup();
  await api.create({
    parentId: work.id,
    title: PENDING_MARKER_TITLE,
    url: PENDING_MARKER_URL,
    dateAdded: Date.now(),
  });

  assert.equal((await resumeInterruptedSwitch(api)).reason, 'busy');
  assert.equal((await switchToBar(other.id, api)).reason, 'busy');
  assert.deepEqual(await titles('1'), ['S1', 'S2', 'S3']);
});
