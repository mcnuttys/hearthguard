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
  IRON_ORE: 15,
  MANA_ORE: 16,
  REINFORCED: 17,
  /** Town Gate, open: friendly units walk through, goblins must smash it. */
  GATE_OPEN: 18,
  /** Town Gate, locked while the Town Bell is ringing: solid for everyone. */
  GATE_CLOSED: 19,
  MASON_BENCH: 20,
  RUNE_FORGE: 21,
  /** Glazed clay roof tiles: the colourful roofs that make a town read from afar. */
  ROOF_TILE: 22,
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
  /** Rendered unlit so it glows in the dark (mana veins, forge). */
  glow?: boolean;
}

const info = (name: string, solid: boolean, opaque: boolean, top: number, side = top, bottom = side, sideLow?: number): BlockInfo =>
  ({ name, solid, opaque, top, side, bottom, sideLow });

export const BLOCKS: Record<number, BlockInfo> = {
  [Block.AIR]: info('Air', false, false, 0),
  [Block.GRASS]: info('Meadow Grass', true, true, 0x68a83c, 0x5f9a37, 0x6a4529, 0x7a4f32),
  [Block.SOIL]: info('Rich Soil', true, true, 0x7a5034, 0x734b30, 0x613f28),
  [Block.SANDSTONE]: info('Sandstone', true, true, 0xe2bf86, 0xd8ae72, 0xc49a5e),
  [Block.STONE]: info('Stone', true, true, 0xa29c92, 0x948f88, 0x857f78),
  [Block.WATER]: info('Water', false, false, 0x52b4cf),
  [Block.LOG]: info('Oak Log', true, true, 0xc09060, 0x74492a, 0xc09060),
  [Block.LEAVES]: info('Leaves', true, true, 0x4f9b3c, 0x468e36, 0x3c7a30),
  [Block.PLANKS]: info('Planks', true, true, 0xcf9a5e, 0xc28d55, 0xa8784a),
  [Block.BEDROCK]: info('Bedrock', true, true, 0x3d3a3a),
  [Block.COBBLE]: info('Cobblestone', true, true, 0xa49d92, 0x968f86, 0x857f77),
  [Block.SAND]: info('Sand', true, true, 0xe6d3a0),
  [Block.HEARTH]: info('Town Hearth', true, true, 0x5a4a44, 0x6e5e55, 0x5a4a44),
  [Block.WORKBENCH]: info("Carpenter's Workbench", true, true, 0xc79a5e, 0x7a5230, 0x5e3f24),
  [Block.STOCKPILE]: info('Stockpile Pad', true, true, 0xb89464, 0x8a6a44, 0x5b3a24),
  [Block.IRON_ORE]: info('Iron Ore', true, true, 0x8a817a, 0x857a70, 0x7a7068),
  [Block.MANA_ORE]: { ...info('Mana-Shard Vein', true, true, 0x5fe8ff, 0x46c8f0, 0x3aa8d8), glow: true },
  [Block.REINFORCED]: info('Reinforced Stone', true, true, 0x7d8590, 0x6b737d, 0x5d646d),
  [Block.GATE_OPEN]: info('Town Gate (open)', false, false, 0x6b4a2c, 0x5a3c22, 0x4a3018),
  [Block.GATE_CLOSED]: info('Town Gate (locked)', true, false, 0x4a3a2c, 0x3e3026, 0x3a2c20),
  [Block.MASON_BENCH]: info("Mason's Workbench", true, true, 0xa9a39a, 0x6f6a63, 0x5d5852),
  [Block.ROOF_TILE]: info('Roof Tiles', true, true, 0xc4553a, 0xb04a32, 0x8a3a28),
  [Block.RUNE_FORGE]: { ...info('Rune Forge', true, true, 0x3a3440, 0x4a4252, 0x2e2a33), glow: false },
};

/** Gate voxels, in either state. */
export const isGate = (id: number): boolean => id === Block.GATE_OPEN || id === Block.GATE_CLOSED;
/** Crafting stations (each has its own recipe list). */
export const isStation = (id: number): boolean => id === Block.WORKBENCH || id === Block.MASON_BENCH || id === Block.RUNE_FORGE;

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
  Block.MASON_BENCH,
  Block.RUNE_FORGE,
  Block.REINFORCED,
  Block.GATE_OPEN,
];

/** Blocks the town must have a Mason to place ("Masons know how to cut and hang them"). */
export const NEEDS_MASON: readonly number[] = [Block.MASON_BENCH, Block.REINFORCED, Block.GATE_OPEN];
/** Blocks that need a Runesmith in town. */
export const NEEDS_RUNESMITH: readonly number[] = [Block.RUNE_FORGE];

/** Blocks that can be dug. */
export const isDiggable = (id: number): boolean =>
  id !== Block.AIR && id !== Block.WATER && id !== Block.BEDROCK && id !== Block.HEARTH && id !== Block.STOCKPILE;
/** Blocks that a placement may replace. */
export const isReplaceable = (id: number): boolean => id === Block.AIR || id === Block.WATER;
