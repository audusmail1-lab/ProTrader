/* The order ticket's result line (#otStatus) is the only place the app reports
   submit/validation/fill/reject outcomes. It must be a live region so a screen
   reader announces those outcomes without the user having to go looking for them. */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../protrader_mobile.html'),'utf8');

test('otStatus is an aria-live region', () => {
  const match=html.match(/<div class="ot-status" id="otStatus"[^>]*>/);
  assert.ok(match,'otStatus div found');
  assert.match(match[0],/role="status"/);
  assert.match(match[0],/aria-live="polite"/);
});

test('OT.status() only ever sets textContent/className, never attributes (safe to make it a live region)', () => {
  const start=html.indexOf('  status(msg, cls) {');
  const end=html.indexOf('\n  },\n',start);
  assert.ok(start>=0&&end>start,'OT.status() found');
  const body=html.slice(start,end);
  assert.doesNotMatch(body,/setAttribute|removeAttribute|aria-live/);
  assert.match(body,/el\.textContent\s*=/);
});
