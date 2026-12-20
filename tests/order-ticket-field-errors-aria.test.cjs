// Order ticket inline field errors (OT.render's bindErr, OT.validateCore) must reach a
// screen reader, not just a red border: the input needs aria-invalid/aria-describedby
// and the message container needs role="alert" so VoiceOver/NVDA announce it.
//   node --test tests/order-ticket-field-errors-aria.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '../protrader_mobile.html'), 'utf8');

// The four inline error containers inside the order ticket (limit/stop price,
// stop loss, take profit, lot size) must announce themselves when they fill in.
for (const id of ['otPriceErr', 'otSlErr', 'otTpErr', 'otVolErr']) {
  test(`${id}: ot-err container has role="alert" in the shipped markup`, () => {
    const re = new RegExp(`<div class="ot-err" id="${id}"[^>]*>`);
    const tag = html.match(re);
    assert.ok(tag, `missing <div id="${id}"> in protrader_mobile.html`);
    assert.match(tag[0], /role="alert"/);
  });
}

test('bindErr: sets aria-invalid + aria-describedby on the input, clears them when the error goes away', () => {
  const body = html.slice(html.indexOf('const bindErr = (inputId, errId, msg) => {'), html.indexOf('bindErr(\'otTp\', \'otTpErr\', errs.tp);') + 'bindErr(\'otTp\', \'otTpErr\', errs.tp);'.length);
  const src = `(() => {\n${body}\n})();`;

  function fakeEl() {
    const attrs = {};
    return {
      style: {},
      textContent: '',
      classList: { bad: false, toggle(cls, on) { this[cls] = !!on; } },
      setAttribute(k, v) { attrs[k] = String(v); },
      removeAttribute(k) { delete attrs[k]; },
      hasAttribute(k) { return k in attrs; },
      getAttribute(k) { return attrs[k]; },
    };
  }
  const otVol = fakeEl(), otVolErr = fakeEl();
  const elMap = { otVol, otVolErr };
  const ctx = vm.createContext({
    el: id => elMap[id] || null,
    errs: { volume: 'Enter a lot size.' },
  });
  vm.runInContext(src, ctx);

  assert.equal(otVol.getAttribute('aria-invalid'), 'true');
  assert.equal(otVol.getAttribute('aria-describedby'), 'otVolErr');
  assert.equal(otVol.classList.bad, true);
  assert.equal(otVolErr.style.display, 'flex');
  assert.equal(otVolErr.textContent, 'Enter a lot size.');

  // Fix the lot size: the field must stop claiming to be invalid, not just hide the message.
  ctx.errs.volume = undefined;
  vm.runInContext(src, ctx);
  assert.equal(otVol.getAttribute('aria-invalid'), 'false');
  assert.equal(otVol.hasAttribute('aria-describedby'), false);
  assert.equal(otVol.classList.bad, false);
  assert.equal(otVolErr.style.display, 'none');
});
