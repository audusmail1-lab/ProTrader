/* Starts APEX with the repairs in apex/fixes on. APEX itself is not changed. */
import fs from 'node:fs';
import { install, report } from './fixes/index.mjs';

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
