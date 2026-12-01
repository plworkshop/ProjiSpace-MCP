import { mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export function createDemo(directory) {
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'sidequest.sqlite');
  if (existsSync(file)) throw new Error(`A database already exists in ${directory}. Choose an empty demo folder.`);
  const db = new DatabaseSync(file);
  try {
    db.exec(`PRAGMA journal_mode = WAL;
      CREATE TABLE projects (
        id TEXT PRIMARY KEY, parentId TEXT REFERENCES projects(id) ON DELETE CASCADE,
        name TEXT NOT NULL, description TEXT NOT NULL, category TEXT NOT NULL, art TEXT NOT NULL,
        coverId TEXT, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('planned','in_progress','paused','completed')),
        pinned INTEGER NOT NULL DEFAULT 0, descriptionHtml TEXT
      );
      CREATE TABLE project_priority (projectId TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, position INTEGER NOT NULL);
      CREATE TABLE project_planning (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('start','milestone','deadline','note')),
        date TEXT NOT NULL, title TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0,1))
      );
      CREATE UNIQUE INDEX planning_anchor ON project_planning(projectId, kind) WHERE kind IN ('start','deadline');
      CREATE UNIQUE INDEX planning_note_date ON project_planning(projectId, date) WHERE kind = 'note';
      CREATE TABLE project_references (
        id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('image','link')), title TEXT NOT NULL, url TEXT NOT NULL,
        fileName TEXT, mime TEXT, size INTEGER, storedName TEXT
      );
      CREATE TABLE reference_clips (
        referenceId TEXT PRIMARY KEY REFERENCES project_references(id) ON DELETE CASCADE,
        text TEXT NOT NULL, capturedAt TEXT NOT NULL
      );
      INSERT INTO projects VALUES
        ('10000000-0000-4000-8000-000000000001', NULL, 'Atlas Studio', 'Build the initial identity and a landing page for Atlas Studio.', 'Brand design', 'orbit', NULL, '2026-11-27T09:00:00Z', '2026-11-27T09:00:00Z', 'in_progress', 1, NULL),
        ('10000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'Лендинг Atlas', 'Спроектировать главную страницу и согласовать первый экран.', 'Веб-дизайн', 'layers', NULL, '2026-11-27T09:00:00Z', '2026-11-27T09:00:00Z', 'planned', 0, NULL);
      INSERT INTO project_planning VALUES
        ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'start', '2026-11-27', 'Kickoff', 1),
        ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'milestone', '2026-12-03', 'Review two creative directions', 0),
        ('20000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000001', 'deadline', '2026-12-10', 'Send identity and landing page', 0);
      INSERT INTO project_references VALUES
        ('30000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'link', 'Typography reference', 'https://example.com/typography', NULL, NULL, NULL, NULL),
        ('30000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 'image', 'Moodboard', '/api/files/30000000-0000-4000-8000-000000000002', 'moodboard.png', 'image/png', 0, 'sample.png');
      INSERT INTO reference_clips VALUES
        ('30000000-0000-4000-8000-000000000001', 'Try a narrow headline face with friendly body typography.', '2026-11-28T10:00:00Z');`);
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const directory = path.resolve(process.argv[2] ?? 'demo-data');
    createDemo(directory);
    console.log(`Demo workspace created in ${directory}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
