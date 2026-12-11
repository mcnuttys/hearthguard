/** Voxel IDs. Stored as Uint8 in chunk arrays. */
export const Block = {
  AIR: 0,
  GRASS: 1,
  SOIL: 2,
  SANDSTONE: 3,
  STONE: 4,
  WATER: 5,
  LOG: 6,
  LEAVES: 7,
  PLANKS: 8,
  BEDROCK: 9,
  COBBLE: 10,
  SAND: 11,
  HEARTH: 12,
  WORKBENCH: 13,
  STOCKPILE: 14,
} as const;
export type BlockId = (typeof Block)[keyof typeof Block];

export interface BlockInfo {
  name: string;
  /** Blocks movement. */
  solid: boolean;
  /** Hides faces of neighbours. */
  opaque: boolean;
  /** sRGB hex colours for top / side / bottom faces. */
  top: number;
  side: number;
  bottom: number;
  /** Optional second side colour used for the lower half of side faces (gradient). */
  sideLow?: number;
}

const info = (name: string, solid: boolean, opaque: boolean, top: number, side = top, bottom = side, sideLow?: number): BlockInfo =>
  ({ name, solid, opaque, top, side, bottom, sideLow });

export const BLOCKS: Record<number, BlockInfo> = {
  [Block.AIR]: info('Air', false, false, 0),
  [Block.GRASS]: info('Meadow Grass', true, true, 0x86b84a, 0x79a842, 0x5b3a24, 0xb99760),
  [Block.SOIL]: info('Rich Soil', true, true, 0x5b3a24),
  [Block.SANDSTONE]: info('Sandstone', true, true, 0xe2bf86, 0xd8ae72, 0xc49a5e),
  [Block.STONE]: info('Stone', true, true, 0x8f8a84),
  [Block.WATER]: info('Water', false, false, 0x4fa3c7),
  [Block.LOG]: info('Oak Log', true, true, 0xa77b4c, 0x6e4a2b, 0xa77b4c),
  [Block.LEAVES]: info('Leaves', true, true, 0x4e9a3a),
  [Block.PLANKS]: info('Planks', true, true, 0xc8955a),
  [Block.BEDROCK]: info('Bedrock', true, true, 0x3d3a3a),
  [Block.COBBLE]: info('Cobblestone', true, true, 0x9a948c),
  [Block.SAND]: info('Sand', true, true, 0xe6d3a0),
  [Block.HEARTH]: info('Town Hearth', true, true, 0x5a4a44, 0x6e5e55, 0x5a4a44),
  [Block.WORKBENCH]: info("Carpenter's Workbench", true, true, 0xc79a5e, 0x7a5230, 0x5e3f24),
  [Block.STOCKPILE]: info('Stockpile Pad', true, true, 0xb89464, 0x8a6a44, 0x5b3a24),
};

export const isSolid = (id: number): boolean => BLOCKS[id]?.solid ?? false;
export const isOpaque = (id: number): boolean => BLOCKS[id]?.opaque ?? false;

/** Blocks a Commander may place in Phase 1 (hotbar order). */
export const PLACEABLE: readonly number[] = [
  Block.PLANKS,
  Block.COBBLE,
  Block.SANDSTONE,
  Block.SOIL,
  Block.LOG,
  Block.LEAVES,
  Block.GRASS,
  Block.WORKBENCH,
];

/** Blocks that can be dug. */
export const isDiggable = (id: number): boolean =>
  id !== Block.AIR && id !== Block.WATER && id !== Block.BEDROCK && id !== Block.HEARTH && id !== Block.STOCKPILE;
/** Blocks that a placement may replace. */
export const isReplaceable = (id: number): boolean => id === Block.AIR || id === Block.WATER;
