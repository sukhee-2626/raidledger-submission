import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ANCHOR_TOLERANCE,
  DIGIT_FONT,
  FRAME_H,
  FRAME_W,
  GLYPH_COLS,
  GLYPH_ROWS,
  INDICATORS,
  OCR_ON_THRESHOLD,
  OCR_REGIONS,
  PALETTE,
  PATCH_SIZE,
  POPUP_SCREENS,
  SCREEN_ANCHORS,
  SCREEN_EVAL_ORDER,
  SCREEN_FORBIDDEN,
  digitPattern,
  hexToRgb,
  ocrSamplePoint,
  type ClassifiedScreen,
  type Digit,
  type PaletteName,
} from '../../shared/game-contract';
import type { RegionId } from '../../shared/types';
import { mulberry32 } from '../src/prng';
import { renderScreenPng } from '../src/render';
import type { BaseScreenId, GameState, OverlayId, VillageState } from '../src/state';

interface DecodedPng {
  width: number;
  height: number;
  data: Uint8Array;
}

interface PngJsModule {
  PNG: {
    sync: {
      read(buf: Buffer): DecodedPng;
    };
  };
}

const require = createRequire(import.meta.url);
const { PNG } = require('pngjs') as PngJsModule;

const FIXTURES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures');

function decodePng(buf: Buffer): DecodedPng {
  const png = PNG.sync.read(buf);
  expect(png.width).toBe(FRAME_W);
  expect(png.height).toBe(FRAME_H);
  return png;
}

function samplePatchMeanRgb(png: DecodedPng, cx: number, cy: number): [number, number, number] {
  const half = Math.floor(PATCH_SIZE / 2);
  let rSum = 0;
  let gSum = 0;
  let bSum = 0;
  let count = 0;
  for (let dy = -half; dy <= half; dy++) {
    for (let dx = -half; dx <= half; dx++) {
      const x = cx + dx;
      const y = cy + dy;
      const idx = (y * png.width + x) * 4;
      rSum += png.data[idx]!;
      gSum += png.data[idx + 1]!;
      bSum += png.data[idx + 2]!;
      count += 1;
    }
  }
  return [rSum / count, gSum / count, bSum / count];
}

function matchesColor(png: DecodedPng, x: number, y: number, color: PaletteName): boolean {
  const [r, g, b] = samplePatchMeanRgb(png, x, y);
  const [er, eg, eb] = hexToRgb(PALETTE[color]);
  return (
    Math.abs(r - er) <= ANCHOR_TOLERANCE &&
    Math.abs(g - eg) <= ANCHOR_TOLERANCE &&
    Math.abs(b - eb) <= ANCHOR_TOLERANCE
  );
}

function screenAnchorsMatch(png: DecodedPng, screen: ClassifiedScreen): boolean {
  return SCREEN_ANCHORS[screen].every((a) => matchesColor(png, a.x, a.y, a.color));
}

function classifyPng(png: DecodedPng): ClassifiedScreen | 'UNKNOWN' {
  for (const s of SCREEN_EVAL_ORDER) {
    if (screenAnchorsMatch(png, s)) return s;
  }
  return 'UNKNOWN';
}

const PATTERN_TO_DIGIT = new Map<string, Digit>(
  (Object.keys(DIGIT_FONT) as Digit[]).map((d) => [digitPattern(d), d]),
);

function decodeOcrRegion(png: DecodedPng, regionId: RegionId): { ok: true; value: number } | { ok: false } {
  const region = OCR_REGIONS[regionId];
  let digits = '';
  for (let slot = 0; slot < region.maxDigits; slot++) {
    let pattern = '';
    let anyOn = false;
    for (let r = 0; r < GLYPH_ROWS; r++) {
      for (let c = 0; c < GLYPH_COLS; c++) {
        const pt = ocrSamplePoint(region, slot, c, r);
        const idx = (pt.y * png.width + pt.x) * 4;
        const on =
          png.data[idx]! >= OCR_ON_THRESHOLD &&
          png.data[idx + 1]! >= OCR_ON_THRESHOLD &&
          png.data[idx + 2]! >= OCR_ON_THRESHOLD;
        if (on) anyOn = true;
        pattern += on ? '1' : '0';
      }
    }
    if (!anyOn) break;
    const d = PATTERN_TO_DIGIT.get(pattern);
    if (!d) return { ok: false };
    digits += d;
  }
  if (digits.length === 0) return { ok: false };
  return { ok: true, value: Number.parseInt(digits, 10) };
}

