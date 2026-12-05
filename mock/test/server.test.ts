import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buttonCenter } from '../src/hit';
import { createMockServer, type MockServerHandle } from '../src/server';
import { INITIAL_VILLAGE, WALL_COST } from '../src/state';

const handles: MockServerHandle[] = [];
const tempDirs: string[] = [];

async function startTestServer(opts: { dbPath?: string; pace?: { searchMs: number; battleMs: number; trainMs: number; reloadMs: number } } = {}) {
  const dir = opts.dbPath ? null : mkdtempSync(join(tmpdir(), 'raidledger-mock-b03-'));
  if (dir) tempDirs.push(dir);
  const dbPath = opts.dbPath ?? join(dir!, 'mock.db');
  const pace = opts.pace ?? { searchMs: 40, battleMs: 120, trainMs: 80, reloadMs: 40 };
  const handle = createMockServer({ dbPath, pace });
  handles.push(handle);
  const { port } = await handle.start(0, '127.0.0.1');
  const baseUrl = `http://127.0.0.1:${port}`;
  return { handle, dbPath, baseUrl, pace };
}

async function req(baseUrl: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get('content-type') ?? '';
  const data = ct.includes('application/json') ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, data, headers: res.headers };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(async () => {
  while (handles.length > 0) {
    const h = handles.pop();
    if (h) await h.close();
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe('B-03: Game HTTP API, ledger, chaos, and restart persistence (PRD §6.8)', () => {
  it('M-4: Ledger deduplicates same key twice -> second is replayed:true, no state change, replay_hits=1', async () => {
    const { baseUrl } = await startTestServer();
    const wall = buttonCenter('HOME_WALL');
    const key = 'run_1/r1/s0/walls/a0';

    const first = await req(baseUrl, 'POST', '/input/tap', wall, { 'Idempotency-Key': key });
    expect(first.status).toBe(200);
    expect(first.data).toMatchObject({ accepted: true, applied: true, replayed: false, action: 'WALL_UPGRADE', target: 'HOME_WALL' });

    const second = await req(baseUrl, 'POST', '/input/tap', wall, { 'Idempotency-Key': key });
    expect(second.status).toBe(200);
    expect(second.data).toMatchObject({ accepted: true, applied: false, replayed: true, action: 'WALL_UPGRADE', target: 'HOME_WALL' });

    const ev = await req(baseUrl, 'GET', '/admin/evidence');
    expect(ev.status).toBe(200);
    const body = ev.data as { village: { gold: number }; totals: { wallUpgrades: number; duplicateIntentsBlocked: number } };
    expect(body.village.gold).toBe(INITIAL_VILLAGE.gold - WALL_COST);
    expect(body.totals.wallUpgrades).toBe(1);
    expect(body.totals.duplicateIntentsBlocked).toBe(1);

    const led = await req(baseUrl, 'GET', `/ledger/${encodeURIComponent(key)}`);
    expect(led.status).toBe(200);
    expect(led.data).toMatchObject({ found: true, entry: { key, action: 'WALL_UPGRADE' } });
  });

  it('M-5: A key on a no-op tap is NOT stored in intent_ledger', async () => {
    const { baseUrl } = await startTestServer();
    const key = 'run_1/r1/s0/train/a0';

    // Miss tap (0, 0) with Idempotency-Key
    const miss = await req(baseUrl, 'POST', '/input/tap', { x: 0, y: 0 }, { 'Idempotency-Key': key });
    expect(miss.status).toBe(200);
    expect(miss.data).toMatchObject({ accepted: false, applied: false, replayed: false });
    expect((await req(baseUrl, 'GET', `/ledger/${encodeURIComponent(key)}`)).data).toEqual({ found: false });

    // Open ARMY and tap ARMY_TRAIN when army is already 100% -> accepted, no-op -> key NOT stored
    await req(baseUrl, 'POST', '/input/tap', buttonCenter('HOME_ARMY'));
    const noopTrain = await req(baseUrl, 'POST', '/input/tap', buttonCenter('ARMY_TRAIN'), { 'Idempotency-Key': key });
    expect(noopTrain.status).toBe(200);
    expect(noopTrain.data).toMatchObject({ accepted: true, applied: false, replayed: false });
    expect((await req(baseUrl, 'GET', `/ledger/${encodeURIComponent(key)}`)).data).toEqual({ found: false });
  });

  it('M-7: NETWORK_DOWN -> worker endpoints 503, /admin/* 200; on expiry CONNECTION_LOST overlay is set', async () => {
    const { baseUrl } = await startTestServer();

    const setChaos = await req(baseUrl, 'POST', '/admin/chaos', { fault: 'NETWORK_DOWN', durationMs: 600 });
    expect(setChaos.status).toBe(200);

    // Worker endpoints return 503
    expect((await req(baseUrl, 'GET', '/health')).status).toBe(503);
    expect((await req(baseUrl, 'GET', '/screen.png')).status).toBe(503);
    expect((await req(baseUrl, 'POST', '/input/tap', buttonCenter('HOME_ARMY'))).status).toBe(503);
    expect((await req(baseUrl, 'GET', '/ledger/any-key')).status).toBe(503);

    // Admin endpoints remain 200
    expect((await req(baseUrl, 'GET', '/admin/chaos')).status).toBe(200);
    const evDown = await req(baseUrl, 'GET', '/admin/evidence');
    expect(evDown.status).toBe(200);
    expect((evDown.data as { totals: { tapsRejectedWhileDown: number } }).totals.tapsRejectedWhileDown).toBe(1);

    // Wait for expiry -> /health 200 and CONNECTION_LOST overlay is active (POPUP_RELOAD is live)
    await sleep(700);
    expect((await req(baseUrl, 'GET', '/health')).status).toBe(200);
    const reloadTap = await req(baseUrl, 'POST', '/input/tap', buttonCenter('POPUP_RELOAD'));
    expect(reloadTap.status).toBe(200);
    expect(reloadTap.data).toMatchObject({ accepted: true, target: 'POPUP_RELOAD' });
  });

  it('M-8: EMULATOR_FREEZE -> identical PNG bytes and ignored taps until /device/restart-app', async () => {
    const { baseUrl, pace } = await startTestServer();

    const png1 = await req(baseUrl, 'GET', '/screen.png');
    expect(png1.status).toBe(200);
    expect(png1.headers.get('content-type')).toContain('image/png');

    await req(baseUrl, 'POST', '/admin/chaos', { fault: 'EMULATOR_FREEZE', durationMs: 5000 });

    const tapFrozen = await req(baseUrl, 'POST', '/input/tap', buttonCenter('HOME_WALL'));
    expect(tapFrozen.status).toBe(200);
    expect(tapFrozen.data).toEqual({ accepted: false, applied: false, replayed: false, action: null, target: null });

    const png2 = await req(baseUrl, 'GET', '/screen.png');
    expect(png2.status).toBe(200);
    expect(Buffer.compare(png1.data as Buffer, png2.data as Buffer)).toBe(0);

    // Restart app clears freeze and returns to HOME after reloadMs
    const restart = await req(baseUrl, 'POST', '/device/restart-app', {});
    expect(restart.status).toBe(200);
    expect(restart.data).toEqual({ ok: true });

    await sleep(pace.reloadMs + 40);
    const tapAfter = await req(baseUrl, 'POST', '/input/tap', buttonCenter('HOME_ARMY'));
    expect(tapAfter.status).toBe(200);
    expect(tapAfter.data).toMatchObject({ accepted: true, target: 'HOME_ARMY' });
  });

  it('M-9: Restart persistence -> kill during battle, restart shows RELOAD_POPUP, battle result applied once', async () => {
    const { handle, dbPath, baseUrl, pace } = await startTestServer({
      pace: { searchMs: 30, battleMs: 180, trainMs: 80, reloadMs: 30 },
    });

    // Search -> MATCH_FOUND -> deploy on FIELD
    await req(baseUrl, 'POST', '/input/tap', buttonCenter('HOME_ATTACK'));
    await sleep(pace.searchMs + 40);
    const deployKey = 'run_restart/r1/s0/deploy/a0';
    const deploy = await req(
      baseUrl,
      'POST',
      '/input/taps',
      { points: [{ x: 360, y: 200 }, { x: 460, y: 260 }, { x: 560, y: 320 }] },
      { 'Idempotency-Key': deployKey },
    );
    expect(deploy.status).toBe(200);
    expect(deploy.data).toMatchObject({ accepted: true, applied: true, action: 'BATTLE_START', target: 'FIELD' });

    // Simulate process kill mid-battle
    await handle.close();
    handles.pop();

    // Restart against the same mock.db
    const restarted = await startTestServer({ dbPath, pace });

    // Screen was IN_BATTLE (!= HOME) so RELOAD_POPUP must be active
    const reloadTap = await req(restarted.baseUrl, 'POST', '/input/tap', buttonCenter('POPUP_RELOAD'));
    expect(reloadTap.status).toBe(200);
    expect(reloadTap.data).toMatchObject({ accepted: true, target: 'POPUP_RELOAD' });

    // Wait for battle resolution
    await sleep(pace.battleMs + 80);

    const led = await req(restarted.baseUrl, 'GET', `/ledger/${encodeURIComponent(deployKey)}`);
    expect(led.status).toBe(200);
    const ledBody = led.data as { found: boolean; entry: { result: { destruction: number; stars: number } | null } };
    expect(ledBody.found).toBe(true);
    expect(ledBody.entry.result).not.toBeNull();

    const ev = await req(restarted.baseUrl, 'GET', '/admin/evidence');
    const evBody = ev.data as { totals: { battles: number }; battles: { intentKey: string; endedAt: number | null }[] };
    expect(evBody.totals.battles).toBe(1);
    expect(evBody.battles[0]?.endedAt).not.toBeNull();
  });

  it('M-11 & SEC-3: Evidence totals equal table counts and invalid bodies return 400', async () => {
    const { baseUrl } = await startTestServer();

    // SEC-3: invalid tap body -> 400; /input/taps without Idempotency-Key -> 400
    expect((await req(baseUrl, 'POST', '/input/tap', { x: 'bad', y: 10 })).status).toBe(400);
    expect((await req(baseUrl, 'POST', '/input/taps', { points: [{ x: 350, y: 200 }] })).status).toBe(400);
    expect((await req(baseUrl, 'POST', '/admin/chaos', { fault: 'NOT_A_FAULT' })).status).toBe(400);

    // Trigger 2 wall upgrades + 1 replay + 1 ignored miss tap
    await req(baseUrl, 'POST', '/input/tap', buttonCenter('HOME_WALL'), { 'Idempotency-Key': 'w1' });
    await req(baseUrl, 'POST', '/input/tap', buttonCenter('HOME_WALL'), { 'Idempotency-Key': 'w1' });
    await req(baseUrl, 'POST', '/input/tap', buttonCenter('HOME_WALL'), { 'Idempotency-Key': 'w2' });
    await req(baseUrl, 'POST', '/input/tap', { x: 5, y: 5 });

    const ev = await req(baseUrl, 'GET', '/admin/evidence');
    expect(ev.status).toBe(200);
    const body = ev.data as {
      totals: {
        battles: number;
        trains: number;
        wallUpgrades: number;
        gemsSpent: number;
        tapsAccepted: number;
        tapsIgnored: number;
        tapsRejectedWhileDown: number;
        duplicateIntentsBlocked: number;
      };
      battles: unknown[];
      trains: unknown[];
      wallUpgrades: unknown[];
      recentTaps: unknown[];
    };

    expect(body.totals.wallUpgrades).toBe(body.wallUpgrades.length);
    expect(body.totals.wallUpgrades).toBe(2);
    expect(body.totals.battles).toBe(body.battles.length);
    expect(body.totals.trains).toBe(body.trains.length);
    expect(body.totals.gemsSpent).toBe(0);
    expect(body.totals.duplicateIntentsBlocked).toBe(1);
    expect(body.totals.tapsAccepted).toBe(3);
    expect(body.totals.tapsIgnored).toBe(1);
    expect(body.recentTaps.length).toBe(4);

    // /admin/reset wipes state cleanly
    const reset = await req(baseUrl, 'POST', '/admin/reset', { seed: 42 });
    expect(reset.status).toBe(200);
    expect(reset.data).toEqual({ ok: true });
    const evAfter = await req(baseUrl, 'GET', '/admin/evidence');
    expect((evAfter.data as { totals: { wallUpgrades: number } }).totals.wallUpgrades).toBe(0);
  });

  it('SEC: returns JSON 400 with no stack trace on malformed JSON, hides x-powered-by, and rejects oversized ledger keys', async () => {
    const { baseUrl } = await startTestServer();
    const badJson = await fetch(`${baseUrl}/input/tap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-valid-json',
    });
    expect(badJson.status).toBe(400);
    expect(badJson.headers.get('x-powered-by')).toBeNull();
    const text = await badJson.text();
    expect(text).not.toContain('SyntaxError');
    expect(text).not.toContain('node_modules');
    expect(JSON.parse(text)).toMatchObject({ error: { code: 'INVALID_JSON' } });

    const longKey = await fetch(`${baseUrl}/ledger/${'a'.repeat(300)}`);
    expect(longKey.status).toBe(400);
    expect(await longKey.json()).toMatchObject({ error: { code: 'INVALID_KEY' } });
  });
});
