import { readdir, readFile } from 'node:fs/promises';
import { join, resolve, extname } from 'node:path';
import matter from 'gray-matter';
import type { RunbookListItem } from '../../shared/ipc-contracts';
import type { RunbookFrontmatter } from './types';

export type { RunbookListItem };

export async function listRunbooks(dir: string): Promise<RunbookListItem[]> {
  const abs = resolve(dir);
  let entries: string[] = [];
  try {
    entries = await readdir(abs);
  } catch {
    return [];
  }
  const items: RunbookListItem[] = [];
  for (const entry of entries) {
    if (extname(entry) !== '.md') continue;
    const path = join(abs, entry);
    try {
      const raw = await readFile(path, 'utf8');
      const { data } = matter(raw);
      const fm = data as Partial<RunbookFrontmatter>;
      if (!fm?.id || !fm?.title || !fm?.surface) continue;
      const item: RunbookListItem = { id: fm.id, title: fm.title, surface: fm.surface, path };
      if (fm.duration) item.duration = fm.duration;
      items.push(item);
    } catch {
      // ignore unreadable / malformed runbooks
    }
  }
  return items;
}

export async function loadRunbookById(dir: string, id: string): Promise<{ raw: string; path: string }> {
  const list = await listRunbooks(dir);
  const found = list.find(r => r.id === id);
  if (!found) throw new Error(`Runbook not found: ${id}`);
  const raw = await readFile(found.path, 'utf8');
  return { raw, path: found.path };
}
