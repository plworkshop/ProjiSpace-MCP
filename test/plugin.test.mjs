import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createDemo } from '../scripts/create-demo.mjs';
import { locateDataDirectory } from '../src/workspace.mjs';

const entrypoint = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const configScript = fileURLToPath(new URL('../scripts/print-config.mjs', import.meta.url));
const atlas = '10000000-0000-4000-8000-000000000001';
const landing = '10000000-0000-4000-8000-000000000002';

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'projispace-plugin-'));
  const directory = path.join(root, 'Workspace Тест');
  const clients = [];
  createDemo(directory);
  t.after(async () => {
    for (const client of clients) await client.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, directory, async connect(args = ['--data-dir', directory], env, nodeArgs = []) {
    const client = new Client({ name: 'projispace-test', version: '1.0.0' });
    clients.push(client);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [...nodeArgs, entrypoint, ...args], env }));
    return client;
  } };
}

async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(result.isError, undefined, result.content[0]?.text);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  return result.structuredContent;
}

async function fails(client, name, args, pattern) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, pattern);
}

test('read-only MCP lists projects, calendar and references without exposing disk paths', async t => {
  const { connect } = fixture(t);
  const client = await connect();
  assert.match(client.getInstructions(), /read-only/);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ['list_projects', 'get_project', 'list_agenda', 'list_references', 'search_workspace_references',
    'pick_project_for_today', 'search_reference_images']);
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint));

  const firstPage = await call(client, 'list_projects', { limit: 1 });
  assert.equal(firstPage.items[0].id, atlas);
  assert.equal(firstPage.nextOffset, 1);
  const secondPage = await call(client, 'list_projects', { limit: 1, offset: firstPage.nextOffset });
  assert.equal(secondPage.items[0].id, landing);
  assert.equal(secondPage.nextOffset, null);
  const search = await call(client, 'list_projects', { query: 'ЛЕНДИНГ', parentId: atlas, status: 'planned' });
  assert.equal(search.items[0].parentName, 'Atlas Studio');

  const project = await call(client, 'get_project', { projectId: atlas });
  assert.equal(project.subprojectCount, 1);
  assert.equal(project.referenceCount, 2);
  assert.equal(project.dates[1].date, '2026-12-10');
  assert.match(project.description, /initial identity/);

  const agenda = await call(client, 'list_agenda', { projectId: atlas, from: '2026-11-27', through: '2026-12-03' });
  assert.deepEqual(agenda.items.map(item => item.kind), ['milestone']);
  const complete = await call(client, 'list_agenda', { through: '2026-11-27', includeCompleted: true });
  assert.equal(complete.items[0].completed, true);

  const refs = await call(client, 'list_references', { projectId: atlas });
  assert.equal(refs.items[0].fileName, 'moodboard.png');
  assert.equal(refs.items[0].url, null);
  assert.equal(refs.items[1].clipText, null);
  const clips = await call(client, 'list_references', { projectId: atlas, includeClipText: true });
  assert.match(clips.items[1].clipText, /headline/);
  const matches = await call(client, 'search_workspace_references', { query: 'HEADLINE' });
  assert.equal(matches.items[0].projectName, 'Atlas Studio');
  assert.equal(matches.items[0].clipText, null);
  assert.deepEqual((await call(client, 'search_workspace_references', { query: 'headline', projectId: landing })).items, []);
  await fails(client, 'get_project', { projectId: 'unknown' }, /Project not found/);
});

test('write MCP persists project, status, calendar and reference changes across connections', async t => {
  const { connect, directory } = fixture(t);
  const writer = await connect(['--data-dir', directory, '--write']);
  const { tools } = await writer.listTools();
  assert.equal(tools.length, 16);
  assert.equal(tools.find(tool => tool.name === 'create_project').annotations.idempotentHint, false);
  assert.equal(tools.find(tool => tool.name === 'save_reference').inputSchema.properties.url.type, 'string');

  const parent = await call(writer, 'create_project', { name: ' Website refresh ', description: 'A new brief' });
  assert.equal(parent.name, 'Website refresh');
  assert.equal(parent.status, 'planned');
  const child = await call(writer, 'create_project', { name: 'Wireframes', parentId: parent.id });
  assert.equal(child.parentId, parent.id);
  const firstChange = await call(writer, 'set_project_status', { projectId: child.id, status: 'in_progress' });
  const repeatChange = await call(writer, 'set_project_status', { projectId: child.id, status: 'in_progress' });
  assert.equal(firstChange.changed, true);
  assert.equal(repeatChange.changed, false);
  assert.equal(firstChange.project.updatedAt, repeatChange.project.updatedAt);

  const entry = await call(writer, 'add_plan_entry', { projectId: child.id, kind: 'milestone', date: '2028-02-29', title: 'Design review' });
  const edited = await call(writer, 'update_plan_entry', { projectId: child.id, entryId: entry.id, completed: true, date: '2028-03-01' });
  assert.equal(edited.completed, true);
  assert.equal(edited.date, '2028-03-01');
  await call(writer, 'add_plan_entry', { projectId: child.id, kind: 'note', date: '2028-03-02', title: 'Share review notes.' });

  const saved = await call(writer, 'save_reference', { projectId: child.id, url: 'https://EXAMPLE.COM' });
  const dupe = await call(writer, 'save_reference', { projectId: child.id, url: 'https://example.com/' });
  assert.equal(saved.created, true);
  assert.equal(dupe.created, false);
  assert.equal(saved.reference.id, dupe.reference.id);

  const reader = await connect();
  assert.equal((await call(reader, 'get_project', { projectId: child.id })).status, 'in_progress');
  assert.equal((await call(reader, 'list_agenda', { projectId: child.id, includeCompleted: true })).items.length, 2);
  assert.equal((await call(reader, 'list_references', { projectId: child.id })).items[0].url, 'https://example.com/');
});