function makeBaseState(overrides: Partial<GameState> = {}): GameState {
  return {
    version: 1,
    seed: 42,
    baseIndex: 1,
    screen: 'HOME',
    overlay: null,
    searchDoneAt: null,
    battleEndAt: null,
    battleIntentKey: null,
    battleDeployPoints: [
      { x: 340, y: 180 },
      { x: 420, y: 130 },
      { x: 560, y: 440 },
      { x: 720, y: 310 },
    ],
    battleBase: { baseIndex: 1, gold: 520_000, elixir: 480_000, dark: 3400, collectorsFull: 3 },
    battleBaseIndex: 1,
    trainStartAt: null,
    trainDoneAt: null,
    reloadDoneAt: null,
    currentBase: { baseIndex: 1, gold: 520_000, elixir: 480_000, dark: 3400, collectorsFull: 2 },
    lastBattleResult: { destruction: 88, stars: 2, gold: 411_840, elixir: 380_160, dark: 2692, trophiesDelta: 16 },
    networkDownUntil: 0,
    frozenUntil: 0,
    lowLootRemaining: 0,
    gemTrapArmed: false,
    battleDisconnectArmed: false,
    tapsRejectedWhileDown: 0,
    ...overrides,
  };
}

function makeVillage(overrides: Partial<VillageState> = {}): VillageState {
  return {
    gold: 1_200_000,
    elixir: 1_100_000,
    dark: 20_000,
    gems: 500,
    trophies: 2150,
    armyPercent: 100,
    spellsReady: true,
    ...overrides,
  };
}

interface CanonicalFixture {
  screen: ClassifiedScreen;
  game: GameState;
  village: VillageState;
  values: Partial<Record<RegionId, number>>;
  collectorsFull: number | null;
  spellsReady: boolean | null;
  trophySign: '+' | '-' | null;
}

