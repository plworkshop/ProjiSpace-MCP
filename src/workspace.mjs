import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const statuses = ['planned', 'in_progress', 'paused', 'completed'];
export const planningKinds = ['start', 'milestone', 'deadline', 'note'];
export class WorkspaceError extends Error {}

const projectFields = `p.id, p.parentId, parent.name AS parentName, p.name,
  p.category, p.status, p.pinned, p.updatedAt`;
const projectParents = 'FROM projects p LEFT JOIN projects parent ON parent.id = p.parentId';
const projectPriority = 'LEFT JOIN project_priority priority ON priority.projectId = p.id';
const projectOrder = 'ORDER BY priority.position IS NULL, priority.position, p.createdAt, p.rowid';
const projectRow = row => ({ ...row, pinned: Boolean(row.pinned) });
const planRow = row => ({ ...row, completed: Boolean(row.completed) });

export function locateDataDirectory({ platform = process.platform, appData = process.env.APPDATA, home = homedir() } = {}) {
  const appDataDirectory = platform === 'darwin' ? path.join(home, 'Library', 'Application Support')
    : platform === 'win32' ? appData : null;
  if (!appDataDirectory) {
    throw new WorkspaceError('Pass --data-dir with the folder containing sidequest.sqlite.');
  }
  const profile = path.join(appDataDirectory, 'Projector');
  const configFile = path.join(profile, 'storage-location.json');
  try {
    const { directory, pendingPath } = JSON.parse(readFileSync(configFile, 'utf8'));
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) {
      throw new WorkspaceError('ProjiSpace has an invalid storage path. Pass --data-dir explicitly.');
    }
    if (pendingPath) {
      throw new WorkspaceError('Open ProjiSpace to finish its storage move before starting the connector.');
    }
    return directory;
  } catch (error) {
    if (error.code === 'ENOENT') return path.join(profile, 'data');
    if (error instanceof SyntaxError) {
      throw new WorkspaceError('ProjiSpace storage settings could not be read. Pass --data-dir explicitly.');
    }
    throw error;
  }
}

function page(rows, { limit, offset }, map = row => row) {
  return {
    items: rows.slice(0, limit).map(map),
    nextOffset: rows.length > limit ? offset + limit : null,
  };
}

function paragraphs(text) {
  if (!text) return '';
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replace(/\r\n?/g, '\n')
    .split('\n\n').map(paragraph => `<p>${paragraph.replaceAll('\n', '<br>')}</p>`).join('');
}

function todayPriority(entry, date) {
  if (entry.kind === 'deadline' && entry.date < date) return [0, 'overdue_deadline'];
  if (entry.kind === 'deadline' && entry.date === date) return [1, 'deadline_today'];
  if (entry.kind === 'milestone' && entry.date < date) return [2, 'overdue_milestone'];
  if (entry.kind === 'milestone' && entry.date === date) return [3, 'milestone_today'];
  if (entry.kind === 'start') return [6, 'ready_to_start'];
  return entry.kind === 'deadline' ? [4, 'upcoming_deadline'] : [5, 'upcoming_milestone'];
}

