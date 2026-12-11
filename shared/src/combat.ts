/** Phase 4 combat, chassis and day/night constants shared by server and client. */

export const Chassis = { MASON: 'mason', STEWARD: 'steward', VANGUARD: 'vanguard' } as const;
export type ChassisId = (typeof Chassis)[keyof typeof Chassis];
export const CHASSIS_LIST: ChassisId[] = ['vanguard', 'mason', 'steward'];
export const isChassis = (v: unknown): v is ChassisId => typeof v === 'string' && (CHASSIS_LIST as string[]).includes(v);
export const CHASSIS_INFO: Record<ChassisId, { name: string; badge: string; blurb: string; rune: number }> = {
  vanguard: { name: 'Vanguard-Rig', badge: 'V', rune: 0x7fd8ff,
    blurb: '140 HP, 20% armour. Z: Shield Bash/Cleave (stuns, knocks back, taunts). T: Warhorn buffs nearby soldiers. Rallied soldiers fight harder.' },
  mason: { name: 'Mason-Rig', badge: 'M', rune: 0xffb347,
    blurb: 'Build-beam reaches 18 voxels and builds twice as fast; villagers near you build twice as fast.' },
  steward: { name: 'Steward-Rig', badge: 'S', rune: 0x7dff9a,
    blurb: 'Double resources from digging, pulls loose items within 6 voxels into the stockpile, and speeds up all town crafting.' },
};
/** Chassis can be swapped at the Town Hearth or a Rune Forge. */
export const CHASSIS_SWAP_RANGE = 6;
export const CHASSIS_HP: Record<ChassisId, number> = { vanguard: 140, mason: 100, steward: 100 };
/** Each crafted Rune-Core raises every Commander's chassis tier (max 3): +15 max HP and +10% damage per tier. */
export const MAX_CHASSIS_TIER = 3;
export const commanderMaxHp = (c: ChassisId, tier: number): number => CHASSIS_HP[c] + 15 * Math.min(tier, MAX_CHASSIS_TIER);
export const MASON_RIG = { beamRange: 18, beamRateMult: 2, auraRadius: 10, auraBuildMult: 2 };
export const STEWARD_RIG = { yieldMult: 2, magnetRadius: 6, craftSpeedMult: 1.6 };
export const VANGUARD_RIG = { damageTakenMult: 0.8, stunSeconds: 1.5, knockback: 2.2 };
export const WARHORN = { radius: 14, seconds: 10, cooldown: 30, damageMult: 1.5, cooldownMult: 0.7 };

export interface UnitStats { maxHp: number; damage: number; range: number; cooldown: number }
export const COMMANDER_STATS: UnitStats = { maxHp: 100, damage: 14, range: 2.8, cooldown: 0.55 };
export const VILLAGER_STATS: UnitStats = { maxHp: 30, damage: 0, range: 0, cooldown: 1 };
export const FOOTMAN_STATS: UnitStats = { maxHp: 60, damage: 9, range: 1.9, cooldown: 0.9 };
export const RAIDER_STATS: UnitStats = { maxHp: 32, damage: 6, range: 1.7, cooldown: 1.1 };
export const KNIGHT_STATS: UnitStats = { maxHp: 110, damage: 13, range: 2.0, cooldown: 0.9 };
export const ARCHER_STATS: UnitStats = { maxHp: 50, damage: 7, range: 9, cooldown: 1.3 };
/** Goblin damage to a gate voxel per blow; gates have GATE_HP. */
export const GATE_HP = 60;

export const CLEAVE = { damage: 22, radius: 3.4, tauntRadius: 9, tauntSeconds: 6, cooldown: 8 };
export const VANGUARD_AURA = { radius: 9, damageMult: 1.5, damageTakenMult: 0.7 };
export const REVIVE = { fieldRange: 2.6, hearthRange: 4.5, seconds: 3, hearthStoneCost: 10, soloSeconds: 15, reviveHpFraction: 0.5 };

/** One full day/night cycle (seconds). Night is the last NIGHT_FRACTION of the cycle. */
export const DAY_LENGTH_SECONDS = 480;
export const NIGHT_START = 0.62;
export const isNightTime = (t: number): boolean => t >= NIGHT_START;

/** Goblin raid size for a town: gentle for new towns, real pressure for big ones. */
export function raidSize(population: number, wealth: number, day: number): number {
  return Math.min(14, 2 + Math.floor(population / 3) + Math.floor(wealth / 60) + Math.floor(day / 2));
}

export interface HitEvent {
  /** 'c' commander, 'v' villager/soldier, 'r' raider, 'g' town gate */
  kind: 'c' | 'v' | 'r' | 'g';
  id: number;
  amount: number;
  x: number; y: number; z: number;
  killed?: boolean;
  /** Ranged shots (Archers): where the arrow came from. */
  from?: [number, number, number];
}