const CANONICAL_FIXTURES: CanonicalFixture[] = [
  {
    screen: 'HOME',
    game: makeBaseState({ screen: 'HOME', overlay: null }),
    village: makeVillage(),
    values: {
      'home.gold': 1_200_000,
      'home.elixir': 1_100_000,
      'home.dark': 20_000,
      'home.gems': 500,
      'home.trophies': 2150,
    },
    collectorsFull: null,
    spellsReady: null,
    trophySign: null,
  },
  {
    screen: 'ARMY',
    game: makeBaseState({ screen: 'ARMY', overlay: null }),
    village: makeVillage({ armyPercent: 85, spellsReady: true }),
    values: { 'army.percent': 85 },
    collectorsFull: null,
    spellsReady: true,
    trophySign: null,
  },
  {
    screen: 'SEARCHING',
    game: makeBaseState({ screen: 'SEARCHING', overlay: null }),
    village: makeVillage(),
    values: {},
    collectorsFull: null,
    spellsReady: null,
    trophySign: null,
  },
  {
    screen: 'MATCH_FOUND',
    game: makeBaseState({
      screen: 'MATCH_FOUND',
      overlay: null,
      currentBase: { baseIndex: 3, gold: 520_000, elixir: 480_000, dark: 3400, collectorsFull: 2 },
    }),
    village: makeVillage(),
    values: { 'match.gold': 520_000, 'match.elixir': 480_000, 'match.dark': 3400 },
    collectorsFull: 2,
    spellsReady: null,
    trophySign: null,
  },
  {
    screen: 'IN_BATTLE',
    game: makeBaseState({ screen: 'IN_BATTLE', overlay: null }),
    village: makeVillage({ armyPercent: 0, spellsReady: false }),
    values: {},
    collectorsFull: null,
    spellsReady: null,
    trophySign: null,
  },
  {
    screen: 'BATTLE_END',
    game: makeBaseState({
      screen: 'BATTLE_END',
      overlay: null,
      lastBattleResult: { destruction: 88, stars: 2, gold: 411_840, elixir: 380_160, dark: 2692, trophiesDelta: 16 },
    }),
    village: makeVillage(),
    values: {
      'end.stars': 2,
      'end.gold': 411_840,
      'end.elixir': 380_160,
      'end.dark': 2692,
      'end.trophies': 16,
    },
    collectorsFull: null,
    spellsReady: null,
    trophySign: '+',
  },
  {
    screen: 'CONNECTION_LOST',
    game: makeBaseState({ screen: 'IN_BATTLE', overlay: 'CONNECTION_LOST' }),
    village: makeVillage(),
    values: {},
    collectorsFull: null,
    spellsReady: null,
    trophySign: null,
  },
  {
    screen: 'RELOAD_POPUP',
    game: makeBaseState({ screen: 'MATCH_FOUND', overlay: 'RELOAD_POPUP' }),
    village: makeVillage(),
    values: {},
    collectorsFull: null,
    spellsReady: null,
    trophySign: null,
  },
  {
    screen: 'GEM_CONFIRM',
    game: makeBaseState({ screen: 'ARMY', overlay: 'GEM_CONFIRM' }),
    village: makeVillage({ armyPercent: 40, spellsReady: false }),
    values: {},
    collectorsFull: null,
    spellsReady: null,
    trophySign: null,
  },
];

const NON_POPUP_SCREENS: BaseScreenId[] = ['HOME', 'ARMY', 'SEARCHING', 'MATCH_FOUND', 'IN_BATTLE', 'BATTLE_END'];

