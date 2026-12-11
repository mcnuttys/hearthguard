import { Block } from './blocks';
import type { Stockpile } from './resources';

/** Villager jobs (numeric ids are sent in binary frames). */
export const Job = { WORKER: 0, CARPENTER: 1, FOOTMAN: 2, RAIDER: 3 } as const;
export type JobId = (typeof Job)[keyof typeof Job];
export const JOB_NAMES: Record<number, string> = { 0: 'Worker', 1: 'Carpenter', 2: 'Footman', 3: 'Goblin Raider' };

export const VillagerState = { IDLE: 0, MOVING: 1, HARVESTING: 2, HAULING: 3, BUILDING: 4, CRAFTING: 5, SHELTERING: 6, FIGHTING: 7 } as const;
export type VillagerStateId = (typeof VillagerState)[keyof typeof VillagerState];
export const VILLAGER_STATE_NAMES = ['Idle', 'Moving', 'Harvesting', 'Hauling', 'Building', 'Crafting', 'Sheltering', 'Fighting'];

/** Physical items: carried by villagers or lying in the world. */
export const Item = { NONE: 0, LOG: 1, STONE: 2, PLANK: 3, CARPENTER_SAW: 4, FOOTMAN_SWORD: 5 } as const;
export type ItemId = (typeof Item)[keyof typeof Item];
export const ITEM_NAMES: Record<number, string> = { 0: '', 1: 'Log', 2: 'Stone', 3: 'Planks', 4: "Carpenter's Saw", 5: 'Footman Sword' };
/** Which stockpile resource an item adds when hauled to the Stockpile. */
export const ITEM_RESOURCE: Partial<Record<number, keyof Stockpile>> = { 1: 'wood', 2: 'stone', 3: 'wood' };
export const isTool = (i: number): boolean => i === Item.CARPENTER_SAW || i === Item.FOOTMAN_SWORD;

/** Blocks Commanders may mark for villagers to harvest, and the item each yields. */
export const HARVEST_YIELD: Partial<Record<number, ItemId>> = {
  [Block.LOG]: Item.LOG,
  [Block.STONE]: Item.STONE,
  [Block.SANDSTONE]: Item.STONE,
  [Block.COBBLE]: Item.STONE,
};

export interface Recipe {
  id: RecipeId;
  name: string;
  cost: Stockpile;
  /** Item produced and how many. */
  output: ItemId;
  count: number;
  seconds: number;
  /** Workers may craft this when the town has no Carpenter yet (bootstraps the job tree). */
  workerCanCraft: boolean;
}
export type RecipeId = 'CARPENTER_SAW' | 'FOOTMAN_SWORD' | 'PLANK_BUNDLE';
export const RECIPES: Record<RecipeId, Recipe> = {
  CARPENTER_SAW: { id: 'CARPENTER_SAW', name: "Carpenter's Saw", cost: { wood: 3, stone: 0 }, output: Item.CARPENTER_SAW, count: 1, seconds: 3, workerCanCraft: true },
  FOOTMAN_SWORD: { id: 'FOOTMAN_SWORD', name: 'Footman Sword', cost: { wood: 2, stone: 2 }, output: Item.FOOTMAN_SWORD, count: 1, seconds: 4, workerCanCraft: false },
  PLANK_BUNDLE: { id: 'PLANK_BUNDLE', name: 'Refine Planks (2 logs → 3 planks)', cost: { wood: 2, stone: 0 }, output: Item.PLANK, count: 3, seconds: 3, workerCanCraft: false },
};
export const isRecipeId = (v: unknown): v is RecipeId => typeof v === 'string' && v in RECIPES;

export interface VillagerInfo {
  id: number;
  name: string;
  job: JobId;
}

export interface WorldItem {
  id: number;
  item: ItemId;
  x: number;
  y: number;
  z: number;
}

export interface CraftOrder {
  id: number;
  recipe: RecipeId;
  bench: [number, number, number];
  status: 'queued' | 'crafting';
  villager?: number;
}

export interface TownInfo {
  hearth: [number, number, number];
  /** Stockpile pad cells (the pad blocks themselves; items stack on top). */
  stockpile: Array<[number, number, number]>;
  workbenches: Array<[number, number, number]>;
}

export const VILLAGER_NAMES = [
  'Alda', 'Bram', 'Cora', 'Dunstan', 'Edda', 'Finn', 'Greta', 'Hale', 'Isolde', 'Jory', 'Kester', 'Linnet', 'Merrin', 'Nell',
  'Osric', 'Perrin', 'Quill', 'Rowan', 'Sabine', 'Tamsin', 'Ulric', 'Wren', 'Yara', 'Bertram', 'Elowen', 'Garrick', 'Hester',
];