test('validates writes, rolls back failures and serializes concurrent note creation', async t => {
  const { connect, directory } = fixture(t);
  const args = ['--data-dir', directory, '--write'];
  const writer = await connect(args);
  const secondWriter = await connect(args);
  await fails(writer, 'create_project', { name: 'Invalid nesting', parentId: landing }, /top-level project/);
  await fails(writer, 'add_plan_entry', { projectId: atlas, kind: 'deadline', date: '2026-12-11', title: 'Second deadline' }, /already has a deadline/);
  await fails(writer, 'add_plan_entry', { projectId: atlas, kind: 'milestone', date: '2026-02-29', title: 'Invalid date' }, /invalid/i);
  await fails(writer, 'add_plan_entry', { projectId: atlas, kind: 'milestone', date: '2026-12-01', title: 'a'.repeat(121) }, /120 characters/);
  const deadline = (await call(writer, 'list_agenda', { projectId: atlas, kind: 'deadline' })).items[0];
  await fails(writer, 'update_plan_entry', { projectId: atlas, entryId: deadline.id, date: '2026-11-01' }, /on or after/);
  await fails(writer, 'update_plan_entry', { projectId: landing, entryId: deadline.id, completed: true }, /selected project/);
  await fails(writer, 'save_reference', { projectId: atlas, url: 'https://user:secret@example.com/' }, /without embedded credentials/);
  await fails(writer, 'list_agenda', { from: '2026-12-01', through: '2026-11-01' }, /on or before/);

  const request = { projectId: atlas, kind: 'note', date: '2026-12-01', title: 'One note' };
  const results = await Promise.all([writer, secondWriter].map(client => client.callTool({ name: 'add_plan_entry', arguments: request })));
  assert.equal(results.filter(result => result.isError).length, 1);
  const notes = await call(writer, 'list_agenda', { projectId: atlas, kind: 'note' });
  assert.equal(notes.items.length, 1);
  await fails(writer, 'update_plan_entry', { projectId: atlas, entryId: notes.items[0].id, completed: true }, /completion status/);
  assert.equal((await call(writer, 'list_agenda', { projectId: atlas, kind: 'deadline' })).items[0].date, '2026-12-10');
});

test('startup leaves missing and incompatible workspaces alone', t => {
  const { root } = fixture(t);
  const directory = path.join(root, 'empty');
  mkdirSync(directory);
  const result = spawnSync(process.execPath, [entrypoint, '--data-dir', directory, '--write'], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /No sidequest.sqlite/);
  assert.equal(result.stdout, '');
  const file = path.join(directory, 'sidequest.sqlite');
  assert.equal(existsSync(file), false);
  new DatabaseSync(file).close();
  const incompatible = spawnSync(process.execPath, [entrypoint, '--data-dir', directory], { encoding: 'utf8', timeout: 10000 });
  assert.equal(incompatible.status, 1);
  assert.match(incompatible.stderr, /schema/);
});