describe('B-04: Stylized CoC SVG->PNG renderer contract (PRD §6.1–§6.4)', () => {
  it('M-R1: every anchor of each of the 9 screens passes (5x5 mean, +-24), forbidden points hold, and indicators match', () => {
    for (const fx of CANONICAL_FIXTURES) {
      const png = decodePng(renderScreenPng(fx.game, fx.village));
      for (const anchor of SCREEN_ANCHORS[fx.screen]) {
        expect(
          matchesColor(png, anchor.x, anchor.y, anchor.color),
          `${fx.screen} anchor (${anchor.x},${anchor.y}) expected ${anchor.color}`,
        ).toBe(true);
      }

      const forbidden = SCREEN_FORBIDDEN[fx.screen] ?? [];
      for (const f of forbidden) {
        expect(
          matchesColor(png, f.x, f.y, f.color),
          `${fx.screen} forbidden point (${f.x},${f.y}) must NOT be ${f.color}`,
        ).toBe(false);
      }
    }

    // Indicator checks: collector1..3, spells (true & false), trophySign (+ & -)
    for (const count of [0, 1, 2, 3] as const) {
      const png = decodePng(
        renderScreenPng(
          makeBaseState({
            screen: 'MATCH_FOUND',
            currentBase: { baseIndex: 1, gold: 400_000, elixir: 400_000, dark: 2000, collectorsFull: count },
          }),
          makeVillage(),
        ),
      );
      const ids = ['collector1', 'collector2', 'collector3'] as const;
      ids.forEach((id, i) => {
        const ind = INDICATORS[id];
        const expectedColor = i < count ? ind.on : ind.off;
        expect(matchesColor(png, ind.point.x, ind.point.y, expectedColor)).toBe(true);
      });
    }

    for (const spellsReady of [true, false]) {
      const png = decodePng(renderScreenPng(makeBaseState({ screen: 'ARMY' }), makeVillage({ spellsReady })));
      const ind = INDICATORS.spells;
      expect(matchesColor(png, ind.point.x, ind.point.y, spellsReady ? ind.on : ind.off)).toBe(true);
    }

    for (const delta of [16, -10]) {
      const png = decodePng(
        renderScreenPng(
          makeBaseState({
            screen: 'BATTLE_END',
            lastBattleResult: { destruction: delta > 0 ? 80 : 20, stars: delta > 0 ? 2 : 0, gold: 1000, elixir: 1000, dark: 10, trophiesDelta: delta },
          }),
          makeVillage(),
        ),
      );
      const ind = INDICATORS.trophySign;
      expect(matchesColor(png, ind.point.x, ind.point.y, delta >= 0 ? ind.on : ind.off)).toBe(true);
    }
  });

  it('M-R2: mutual exclusion — each screen matches ONLY its own anchor set (popups tested over HOME, MATCH_FOUND, IN_BATTLE)', () => {
    // Non-popup screens must match ONLY their own screen across all 9 anchor sets
    for (const s of NON_POPUP_SCREENS) {
      const fx = CANONICAL_FIXTURES.find((f) => f.screen === s)!;
      const png = decodePng(renderScreenPng(fx.game, fx.village));
      const matched = SCREEN_EVAL_ORDER.filter((cand) => screenAnchorsMatch(png, cand));
      expect(matched, `non-popup screen ${s} matched ${matched.join(', ')}`).toEqual([s]);
      expect(classifyPng(png)).toBe(s);
    }

    // Popups rendered over HOME, MATCH_FOUND, and IN_BATTLE must match ONLY that popup among popup screens and classify as that popup
    const backdrops: BaseScreenId[] = ['HOME', 'MATCH_FOUND', 'IN_BATTLE'];
    for (const popup of POPUP_SCREENS as readonly OverlayId[]) {
      for (const backdrop of backdrops) {
        const png = decodePng(renderScreenPng(makeBaseState({ screen: backdrop, overlay: popup }), makeVillage()));
        const matchedPopups = POPUP_SCREENS.filter((p) => screenAnchorsMatch(png, p));
        expect(matchedPopups, `popup ${popup} over ${backdrop}`).toEqual([popup]);
        expect(classifyPng(png)).toBe(popup);
      }
    }
  });

  it('M-R3: digits — 50 random numbers per region decode exactly via cell-centre sampling', () => {
    const rng = mulberry32(20261204);
    const randInt = (maxExclusive: number) => Math.floor(rng() * maxExclusive);

    for (let i = 0; i < 50; i++) {
      // HOME (5 regions)
      const homeGold = i === 0 ? 0 : i === 1 ? 8_000_000 : randInt(8_000_001);
      const homeElixir = i === 0 ? 0 : i === 1 ? 8_000_000 : randInt(8_000_001);
      const homeDark = i === 0 ? 0 : i === 1 ? 200_000 : randInt(200_001);
      const homeGems = i === 0 ? 0 : i === 1 ? 99_999 : randInt(100_000);
      const homeTrophies = i === 0 ? 0 : i === 1 ? 6000 : randInt(6001);
      const homePng = decodePng(
        renderScreenPng(
          makeBaseState({ screen: 'HOME' }),
          makeVillage({ gold: homeGold, elixir: homeElixir, dark: homeDark, gems: homeGems, trophies: homeTrophies }),
        ),
      );
      expect(decodeOcrRegion(homePng, 'home.gold')).toEqual({ ok: true, value: homeGold });
      expect(decodeOcrRegion(homePng, 'home.elixir')).toEqual({ ok: true, value: homeElixir });
      expect(decodeOcrRegion(homePng, 'home.dark')).toEqual({ ok: true, value: homeDark });
      expect(decodeOcrRegion(homePng, 'home.gems')).toEqual({ ok: true, value: homeGems });
      expect(decodeOcrRegion(homePng, 'home.trophies')).toEqual({ ok: true, value: homeTrophies });

      // ARMY (1 region)
      const armyPct = i === 0 ? 0 : i === 1 ? 100 : randInt(101);
      const armyPng = decodePng(renderScreenPng(makeBaseState({ screen: 'ARMY' }), makeVillage({ armyPercent: armyPct })));
      expect(decodeOcrRegion(armyPng, 'army.percent')).toEqual({ ok: true, value: armyPct });

      // MATCH_FOUND (3 regions)
      const matchGold = i === 0 ? 0 : i === 1 ? 9_999_999 : randInt(1_500_000);
      const matchElixir = i === 0 ? 0 : i === 1 ? 9_999_999 : randInt(1_500_000);
      const matchDark = i === 0 ? 0 : i === 1 ? 199_999 : randInt(20_000);
      const matchPng = decodePng(
        renderScreenPng(
          makeBaseState({
            screen: 'MATCH_FOUND',
            currentBase: { baseIndex: i + 1, gold: matchGold, elixir: matchElixir, dark: matchDark, collectorsFull: (i % 4) as 0 | 1 | 2 | 3 },
          }),
          makeVillage(),
        ),
      );
      expect(decodeOcrRegion(matchPng, 'match.gold')).toEqual({ ok: true, value: matchGold });
      expect(decodeOcrRegion(matchPng, 'match.elixir')).toEqual({ ok: true, value: matchElixir });
      expect(decodeOcrRegion(matchPng, 'match.dark')).toEqual({ ok: true, value: matchDark });

      // BATTLE_END (5 regions)
      const stars = (i % 4) as 0 | 1 | 2 | 3;
      const endGold = i === 0 ? 0 : randInt(1_500_000);
      const endElixir = i === 0 ? 0 : randInt(1_500_000);
      const endDark = i === 0 ? 0 : randInt(20_000);
      const endTrophiesAbs = i === 0 ? 0 : i === 1 ? 30 : randInt(35);
      const signedTrophies = stars === 0 ? -endTrophiesAbs : endTrophiesAbs;
      const endPng = decodePng(
        renderScreenPng(
          makeBaseState({
            screen: 'BATTLE_END',
            lastBattleResult: { destruction: 75, stars, gold: endGold, elixir: endElixir, dark: endDark, trophiesDelta: signedTrophies },
          }),
          makeVillage(),
        ),
      );
      expect(decodeOcrRegion(endPng, 'end.stars')).toEqual({ ok: true, value: stars });
      expect(decodeOcrRegion(endPng, 'end.gold')).toEqual({ ok: true, value: endGold });
      expect(decodeOcrRegion(endPng, 'end.elixir')).toEqual({ ok: true, value: endElixir });
      expect(decodeOcrRegion(endPng, 'end.dark')).toEqual({ ok: true, value: endDark });
      expect(decodeOcrRegion(endPng, 'end.trophies')).toEqual({ ok: true, value: endTrophiesAbs });
    }
  }, 60_000);

  it('M-R4: writes mock/test/fixtures/<SCREEN>.png and <SCREEN>.json for all 9 screens', () => {
    mkdirSync(FIXTURES_DIR, { recursive: true });
    for (const fx of CANONICAL_FIXTURES) {
      const pngBuf = renderScreenPng(fx.game, fx.village);
      const pngPath = resolve(FIXTURES_DIR, `${fx.screen}.png`);
      const jsonPath = resolve(FIXTURES_DIR, `${fx.screen}.json`);
      const metadata = {
        screen: fx.screen,
        values: fx.values,
        collectorsFull: fx.collectorsFull,
        spellsReady: fx.spellsReady,
        trophySign: fx.trophySign,
      };
      writeFileSync(pngPath, pngBuf);
      writeFileSync(jsonPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');

      expect(existsSync(pngPath)).toBe(true);
      expect(existsSync(jsonPath)).toBe(true);
      const reloaded = decodePng(readFileSync(pngPath));
      expect(classifyPng(reloaded)).toBe(fx.screen);
      for (const [regionId, expectedVal] of Object.entries(fx.values)) {
        expect(decodeOcrRegion(reloaded, regionId as RegionId)).toEqual({ ok: true, value: expectedVal });
      }
    }
  });
});
