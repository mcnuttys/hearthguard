/** World + simulation constants shared by server and client. */
export const CHUNK_SIZE = 16;
export const CHUNK_AREA = CHUNK_SIZE * CHUNK_SIZE;
export const CHUNK_VOLUME = CHUNK_AREA * CHUNK_SIZE;

/** The world is infinite on X/Z and bounded vertically to chunk layers [0, WORLD_CHUNKS_Y). */
export const WORLD_CHUNKS_Y = 5;
export const WORLD_HEIGHT = WORLD_CHUNKS_Y * CHUNK_SIZE; // 80 voxels

export const TICK_RATE = 20; // Hz, server simulation
export const TICK_MS = 1000 / TICK_RATE;

/** Horizontal streaming radius in chunks around each Commander. */
export const STREAM_RADIUS = 6;
/** Chunks a client must be beyond (radius + this) before the server unloads them. */
export const UNLOAD_MARGIN = 1;
/** Max chunk payloads the server sends a client per tick. */
export const CHUNKS_PER_TICK = 24;

/** Commander body (axis-aligned box, feet at position). */
export const PLAYER_HALF_WIDTH = 0.35;
export const PLAYER_HEIGHT = 1.8;
export const PLAYER_EYE = 1.55;
export const WALK_SPEED = 5.5;
export const SPRINT_SPEED = 8.5;
export const JUMP_VELOCITY = 8.4;
export const GRAVITY = 26;
export const TERMINAL_VELOCITY = 40;

/** Max distance (voxels) from a Commander's eye to the centre of a block it edits. */
export const REACH = 8;

export const MAX_PLAYERS_PER_ROOM = 4;

export const enum CommanderState {
  Idle = 0,
  Walking = 1,
  Airborne = 2,
  /** Deactivated Rune-Construct: 0 HP, waiting for revival. */
  Downed = 3,
}
