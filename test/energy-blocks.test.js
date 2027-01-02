'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDevice, fakeClock } = require('./helpers');
const { energyDay, shiftDate } = require('../drivers/heatpump/lib/helpers');

const TODAY = '2026-03-16';
const ENERGY_CAPABILITIES = [
  'melpump_scop_30d', 'melpump_energy_signature', 'melpump_energy_this_month', 'melpump_heat_this_month',
  'melpump_cop_this_month', 'melpump_energy_last_month', 'melpump_energy_this_year', 'melpump_heat_this_year',
  'melpump_energy_this_season', 'melpump_energy_last_season',
];

/** MelPump's daily endpoint: one row per day with data, optionally dated. */
function energyApi({ dated = true, missing = [], date = (day) => day } = {}) {
  const calls = [];
  return {
    calls,
    getDailyEnergy: async (id, start, end) => {
      calls.push(`${start}..${end}`);
      const rows = [];
      for (let day = start; day <= end; day = shiftDate(day, 1)) {
        if (missing.includes(day)) continue;
        const kWh = Number(day.slice(-2));
        rows.push({
          ...(dated ? { Date: date(day) } : {}), Total: kWh, ProducedTotal: kWh * 3, Heating: kWh, OutdoorTemperature: -3,
        });
      }
      return rows;
    },
    getDayStates: async () => [],
  };
}

async function energyDevice(api) {
  const device = await createDevice({ api, store: { energyBase: 100, energyCountedThrough: '2026-03-10', timezone: 'Europe/Stockholm' } });
  for (const capability of ENERGY_CAPABILITIES) await device.addCapability(capability);
  return device;
}

const snapshot = (device) => ({
  base: device.getStoreValue('energyBase'),
  countedThrough: device.getStoreValue('energyCountedThrough'),
  values: Object.fromEntries(ENERGY_CAPABILITIES.map((c) => [c, device.getCapabilityValue(c)])),
});

async function run(api, t) {
  const clock = fakeClock(`${TODAY}T12:00:00Z`);
  t.after(() => clock.restore());
  const device = await energyDevice(api);
  await device.pollEnergy();
  return device;
}

test('dated rows give the same figures as undated ones, with far fewer requests', async (t) => {
  const plain = energyApi({ dated: false });
  const undated = snapshot(await run(plain, t));
  const blocks = energyApi();
  const device = await run(blocks, t);
  assert.deepEqual(snapshot(device), undated);
  assert.ok(blocks.calls.length < plain.calls.length / 2, `${blocks.calls.length} of ${plain.calls.length}`);
  assert.equal(blocks.calls[0], '2026-02-01..2026-03-15');
});

test('without a date every range is fetched on its own, after one try', async (t) => {
  const api = energyApi({ dated: false });
  const device = await run(api, t);
  assert.equal(device.energyRowsDated, false);
  assert.equal(api.calls.filter((call) => call === '2026-02-01..2026-03-15').length, 1);
  assert.ok(api.calls.includes('2026-03-11..2026-03-11'));
});

test('a day missing in the block is confirmed on its own and skipped', async (t) => {
  const api = energyApi({ missing: ['2026-03-12'] });
  const device = await run(api, t);
  assert.ok(api.calls.includes('2026-03-12..2026-03-12'));
  assert.equal(device.getStoreValue('energyCountedThrough'), '2026-03-15');
  assert.equal(device.getStoreValue('energyBase'), 100 + 11 + 13 + 14 + 15);
});

test('no requests when everything is final', async (t) => {
  const api = energyApi();
  const device = await run(api, t);
  await device.pollEnergy();
  const before = api.calls.length;
  await device.pollEnergy();
  assert.equal(api.calls.length, before);
});

test('the day of a row', () => {
  assert.equal(energyDay({ Date: '2026-03-14' }, 'Europe/Stockholm'), '2026-03-14');
  assert.equal(energyDay({ date: '2026-03-14T00:00:00' }, 'Europe/Stockholm'), '2026-03-14');
  assert.equal(energyDay({ Date: '2026-03-13T23:00:00Z' }, 'Europe/Stockholm'), '2026-03-14');
  assert.equal(energyDay({ Date: '2026-03-14T00:00:00+01:00' }, 'Europe/Stockholm'), '2026-03-14');
  assert.equal(energyDay({}, 'Europe/Stockholm'), null);
  assert.equal(energyDay({ Date: 'yesterday' }, 'Europe/Stockholm'), null);
});

test('months are fetched three at a time once a date has been seen, with the same figures', async () => {
  const month = async (rowsDated, api) => {
    const device = await energyDevice(api);
    device.energyRowsDated = rowsDated;
    for (let i = 0; i < 12; i++) await device.updatePeriodStats(TODAY);
    return { values: snapshot(device).values, cache: device.getStoreValue('monthStats') };
  };
  const single = energyApi();
  const grouped = energyApi();
  assert.deepEqual(await month(true, grouped), await month(null, single));
  assert.ok(grouped.calls.length < single.calls.length, `${grouped.calls.length} of ${single.calls.length}`);

  // A refused range is fetched month by month instead.
  const refusing = energyApi();
  const { getDailyEnergy } = refusing;
  refusing.getDailyEnergy = async (id, start, end) => {
    if (start.slice(0, 7) !== end.slice(0, 7)) throw Object.assign(new Error('Bad Request'), { status: 400 });
    return getDailyEnergy(id, start, end);
  };
  assert.deepEqual(await month(true, refusing), await month(null, energyApi()));
});
