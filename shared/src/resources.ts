import { Block } from './blocks';

/** Town stockpile resources (shared by every Commander in a room). */
export const Resource = { WOOD: 'wood', STONE: 'stone' } as const;
export type ResourceType = (typeof Resource)[keyof typeof Resource];
export type Stockpile = Record<ResourceType, number>;

export const STARTING_STOCKPILE: Stockpile = { wood: 30, stone: 20 };

/** Resource consumed to place one voxel of a block type (blocks not listed are free). */
export const BLOCK_COST: Partial<Record<number, ResourceType>> = {
  [Block.PLANKS]: Resource.WOOD,
  [Block.COBBLE]: Resource.STONE,
  [Block.WORKBENCH]: Resource.WOOD,
};

/** Resource awarded to the town when a Commander digs a block. */
export const DIG_REWARD: Partial<Record<number, ResourceType>> = {
  [Block.LOG]: Resource.WOOD,
  [Block.PLANKS]: Resource.WOOD,
  [Block.WORKBENCH]: Resource.WOOD,
  [Block.STONE]: Resource.STONE,
  [Block.COBBLE]: Resource.STONE,
  [Block.SANDSTONE]: Resource.STONE,
};
