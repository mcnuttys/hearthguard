import { Block } from './blocks';

/** Town stockpile resources (shared by every Commander in a room). */
export const Resource = { WOOD: 'wood', STONE: 'stone', IRON: 'iron', MANA: 'mana' } as const;
export type ResourceType = (typeof Resource)[keyof typeof Resource];
export type Stockpile = Record<ResourceType, number>;

export const STARTING_STOCKPILE: Stockpile = { wood: 30, stone: 20, iron: 0, mana: 0 };
export const RESOURCE_LIST: ResourceType[] = ['wood', 'stone', 'iron', 'mana'];
/** Build a full resource record from a partial one (missing = 0). */
export const res = (r: Partial<Stockpile>): Stockpile => ({ wood: 0, stone: 0, iron: 0, mana: 0, ...r });

/** Resource consumed to place one voxel of a block type (blocks not listed are free). */
export const BLOCK_COST: Partial<Record<number, ResourceType>> = {
  [Block.PLANKS]: Resource.WOOD,
  [Block.COBBLE]: Resource.STONE,
  [Block.WORKBENCH]: Resource.WOOD,
  [Block.MASON_BENCH]: Resource.STONE,
  [Block.RUNE_FORGE]: Resource.IRON,
  [Block.REINFORCED]: Resource.STONE,
  [Block.GATE_OPEN]: Resource.IRON,
  [Block.ROOF_TILE]: Resource.WOOD,
};

/** Resource awarded to the town when a Commander digs a block. */
export const DIG_REWARD: Partial<Record<number, ResourceType>> = {
  [Block.LOG]: Resource.WOOD,
  [Block.PLANKS]: Resource.WOOD,
  [Block.ROOF_TILE]: Resource.WOOD,
  [Block.WORKBENCH]: Resource.WOOD,
  [Block.STONE]: Resource.STONE,
  [Block.COBBLE]: Resource.STONE,
  [Block.SANDSTONE]: Resource.STONE,
  [Block.IRON_ORE]: Resource.IRON,
  [Block.MANA_ORE]: Resource.MANA,
  [Block.REINFORCED]: Resource.STONE,
  [Block.MASON_BENCH]: Resource.STONE,
  [Block.RUNE_FORGE]: Resource.IRON,
  [Block.GATE_OPEN]: Resource.IRON,
  [Block.GATE_CLOSED]: Resource.IRON,
};
