import { Block } from './blocks';
import { res, type Stockpile } from './resources';

/** Villager jobs (numeric ids are sent in binary frames). */
export const Job = { WORKER: 0, CARPENTER: 1, FOOTMAN: 2, RAIDER: 3, MASON: 4, RUNESMITH: 5, KNIGHT: 6, ARCHER: 7 } as const;
export type JobId = (typeof Job)[keyof typeof Job];
export const JOB_NAMES: Record<number, string> = {
  0: 'Worker', 1: 'Carpenter', 2: 'Footman', 3: 'Goblin Raider', 4: 'Mason', 5: 'Runesmith', 6: 'Knight', 7: 'Archer',
};
/** Footmen, Knights and Archers: the town's soldiers (driven by the defence AI). */
export const isSoldier = (job: number): boolean => job === Job.FOOTMAN || job === Job.KNIGHT || job === Job.ARCHER;
/** Jobs that dig: Workers and Masons excavate designated mines. */
export const canMine = (job: number): boolean => job === Job.WORKER || job === Job.MASON;

export const VillagerState = { IDLE: 0, MOVING: 1, HARVESTING: 2, HAULING: 3, BUILDING: 4, CRAFTING: 5, SHELTERING: 6, FIGHTING: 7 } as const;
export type VillagerStateId = (typeof VillagerState)[keyof typeof VillagerState];
export const VILLAGER_STATE_NAMES = ['Idle', 'Moving', 'Harvesting', 'Hauling', 'Building', 'Crafting', 'Sheltering', 'Fighting'];

/** Physical items: carried by villagers or lying in the world. */
export const Item = {
  NONE: 0, LOG: 1, STONE: 2, PLANK: 3, CARPENTER_SAW: 4, FOOTMAN_SWORD: 5,
  IRON: 6, MANA_SHARD: 7, MASON_CHISEL: 8, RUNESMITH_HAMMER: 9, KNIGHT_PLATE: 10, ARCHER_BOW: 11, RUNE_CORE: 12,
} as const;
export type ItemId = (typeof Item)[keyof typeof Item];
export const ITEM_NAMES: Record<number, string> = {
  0: '', 1: 'Log', 2: 'Stone', 3: 'Planks', 4: "Carpenter's Saw", 5: 'Footman Sword', 6: 'Iron Ore', 7: 'Mana-Shard',
  8: "Mason's Chisel", 9: "Runesmith's Hammer", 10: 'Knight Plate', 11: 'Archer Bow', 12: 'Rune Core',
};
/** Which stockpile resource an item adds when hauled to the Stockpile. */
export const ITEM_RESOURCE: Partial<Record<number, keyof Stockpile>> = { 1: 'wood', 2: 'stone', 3: 'wood', 6: 'iron', 7: 'mana' };
/** Tools and gear: picked up by a villager to change job (never hauled to the stockpile). */
export const isTool = (i: number): boolean => i === Item.CARPENTER_SAW || i === Item.FOOTMAN_SWORD || i >= Item.MASON_CHISEL;
/** Which job a tool turns its holder into, and which jobs may pick it up. */
export const TOOL_PROMOTION: Partial<Record<number, { job: JobId; from: JobId[] }>> = {
  [Item.CARPENTER_SAW]: { job: 1, from: [0] },
  [Item.FOOTMAN_SWORD]: { job: 2, from: [0] },
  [Item.MASON_CHISEL]: { job: 4, from: [0, 1] },
  [Item.RUNESMITH_HAMMER]: { job: 5, from: [0, 4] },
  [Item.KNIGHT_PLATE]: { job: 6, from: [2] },
  [Item.ARCHER_BOW]: { job: 7, from: [2] },
};

/** Blocks Commanders may mark for villagers to harvest, and the item each yields. */
export const HARVEST_YIELD: Partial<Record<number, ItemId>> = {
  [Block.LOG]: Item.LOG,
  [Block.STONE]: Item.STONE,
  [Block.SANDSTONE]: Item.STONE,
  [Block.COBBLE]: Item.STONE,
  [Block.IRON_ORE]: Item.IRON,
  [Block.MANA_ORE]: Item.MANA_SHARD,
};
/** Mine designations (M) dig everything in the box except these; soil/grass/sand give nothing but open the tunnel. */
export const MINE_YIELD: Partial<Record<number, ItemId>> = { ...HARVEST_YIELD, [Block.REINFORCED]: Item.STONE };

