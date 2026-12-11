import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { BlueprintTemplate, Stockpile } from '@hearthguard/shared';
import type { TownSnapshot } from './town';

/** On-disk save of one room: modified terrain, blueprints, stockpile, town and clock. */
export interface RoomSnapshot {
  version: 1;
  id: string;
  seed: number;
  savedAt: string;
  spawn: [number, number, number];
  stockpile: Stockpile;
  chunks: Array<[string, string]>;
  blueprints: Array<{ id: number; template: BlueprintTemplate; origin: [number, number, number]; ownerId: number }>;
  town: TownSnapshot;
  clock: { time: number; day: number };
}

export const DATA_DIR = resolve(process.env.HEARTHGUARD_DATA ?? join(process.cwd(), 'data'));
const file = (id: string) => join(DATA_DIR, 'rooms', `${id.replace(/[^\w-]/g, '_')}.json`);

export function saveSnapshot(s: RoomSnapshot): string {
  const path = file(s.id);
  mkdirSync(join(DATA_DIR, 'rooms'), { recursive: true });
  // Write then rename so a crash mid-save never leaves a half-written file.
  writeFileSync(`${path}.tmp`, JSON.stringify(s));
  renameSync(`${path}.tmp`, path);
  return path;
}

export function loadSnapshot(id: string): RoomSnapshot | null {
  const path = file(id);
  if (!existsSync(path)) return null;
  try {
    const s = JSON.parse(readFileSync(path, 'utf8')) as RoomSnapshot;
    return s.version === 1 && s.id === id ? s : null;
  } catch {
    return null;
  }
}