test('organizes a project and adds a repeatable set of milestones', async t => {
  const { connect, directory } = fixture(t);
  const writer = await connect(['--data-dir', directory, '--write']);
  const details = { projectId: landing, name: '  Landing page  ', category: 'Production', pinned: true };
  const first = await call(writer, 'update_project_details', details);
  assert.equal(first.changed, true);
  assert.equal(first.project.name, 'Landing page');
  assert.equal(first.project.parentId, atlas);
  assert.equal(first.project.pinned, true);
  assert.equal(first.project.category, 'Production');
  assert.equal((await call(writer, 'update_project_details', details)).changed, false);
  assert.match((await call(writer, 'get_project', { projectId: landing })).description, /Спроектировать/);

  const milestones = [{ date: '2026-12-03', title: 'Review two creative directions' },
    { date: '2026-12-05', title: 'Present the updated concept' }];
  const args = { projectId: atlas, milestones };
  const planned = await call(writer, 'add_project_milestones', args);
  assert.deepEqual(planned.items.map(item => item.created), [false, true]);
  const retry = await call(writer, 'add_project_milestones', args);
  assert.deepEqual(retry.items.map(item => item.created), [false, false]);
  assert.deepEqual(retry.items.map(item => item.entry.id), planned.items.map(item => item.entry.id));

  await fails(writer, 'add_project_milestones', { projectId: landing, milestones: [milestones[0],
    { date: '2026-02-30', title: 'Invalid date' }] }, /invalid/i);
  assert.deepEqual((await call(writer, 'list_agenda', { projectId: landing })).items, []);
});

test('generated JSON launches on a path with spaces and non-ASCII characters', async t => {
  const { directory } = fixture(t);
  const generated = spawnSync(process.execPath, [configScript, '--data-dir', directory, '--write'], { encoding: 'utf8' });
  assert.equal(generated.status, 0, generated.stderr);
  const server = JSON.parse(generated.stdout).mcpServers.projispace;
  assert.deepEqual(server.args, [entrypoint, '--data-dir', directory, '--write']);
  const client = new Client({ name: 'config-example-test', version: '1.0.0' });
  try {
    await client.connect(new StdioClientTransport(server));
    const projects = await call(client, 'list_projects');
    assert.equal(projects.items[0].name, 'Atlas Studio');
    assert.equal((await client.listTools()).tools.length, 16);
  } finally {
    await client.close();
  }
});

test('resolves the macOS ProjiSpace profile and an explicit storage relocation', t => {
  const { root, directory } = fixture(t);
  const home = path.join(root, 'mac home');
  const location = { platform: 'darwin', home };
  const profile = path.join(home, 'Library', 'Application Support', 'Projector');
  assert.equal(locateDataDirectory(location), path.join(profile, 'data'));
  mkdirSync(profile, { recursive: true });
  writeFileSync(path.join(profile, 'storage-location.json'), JSON.stringify({ directory, pendingPath: null }));
  assert.equal(locateDataDirectory(location), directory);
});

test('recommends one actionable project and skips previous recommendations', async t => {
  const { connect, directory } = fixture(t);
  const writer = await connect(['--data-dir', directory, '--write']);
  const paused = await call(writer, 'create_project', { name: 'Paused', status: 'paused' });
  const future = await call(writer, 'create_project', { name: 'Wait for kickoff' });
  await call(writer, 'update_project_brief', { projectId: paused.id, deadline: '2026-12-01' });
  await call(writer, 'update_project_brief', { projectId: future.id, startDate: '2026-12-20' });
  const reader = await connect();
  const first = await call(reader, 'pick_project_for_today', { date: '2026-12-11' });
  assert.equal(first.project.id, atlas);
  assert.equal(first.reason, 'overdue_deadline');
  assert.equal(first.nextAction.date, '2026-12-10');
  assert.equal(first.remaining, 1);
  const next = await call(reader, 'pick_project_for_today', { date: '2026-12-11', skipProjectIds: [atlas] });
  assert.equal(next.project.id, landing);
  assert.equal(next.remaining, 0);
  const done = await call(reader, 'pick_project_for_today', { date: '2026-12-11', skipProjectIds: [atlas, landing] });
  assert.equal(done.project, null);
});

test('saves a formatted brief and dates together while preserving the existing project', async t => {
  const { connect, directory } = fixture(t);
  using db = new DatabaseSync(path.join(directory, 'sidequest.sqlite'));
  db.prepare('UPDATE projects SET description = ?, descriptionHtml = ? WHERE id = ?')
    .run('Existing description', '<p><strong>Existing description</strong></p>', atlas);
  const writer = await connect(['--data-dir', directory, '--write']);
  const args = { projectId: atlas, description: 'Design a new homepage.', brief: 'Audience: design teams\nDeliverable: a <homepage>',
    startDate: '2026-12-12', deadline: '2026-12-20' };
  const result = await call(writer, 'update_project_brief', args);
  assert.equal(result.start.date, '2026-12-12');
  assert.equal(result.start.completed, true);
  assert.equal(result.deadline.id, '20000000-0000-4000-8000-000000000003');
  assert.equal((await call(writer, 'update_project_brief', args)).textChanged, false);
  const before = db.prepare('SELECT description, descriptionHtml FROM projects WHERE id = ?').get(atlas);
  assert.match(before.descriptionHtml, /^<p><strong>Existing description<\/strong><\/p><p>Design a new homepage\.<\/p><h2>Brief<\/h2>/);
  assert.match(before.descriptionHtml, /&lt;homepage&gt;/);
  await fails(writer, 'update_project_brief', { projectId: atlas, description: 'Invalid write', deadline: '2026-12-11' }, /on or after/);
  assert.deepEqual(db.prepare('SELECT description, descriptionHtml FROM projects WHERE id = ?').get(atlas), before);
  const replaced = await call(writer, 'update_project_brief', { projectId: atlas, description: 'New brief', replaceText: true });
  assert.equal(replaced.deadline.date, '2026-12-20');
  assert.equal((await call(writer, 'get_project', { projectId: atlas })).description, 'New brief');
});

