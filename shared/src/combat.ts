/** Phase 4 combat, chassis and day/night constants shared by server and client. */

export const Chassis = { MASON: 'mason', STEWARD: 'steward', VANGUARD: 'vanguard' } as const;
export type ChassisId = (typeof Chassis)[keyof typeof Chassis];
export const CHASSIS_LIST: ChassisId[] = ['vanguard', 'mason', 'steward'];
export const isChassis = (v: unknown): v is ChassisId => typeof v === 'string' && (CHASSIS_LIST as string[]).includes(v);
export const CHASSIS_INFO: Record<ChassisId, { name: string; badge: string; blurb: string }> = {
  vanguard: { name: 'Vanguard-Rig', badge: 'V', blurb: 'Rallied Footmen nearby hit harder and take less damage. Z: Cleave + Taunt.' },
  mason: { name: 'Mason-Rig', badge: 'M', blurb: 'Builder chassis (its build bonuses arrive in a later phase).' },
  steward: { name: 'Steward-Rig', badge: 'S', blurb: 'Logistics chassis (its town bonuses arrive in a later phase).' },
};

export interface UnitStats { maxHp: number; damage: number; range: number; cooldown: number }
export const COMMANDER_STATS: UnitStats = { maxHp: 100, damage: 14, range: 2.8, cooldown: 0.55 };
export const VILLAGER_STATS: UnitStats = { maxHp: 30, damage: 0, range: 0, cooldown: 1 };
export const FOOTMAN_STATS: UnitStats = { maxHp: 60, damage: 9, range: 1.9, cooldown: 0.9 };
export const RAIDER_STATS: UnitStats = { maxHp: 32, damage: 6, range: 1.7, cooldown: 1.1 };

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
  /** 'c' commander, 'v' villager/footman, 'r' raider */
  kind: 'c' | 'v' | 'r';
  id: number;
  amount: number;
  x: number; y: number; z: number;
  killed?: boolean;
}
