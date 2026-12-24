/* Starts APEX with the repairs in apex/fixes on. APEX itself is not changed. */
import fs from 'node:fs';
import { install, report } from './fixes/index.mjs';
import { membersDir, startMembers, toProTrader } from './members/brain.mjs';

const here = (f) => new URL(f, import.meta.url);
if (!process.env.PROTRADER_ECON_CALENDAR) {
  const file = [here('../econ_calendar.json')].find((f) => fs.existsSync(f));
  if (file) process.env.PROTRADER_ECON_CALENDAR = file.pathname;
}
try {
  await install();
  console.log(`APEX repairs on: ${report.on.join(', ') || 'none'}`);
  if (report.off.length) console.error(`APEX repairs NOT on: ${report.off.join('; ')}`);
} catch (err) {
  console.error('APEX repairs could not be put on; APEX starts as built.', err?.message ?? err);
}
await import('./server/dist/index.js');

// The APEX that members follow. It starts only with every repair on, and never takes the owner's APEX down with it.
const token = process.env.APEX_INTERNAL_TOKEN || '', url = process.env.PROTRADER_INTERNAL_URL || '';
if (process.env.APEX_MEMBERS === '0' || !token || !url) console.log('APEX for members: off');
else if (report.off.length || !report.on.length) console.error('APEX for members: off, because a repair is not on');
else {
  try {
    const { ApexCoordinator } = await import('./server/dist/engine/apexCoordinator.js');
    await startMembers({ ApexCoordinator, dir: membersDir(process.env.APEX_DATA_DIR), send: toProTrader(url, token) });
    console.log('APEX for members: on');
  } catch (err) { console.error('APEX for members did not start:', err?.message ?? err); }
}