test('searches for supported Commons images and stores photo files with source links', async t => {
  const { connect, directory } = fixture(t);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRJcAAAAASUVORK5CYII=';
  const mock = async function fetchCommons(input) {
    const url = new URL(input);
    if (url.hostname === 'commons.wikimedia.org') {
      const images = [42, 43, 44].map(pageid => ({ pageid, index: pageid, title: `File:Building ${pageid}.png`, imageinfo: [{
        mediatype: 'BITMAP', mime: 'image/png', descriptionurl: `https://commons.wikimedia.org/wiki/File:Building_${pageid}.png`,
        thumburl: pageid === 43 ? 'https://example.invalid/unsafe.png' : `https://upload.wikimedia.org/wikipedia/commons/${pageid}.png`,
        extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' } },
      }] }));
      return Response.json({ query: { pages: images } });
    }
    if (url.hostname !== 'upload.wikimedia.org') throw new Error('Unexpected host');
    const bytes = url.pathname.endsWith('42.png') ? Buffer.from('__PNG__', 'base64') : Buffer.from('not an image');
    return new Response(bytes, { headers: { 'content-type': 'image/png' } });
  };
  const source = `globalThis.fetch = ${mock.toString().replace('__PNG__', png)};`;
  const writer = await connect(['--data-dir', directory, '--write'], undefined,
    ['--import', `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`]);
  const { tools } = await writer.listTools();
  assert.equal(tools.find(tool => tool.name === 'search_reference_images').annotations.openWorldHint, true);
  const search = await call(writer, 'search_reference_images', { query: 'Bauhaus buildings' });
  assert.deepEqual(search.items.map(image => image.pageId), [42, 44]);
  const saved = await call(writer, 'save_reference_images', { projectId: landing, pageIds: [42, 43, 44, 99, 42] });
  assert.equal(saved.items.length, 1);
  assert.equal(saved.items[0].created, true);
  assert.equal(saved.items[0].image.title, 'Building 42.png');
  assert.equal(saved.items[0].license, 'CC BY-SA 4.0');
  assert.deepEqual(saved.failed.map(image => image.pageId), [43, 44, 99]);
  const again = await call(writer, 'save_reference_images', { projectId: landing, pageIds: [42] });
  assert.equal(again.items[0].created, false);
  const refs = await call(writer, 'list_references', { projectId: landing });
  assert.deepEqual(refs.items.map(item => item.kind), ['link', 'image']);
  assert.equal(refs.items[0].url, 'https://commons.wikimedia.org/wiki/File:Building_42.png');
  const db = new DatabaseSync(path.join(directory, 'sidequest.sqlite'), { readOnly: true });
  try {
    const file = db.prepare('SELECT storedName, url FROM project_references WHERE id = ?').get(saved.items[0].image.id);
    assert.equal(file.url, `/api/files/${saved.items[0].image.id}`);
    assert.deepEqual(readFileSync(path.join(directory, 'files', file.storedName)), Buffer.from(png, 'base64'));
  } finally {
    db.close();
  }
});

test('discovers the configured Windows workspace and detects a pending move', { skip: process.platform !== 'win32' }, async t => {
  const { root, directory, connect } = fixture(t);
  const profile = path.join(root, 'Projector');
  const config = path.join(profile, 'storage-location.json');
  mkdirSync(profile);
  writeFileSync(config, JSON.stringify({ directory, pendingPath: null }));
  const reader = await connect([], { APPDATA: root });
  assert.equal((await call(reader, 'list_projects')).items.length, 2);

  writeFileSync(config, JSON.stringify({ directory, pendingPath: path.join(root, 'moved') }));
  await fails(reader, 'list_projects', {}, /finish its storage move/);
  const result = spawnSync(process.execPath, [entrypoint], { env: { ...process.env, APPDATA: root }, encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /finish its storage move/);
  writeFileSync(config, JSON.stringify({ directory: path.join(root, 'moved'), pendingPath: null }));
  await fails(reader, 'list_projects', {}, /changed its storage folder/);
});
