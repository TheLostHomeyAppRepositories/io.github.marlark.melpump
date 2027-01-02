'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createDevice, fakeClock } = require('./helpers');

const MINUTE = 60 * 1000;

/** A device with the holiday switch, whose writes are recorded instead of sent. */
async function managedDevice() {
  const writes = [];
  const device = await createDevice({ api: { setDeviceState: async (id, state) => writes.push(state) } });
  device.write = async (fn) => fn();
  await device.addCapability('melpump_holiday_switch');
  await device.addCapability('melpump_holiday_until');
  return { device, writes };
}

const report = (device, manage) => device.applyManaged(manage);

test('holiday mode and forced hot water show what the heat pump reports', async () => {
  const { device, writes } = await managedDevice();
  await report(device, { holidayMode: true, forcedHotWaterMode: true });
  assert.equal(device.getCapabilityValue('melpump_holiday_switch'), true);
  assert.equal(device.getStoreValue('holidaySet'), true);
  assert.equal(device.getWidgetControl().holiday, true);
  assert.equal(device.managedReported.force_hot_water, true);
  assert.deepEqual(writes, [], 'a report is never sent back');
});

test('without a report the last sent value stays', async (t) => {
  const { device } = await managedDevice();
  await device.setFunction('holiday', true);
  const clock = fakeClock(Date.now() + 60 * MINUTE);
  t.after(() => clock.restore());
  for (const manage of [undefined, null, {}, { holidayMode: null }]) await report(device, manage);
  assert.equal(device.getCapabilityValue('melpump_holiday_switch'), true);
  assert.equal(device.getStoreValue('holidaySet'), true);
});

test('a late report right after a change keeps the switch and the end time', async (t) => {
  const { device } = await managedDevice();
  const clock = fakeClock(Date.now());
  t.after(() => clock.restore());
  await report(device, { holidayMode: false });
  await device.setFunction('holiday', true);
  await device.setHolidayUntil(Date.now() + 24 * 60 * MINUTE);

  await report(device, { holidayMode: false });
  assert.equal(device.getCapabilityValue('melpump_holiday_switch'), true);
  assert.ok(device.holidayUntil);

  // Still off long after: shown as off, but never seen on, so the end time is kept.
  clock.advance(20 * MINUTE);
  await report(device, { holidayMode: false });
  assert.equal(device.getCapabilityValue('melpump_holiday_switch'), false);
  assert.ok(device.holidayUntil);
});

test('switched off outside Homey: the end times are dropped', async () => {
  const { device } = await managedDevice();
  await device.setFunction('holiday', true);
  await device.setHolidayUntil(Date.now() + 24 * 60 * MINUTE);
  await device.setFunction('force_hot_water', true);
  await device.setBoostUntil(Date.now() + 30 * MINUTE);
  await report(device, { holidayMode: true, forcedHotWaterMode: true });
  await report(device, { holidayMode: false, forcedHotWaterMode: false });
  assert.equal(device.holidayUntil, null);
  assert.equal(device.boostUntil, null);
  assert.equal(device.getCapabilityValue('melpump_holiday_switch'), false);
});