export function openWorkspace(dataDirectory, writable = false) {
  const databaseFile = path.join(dataDirectory, 'sidequest.sqlite');
  if (!statSync(databaseFile, { throwIfNoEntry: false })?.isFile()) {
    throw new WorkspaceError(`No sidequest.sqlite found in ${dataDirectory}. Check the ProjiSpace storage folder.`);
  }
  const db = new DatabaseSync(databaseFile, { readOnly: !writable, timeout: 3000 });
  try {
    // Verify the app has already initialized the compatible schema. The connector never migrates it.
    db.prepare(`SELECT ${projectFields}, p.createdAt, p.description, p.art, p.coverId,
        p.descriptionHtml, pp.id, pp.kind, pp.date, pp.title, pp.completed,
        r.id, r.kind, r.title, r.url, r.fileName, r.mime, r.size, r.storedName, c.text, c.capturedAt
      ${projectParents}
      LEFT JOIN project_planning pp ON pp.projectId = p.id
      LEFT JOIN project_references r ON r.projectId = p.id
      LEFT JOIN reference_clips c ON c.referenceId = r.id
      ${projectPriority} ${projectOrder} LIMIT 0`).all();
  } catch (error) {
    db.close();
    if ([3, 8, 14].includes(error.errcode & 255)) {
      throw new WorkspaceError('Cannot access the ProjiSpace database or its SQLite sidecar files. Check filesystem access for the MCP client.', { cause: error });
    }
    throw new WorkspaceError('Cannot read this ProjiSpace workspace schema. Open it in ProjiSpace before connecting.', { cause: error });
  }

  db.function('search_key', { deterministic: true }, value => value.normalize('NFKC').toLowerCase());

  function requireProject(id) {
    const row = db.prepare(`SELECT ${projectFields} ${projectParents} WHERE p.id = ?`).get(id);
    if (!row) throw new WorkspaceError('Project not found. Search ProjiSpace again to get its current ID.');
    return projectRow(row);
  }

  function write(action) {
    if (!writable) throw new WorkspaceError('The connector is running in read-only mode.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function validatePlan(entry) {
    if (entry.kind === 'note') {
      if (entry.completed) throw new WorkspaceError('Calendar notes do not have a completion status.');
      const existing = db.prepare(`SELECT id FROM project_planning
        WHERE projectId = ? AND kind = 'note' AND date = ? AND id <> ?`)
        .get(entry.projectId, entry.date, entry.id);
      if (existing) throw new WorkspaceError('This project already has a note on that day. Find and edit the existing note.');
      return;
    }
    if (entry.title.length > 120) throw new WorkspaceError('A timeline item title can have up to 120 characters.');
    if (entry.kind === 'milestone') return;

    const anchors = db.prepare(`SELECT kind, date FROM project_planning
      WHERE projectId = ? AND kind IN ('start', 'deadline') AND id <> ?`).all(entry.projectId, entry.id);
    if (anchors.some(anchor => anchor.kind === entry.kind)) {
      throw new WorkspaceError(`This project already has a ${entry.kind} entry. Find and edit the existing entry.`);
    }
    if (anchors.some(anchor => entry.kind === 'start' ? entry.date > anchor.date : entry.date < anchor.date)) {
      throw new WorkspaceError('The project deadline must be on or after its start date.');
    }
  }

  function saveLink(projectId, url, title) {
    const existing = db.prepare(`SELECT id, projectId, kind, title, url FROM project_references
      WHERE projectId = ? AND kind = 'link' AND url = ? ORDER BY rowid LIMIT 1`).get(projectId, url.href);
    if (existing) return { reference: existing, created: false };
    const reference = { id: randomUUID(), projectId, kind: 'link', title: title ?? url.hostname, url: url.href };
    db.prepare(`INSERT INTO project_references (id, projectId, kind, title, url)
      VALUES (?, ?, 'link', ?, ?)`).run(reference.id, projectId, reference.title, reference.url);
    return { reference, created: true };
  }

  function referencesPage({ projectId, query, includeClipText, limit, offset }, showProject = false) {
    if (projectId) requireProject(projectId);
    const rows = db.prepare(`SELECT r.id, r.kind, r.title,
        CASE WHEN r.kind = 'link' THEN r.url END AS url, r.fileName, c.capturedAt,
        CASE WHEN @includeClipText = 1 THEN substr(c.text, 1, 2000) END AS clipText,
        CASE WHEN @includeClipText = 1 AND length(c.text) > 2000 THEN 1 ELSE 0 END AS clipTruncated
        ${showProject ? ', p.id AS projectId, p.name AS projectName' : ''}
      FROM project_references r JOIN projects p ON p.id = r.projectId
      LEFT JOIN reference_clips c ON c.referenceId = r.id
      WHERE (@projectId IS NULL OR r.projectId = @projectId)
        AND (@query IS NULL OR instr(search_key(r.title || ' ' || CASE WHEN r.kind = 'link' THEN r.url ELSE '' END
          || ' ' || coalesce(c.text, '')), search_key(@query)) > 0)
      ORDER BY r.rowid DESC LIMIT @limit OFFSET @offset`)
      .all({ projectId: projectId ?? null, query: query ?? null, includeClipText: Number(includeClipText), limit: limit + 1, offset });
    return page(rows, { limit, offset }, row => ({ ...row, clipTruncated: Boolean(row.clipTruncated) }));
  }

  function insertPlanEntry(projectId, kind, date, title) {
    const entry = { id: randomUUID(), projectId, kind, date, title, completed: false };
    validatePlan(entry);
    db.prepare(`INSERT INTO project_planning (id, projectId, kind, date, title, completed)
      VALUES (?, ?, ?, ?, ?, 0)`).run(entry.id, projectId, kind, date, title);
    return entry;
  }

  return {
    requireProject,

    listProjects({ query, status, parentId, limit, offset }) {
      const rows = db.prepare(`SELECT ${projectFields} ${projectParents} ${projectPriority}
        WHERE (@query IS NULL OR instr(search_key(p.name || ' ' || p.category || ' ' || p.description), search_key(@query)) > 0)
          AND (@status IS NULL OR p.status = @status)
          AND (@parentId IS NULL OR p.parentId = @parentId)
        ${projectOrder} LIMIT @limit OFFSET @offset`)
        .all({ query: query ?? null, status: status ?? null, parentId: parentId ?? null, limit: limit + 1, offset });
      return page(rows, { limit, offset }, projectRow);
    },

    getProject({ projectId, descriptionOffset }) {
      const row = db.prepare(`SELECT ${projectFields}, p.description,
          (SELECT count(*) FROM projects WHERE parentId = p.id) AS subprojectCount,
          (SELECT count(*) FROM project_references WHERE projectId = p.id) AS referenceCount
        ${projectParents} WHERE p.id = ?`).get(projectId);
      if (!row) throw new WorkspaceError('Project not found. Search ProjiSpace again to get its current ID.');
      const { description, ...project } = projectRow(row);
      const next = descriptionOffset + 8000;
      const dates = db.prepare(`SELECT id, projectId, kind, date, title, completed FROM project_planning
        WHERE projectId = ? AND kind IN ('start', 'deadline') ORDER BY date, rowid`).all(projectId).map(planRow);
      return {
        ...project,
        description: description.slice(descriptionOffset, next),
        nextDescriptionOffset: next < description.length ? next : null,
        dates,
      };
    },

    listAgenda({ projectId, from, through, kind, includeCompleted, limit, offset }) {
      if (projectId) requireProject(projectId);
      const rows = db.prepare(`SELECT e.id, e.projectId, p.name AS projectName,
          p.status AS projectStatus, e.kind, e.date, e.title, e.completed
        FROM project_planning e JOIN projects p ON p.id = e.projectId
        WHERE (@projectId IS NULL OR e.projectId = @projectId)
          AND (@from IS NULL OR e.date >= @from) AND (@through IS NULL OR e.date <= @through)
          AND (@kind IS NULL OR e.kind = @kind) AND (@includeCompleted = 1 OR e.completed = 0)
        ORDER BY e.date, e.rowid LIMIT @limit OFFSET @offset`)
        .all({ projectId: projectId ?? null, from: from ?? null, through: through ?? null,
          kind: kind ?? null, includeCompleted: Number(includeCompleted), limit: limit + 1, offset });
      return page(rows, { limit, offset }, planRow);
    },

    pickProjectForToday({ date, skipProjectIds }) {
      const projects = db.prepare(`SELECT ${projectFields} ${projectParents} ${projectPriority}
        WHERE p.status IN ('in_progress', 'planned')
          AND p.id NOT IN (SELECT value FROM json_each(@skip))
          AND (p.status = 'in_progress' OR NOT EXISTS (
            SELECT 1 FROM project_planning start
            WHERE start.projectId = p.id AND start.kind = 'start' AND start.date > @date))
        ${projectOrder}`).all({ date, skip: JSON.stringify(skipProjectIds) });
      const events = db.prepare(`SELECT id, projectId, kind, date, title FROM project_planning
        WHERE completed = 0 AND ((kind IN ('deadline', 'milestone') AND julianday(date) - julianday(?) <= 7)
          OR (kind = 'start' AND date <= ?)) ORDER BY date, rowid`).all(date, date);
      const bestEvent = new Map();
      for (const event of events) {
        const [rank, reason] = todayPriority(event, date);
        const previous = bestEvent.get(event.projectId);
        if (!previous || rank < previous.rank) bestEvent.set(event.projectId, { rank, reason, event });
      }
      const ranked = projects.map(project => ({ project: projectRow(project), ...(
        bestEvent.get(project.id) ?? { rank: project.status === 'in_progress' ? 7 : 8,
          reason: project.status === 'in_progress' ? 'in_progress' : 'planned', event: null }
      ) })).sort((a, b) => a.rank - b.rank || (a.event?.date ?? '').localeCompare(b.event?.date ?? '') ||
        Number(b.project.pinned) - Number(a.project.pinned));
      const best = ranked[0];
      return {
        date,
        project: best?.project ?? null,
        reason: best?.reason ?? null,
        nextAction: best?.event ?? null,
        remaining: Math.max(0, ranked.length - 1),
      };
    },

    listReferences: args => referencesPage(args),

    searchWorkspaceReferences: args => referencesPage(args, true),

    createProject({ name, description, category, status, parentId }) {
      return write(() => {
        if (parentId && requireProject(parentId).parentId !== null) {
          throw new WorkspaceError('Choose a top-level project as the parent.');
        }
        const id = randomUUID();
        const now = new Date().toISOString();
        db.prepare(`INSERT INTO projects
          (id, parentId, name, description, category, art, coverId, createdAt, updatedAt, status, pinned, descriptionHtml)
          VALUES (?, ?, ?, ?, ?, 'orbit', NULL, ?, ?, ?, 0, NULL)`)
          .run(id, parentId ?? null, name, description, category, now, now, status);
        return requireProject(id);
      });
    },

    setProjectStatus({ projectId, status }) {
      return write(() => {
        const project = requireProject(projectId);
        if (project.status === status) return { project, changed: false };
        db.prepare('UPDATE projects SET status = ?, updatedAt = ? WHERE id = ?')
          .run(status, new Date().toISOString(), projectId);
        return { project: requireProject(projectId), changed: true };
      });
    },

    updateProjectDetails({ projectId, name, category, pinned }) {
      return write(() => {
        const current = requireProject(projectId);
        const next = { name: name ?? current.name, category: category ?? current.category, pinned: pinned ?? current.pinned };
        const changed = Object.keys(next).some(key => current[key] !== next[key]);
        if (!changed) return { project: current, changed };
        db.prepare('UPDATE projects SET name = ?, category = ?, pinned = ?, updatedAt = ? WHERE id = ?')
          .run(next.name, next.category, Number(next.pinned), new Date().toISOString(), projectId);
        return { project: requireProject(projectId), changed };
      });
    },

    updateProjectBrief({ projectId, description, brief, replaceText, startDate, deadline }) {
      return write(() => {
        const project = requireProject(projectId);
        const current = db.prepare('SELECT description, descriptionHtml FROM projects WHERE id = ?').get(projectId);
        const dates = db.prepare(`SELECT id, projectId, kind, date, title, completed FROM project_planning
          WHERE projectId = ? AND kind IN ('start', 'deadline')`).all(projectId);
        const anchors = Object.fromEntries(dates.map(entry => [entry.kind, planRow(entry)]));
        const start = startDate ?? anchors.start?.date;
        const finish = deadline ?? anchors.deadline?.date;
        if (start && finish && start > finish) throw new WorkspaceError('The project deadline must be on or after its start date.');

        const block = [description, brief && `Brief\n${brief}`].filter(Boolean).join('\n\n');
        const hasBlock = current.description === block || current.description.endsWith(`\n\n${block}`);
        const textChanged = Boolean(block) && (replaceText ? current.description !== block : !hasBlock);
        if (textChanged) {
          const existing = replaceText ? '' : current.description;
          const existingHtml = replaceText ? '' : current.descriptionHtml ?? paragraphs(existing);
          const text = [existing, block].filter(Boolean).join('\n\n');
          const html = existingHtml + paragraphs(description) + (brief ? `<h2>Brief</h2>${paragraphs(brief)}` : '');
          if (text.length > 100000 || html.length > 200000) throw new WorkspaceError('The combined project description is too long.');
          db.prepare('UPDATE projects SET description = ?, descriptionHtml = ?, updatedAt = ? WHERE id = ?')
            .run(text, html, new Date().toISOString(), projectId);
        }

        for (const [kind, date, label] of [['start', startDate, 'Start'], ['deadline', deadline, 'Deadline']]) {
          if (!date) continue;
          const previous = anchors[kind];
          if (previous) {
            if (previous.date !== date) db.prepare('UPDATE project_planning SET date = ? WHERE id = ?').run(date, previous.id);
            anchors[kind] = { ...previous, date };
          } else {
            const id = randomUUID();
            db.prepare(`INSERT INTO project_planning (id, projectId, kind, date, title, completed)
              VALUES (?, ?, ?, ?, ?, 0)`).run(id, projectId, kind, date, label);
            anchors[kind] = { id, projectId, kind, date, title: label, completed: false };
          }
        }
        return { projectId, projectName: project.name, textChanged, start: anchors.start ?? null, deadline: anchors.deadline ?? null };
      });
    },

    addPlanEntry({ projectId, kind, date, title }) {
      return write(() => {
        requireProject(projectId);
        return insertPlanEntry(projectId, kind, date, title);
      });
    },

    addProjectMilestones({ projectId, milestones }) {
      return write(() => {
        const project = requireProject(projectId);
        const find = db.prepare(`SELECT id, projectId, kind, date, title, completed FROM project_planning
          WHERE projectId = ? AND kind = 'milestone' AND date = ? AND title = ? ORDER BY rowid LIMIT 1`);
        const items = milestones.map(({ date, title }) => {
          const existing = find.get(projectId, date, title);
          return existing ? { entry: planRow(existing), created: false }
            : { entry: insertPlanEntry(projectId, 'milestone', date, title), created: true };
        });
        return { projectId, projectName: project.name, items };
      });
    },

    updatePlanEntry({ projectId, entryId, date, title, completed }) {
      return write(() => {
        const current = db.prepare('SELECT * FROM project_planning WHERE id = ? AND projectId = ?').get(entryId, projectId);
        if (!current) throw new WorkspaceError('Calendar entry not found in the selected project. Refresh its agenda.');
        const entry = { ...planRow(current), date: date ?? current.date, title: title ?? current.title,
          completed: completed ?? Boolean(current.completed) };
        validatePlan(entry);
        db.prepare('UPDATE project_planning SET date = ?, title = ?, completed = ? WHERE id = ?')
          .run(entry.date, entry.title, Number(entry.completed), entryId);
        return entry;
      });
    },

    saveReference({ projectId, url, title }) {
      return write(() => {
        requireProject(projectId);
        return saveLink(projectId, url, title);
      });
    },

    saveReferenceImage(projectId, image) {
      const hash = createHash('sha256').update(projectId).update(image.bytes).digest('hex');
      const prefix = `commons-${hash}-`;
      const id = randomUUID();
      const storedName = `${prefix}${id.slice(24)}.${image.extension}`;
      const files = path.join(dataDirectory, 'files');
      const target = path.join(files, storedName);
      let createdFile = false;
      try {
        return write(() => {
          requireProject(projectId);
          const existing = db.prepare(`SELECT id, title, fileName, mime, size FROM project_references
            WHERE projectId = ? AND kind = 'image' AND substr(storedName, 1, ?) = ?`).get(projectId, prefix.length, prefix);
          let reference = existing;
          if (!reference) {
            mkdirSync(files, { recursive: true });
            const fd = openSync(target, 'wx');
            createdFile = true;
            try { writeFileSync(fd, image.bytes); }
            finally { closeSync(fd); }
            const fileName = `${image.title.replace(/\.[a-z0-9]+$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 230)}.${image.extension}`;
            reference = { id, title: fileName, fileName, mime: image.mime, size: image.bytes.length };
            db.prepare(`INSERT INTO project_references (id, projectId, kind, title, url, fileName, mime, size, storedName)
              VALUES (?, ?, 'image', ?, ?, ?, ?, ?, ?)`).run(id, projectId, fileName, `/api/files/${id}`, fileName, image.mime, image.bytes.length, storedName);
          }
          const source = saveLink(projectId, new URL(image.sourceUrl), `Source · ${image.title}`.slice(0, 200));
          return { pageId: image.pageId, image: reference, created: !existing, source: source.reference, license: image.license };
        });
      } catch (error) {
        if (createdFile) {
          try { unlinkSync(target); }
          catch (cleanupError) { console.error('[ProjiSpace] Image cleanup failed:', cleanupError.message); }
        }
        throw error;
      }
    },

    close: () => db.close(),
  };
}