export type StationKind = 'workbench' | 'mason' | 'forge';
export const STATION_BLOCK: Record<StationKind, number> = { workbench: Block.WORKBENCH, mason: Block.MASON_BENCH, forge: Block.RUNE_FORGE };
export const STATION_NAME: Record<StationKind, string> = { workbench: "Carpenter's Workbench", mason: "Mason's Workbench", forge: 'Rune Forge' };
export const stationOf = (block: number): StationKind | null =>
  block === Block.WORKBENCH ? 'workbench' : block === Block.MASON_BENCH ? 'mason' : block === Block.RUNE_FORGE ? 'forge' : null;

export interface Recipe {
  id: RecipeId;
  name: string;
  cost: Stockpile;
  /** Item produced and how many. */
  output: ItemId;
  count: number;
  seconds: number;
  /** Where it is crafted and by whom. */
  station: StationKind;
  crafter: JobId;
  /** Workers may craft this when the town has no Carpenter yet (bootstraps the job tree). */
  workerCanCraft: boolean;
  blurb?: string;
}
export type RecipeId =
  | 'CARPENTER_SAW' | 'FOOTMAN_SWORD' | 'PLANK_BUNDLE' | 'MASON_CHISEL'
  | 'RUNESMITH_HAMMER' | 'CUT_STONE'
  | 'KNIGHT_PLATE' | 'ARCHER_BOW' | 'RUNE_CORE';
const R = (id: RecipeId, name: string, cost: Partial<Stockpile>, output: ItemId, count: number, seconds: number, station: StationKind, crafter: JobId, blurb?: string, workerCanCraft = false): Recipe =>
  ({ id, name, cost: res(cost), output, count, seconds, station, crafter, workerCanCraft, blurb });
export const RECIPES: Record<RecipeId, Recipe> = {
  CARPENTER_SAW: R('CARPENTER_SAW', "Carpenter's Saw", { wood: 3 }, Item.CARPENTER_SAW, 1, 3, 'workbench', 1, 'Makes a Carpenter', true),
  FOOTMAN_SWORD: R('FOOTMAN_SWORD', 'Footman Sword', { wood: 2, stone: 2 }, Item.FOOTMAN_SWORD, 1, 4, 'workbench', 1, 'Makes a Footman'),
  PLANK_BUNDLE: R('PLANK_BUNDLE', 'Refine Planks (2 logs → 3 planks)', { wood: 2 }, Item.PLANK, 3, 3, 'workbench', 1),
  MASON_CHISEL: R('MASON_CHISEL', "Mason's Chisel", { wood: 3, stone: 2 }, Item.MASON_CHISEL, 1, 4, 'workbench', 1, 'Makes a Mason (unlocks gates)'),
  RUNESMITH_HAMMER: R('RUNESMITH_HAMMER', "Runesmith's Hammer", { stone: 4, mana: 2 }, Item.RUNESMITH_HAMMER, 1, 5, 'mason', 4, 'Makes a Runesmith'),
  CUT_STONE: R('CUT_STONE', 'Dress Stone (2 → 3 stone)', { stone: 2 }, Item.STONE, 3, 3, 'mason', 4),
  KNIGHT_PLATE: R('KNIGHT_PLATE', 'Knight Plate', { iron: 3, mana: 1 }, Item.KNIGHT_PLATE, 1, 6, 'forge', 5, 'Footman → Knight'),
  ARCHER_BOW: R('ARCHER_BOW', 'Archer Bow', { wood: 3, iron: 1 }, Item.ARCHER_BOW, 1, 5, 'forge', 5, 'Footman → Archer'),
  RUNE_CORE: R('RUNE_CORE', 'Chassis Rune-Core', { iron: 2, mana: 3 }, Item.RUNE_CORE, 1, 8, 'forge', 5, '+1 chassis tier for every Commander'),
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
  /** Mason's Workbenches and Rune Forges. */
  stations?: Array<{ kind: StationKind; at: [number, number, number] }>;
  /** Chassis tier from crafted Rune-Cores (0..3). */
  chassisTier?: number;
}

export const VILLAGER_NAMES = [
  'Alda', 'Bram', 'Cora', 'Dunstan', 'Edda', 'Finn', 'Greta', 'Hale', 'Isolde', 'Jory', 'Kester', 'Linnet', 'Merrin', 'Nell',
  'Osric', 'Perrin', 'Quill', 'Rowan', 'Sabine', 'Tamsin', 'Ulric', 'Wren', 'Yara', 'Bertram', 'Elowen', 'Garrick', 'Hester',
];
