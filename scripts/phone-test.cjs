const { execFileSync } = require('child_process');
const URL_ = 'https://satyanarayanjewellery.github.io/shop/';
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8' });
const wait = (s) => new Promise((r) => setTimeout(r, s * 1000));
const say = (ok, name, info) => console.log(`${ok === true ? 'PASS' : ok === false ? 'FAIL' : ok}  ${name}: ${info}`);
let ws, id = 0;
const calls = new Map();
async function connect() {
  if (ws) ws.close();
  for (let i = 0; i < 20; i++) {
    const tabs = await fetch('http://127.0.0.1:9333/json').then((r) => r.json()).catch(() => []);
    const tab = tabs.find((t) => t.type === 'page' && t.url.startsWith(URL_) && !t.url.includes('/admin'));
    if (tab) {
      ws = new WebSocket(tab.webSocketDebuggerUrl);
      ws.onmessage = (e) => { const m = JSON.parse(e.data); if (calls.has(m.id)) { calls.get(m.id)(m); calls.delete(m.id); } };
      await new Promise((r, x) => { ws.onopen = r; ws.onerror = () => x(new Error('Chrome refused the connection')); });
      return;
    }
    await wait(1);
  }
  throw new Error('Shop page not found in Chrome');
}
async function run(code, limit = 20) {
  const n = ++id;
  const reply = new Promise((r, x) => { calls.set(n, r); setTimeout(() => x(new Error('The app did not answer')), limit * 1000); });
  ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression: code, awaitPromise: true, returnByValue: true, userGesture: true } }));
  const m = await reply;
  if (m.error || m.result.exceptionDetails) throw new Error(m.error ? m.error.message : m.result.exceptionDetails.exception?.description || 'App error');
  return m.result.result.value;
}
// Android pauses the app when another app is on screen: bring it back and carry on.
const openApp = () => adb('shell', 'am', 'start', '-a', 'android.intent.action.VIEW', '-d', URL_);
async function front(view) {
  for (let i = 0; i < 4; i++) {
    if (await run('typeof loadPriceAlerts === "function" && document.visibilityState === "visible"', 4).catch(() => false)) {
      if (view) await run(`document.querySelector('.app-nav-mobile[data-app-view="${view}"]').click()`);
      return;
    }
    console.log('Opening the shop app again. Please stay in it...');
    openApp(); await wait(6);
    await connect().catch(() => {});
    await until('state.prices && document.querySelector(".app-nav-mobile")', 15);
  }
  throw new Error('The shop app is not staying open on the screen');
}
async function until(code, seconds) {
  for (let i = 0; i < seconds; i++) { const v = await run(code).catch(() => null); if (v) return v; await wait(1); }
  return null;
}
async function main() {
  if (typeof WebSocket === 'undefined') throw new Error('Node 22 or newer is needed. You have ' + process.version);
  console.log('Opening the shop app. Stay in it for 4 minutes...');
  openApp();
  await wait(6);
  adb('forward', 'tcp:9333', 'localabstract:chrome_devtools_remote');
  await connect();
  let version = await until('APP_VERSION', 20);
  for (let i = 0; i < 3 && version !== 'v1.1.07'; i++) {
    console.log(`Phone has ${version}. Updating...`);
    await run('location.reload()').catch(() => {}); await wait(12); await connect();
    version = await until('APP_VERSION', 20);
  }
  say(version === 'v1.1.07' ? true : 'CHECK', 'Version', version);
  if (!(await run('typeof priceAlertCanRearm === "function"'))) throw new Error('The phone still has the old app. Try again in 10 minutes');

  const price = await until('state.live.goldLanded && state.prices && state.prices.gold916Gram', 40);
  say(!!price, 'Live gold 916 price', price ? 'Rs ' + price.toFixed(2) + ' per gram' : 'no live price');
  if (price) {
    await front('rates');
    // Test alerts end in .37, so one left by a stopped run can be told apart from the owner's.
    const old = await run(`loadPriceAlerts().filter(a => a.metal === 'gold916' && a.condition === 'below' && Math.round(a.target * 100) % 100 === 37).map(a => a.id)`);
    for (const x of old) await run(`document.querySelector('[data-remove-alert="${x}"]')?.click()`);
    if (old.length) console.log('Removed the test alert left from last time.');
    if (await run('Notification.permission') === 'default') {
      console.log('>>> Look at the shop app and tap ALLOW (60 seconds)');
      await run(`void document.getElementById('btn-price-alert-notify').click()`);
      await until('Notification.permission !== "default"', 60);
    }
    const permission = await run('Notification.permission');
    const before = await run('loadPriceAlerts().map(a => a.id)');
    if (before.length >= 6) say('NOT TESTED', 'Price alert', 'you already have 6 alerts; remove one first');
    else {
      await run(`(() => { const set = (i, v) => { document.getElementById(i).value = v; };
        set('alert-metal-select', 'gold916'); set('alert-condition-select', 'below'); set('alert-target-input', '${Math.round(price + 100) + 0.37}');
        document.getElementById('btn-save-price-alert').click(); })()`);
      const find = `loadPriceAlerts().find(a => !${JSON.stringify(before)}.includes(a.id))`;
      const alert = await until(`(${find}) || null`, 5);
      try {
        say(!!(alert && alert.triggered), 'Alert goes off', alert ? (alert.triggered ? 'yes' : 'saved, but did not go off') : 'could not be saved');
        if (alert) {
          await wait(3);
          const shown = await run(`navigator.serviceWorker.getRegistration().then(r => r ? r.getNotifications() : []).then(n => n.some(x => x.tag === 'price-alert-${alert.id}'))`);
          const onPhone = adb('shell', 'dumpsys', 'notification', '--noredact').includes(`price-alert-${alert.id}`);
          if (permission !== 'granted') say('NOT TESTED', 'Phone notification', 'permission is ' + permission);
          else say(shown || onPhone, 'Phone notification', shown || onPhone ? 'it appeared' : 'it did not appear');
          console.log('Watching 60 seconds for repeats...');
          for (let i = 0; i < 12; i++) { await wait(5); await front(); }
          const later = await run(`${find} || null`);
          say(!!later && later.triggeredAt === alert.triggeredAt, 'No repeated alert', later && later.triggeredAt === alert.triggeredAt ? 'went off only once' : 'it changed or repeated');
        }
      } finally {
        if (alert) {
          await front('rates');
          await run(`document.querySelector('[data-remove-alert="${alert.id}"]')?.click()`);
          say(!(await run(`loadPriceAlerts().some(a => a.id === '${alert.id}')`)), 'Test alert removed', 'your own alerts were not touched');
        }
      }
    }
  }

  const openChart = async () => { await front('charts'); await run(`document.querySelector('[data-chart-style="candle"]').click()`); };
  await openChart(); await wait(3);
  for (const metal of ['gold', 'silver']) {
    const good = [], bad = [];
    for (const bar of ['1m', '5m', '10m', '30m', '1h', '1d']) {
      await openChart();
      await run(`document.querySelector('[data-candle-metal="${metal}"]').click(); document.querySelector('[data-candle-bar="${bar}"]').click()`);
      const n = await until(`candleState.metal === '${metal}' && candleState.bar === '${bar}' && candleState.drawn.startsWith('${metal}:${bar}') && candleState.bars.length`, 40);
      (n ? good : bad).push(n ? `${bar}=${n}` : bar);
    }
    say(!bad.length, `${metal} chart candles`, good.join(' ') + (bad.length ? ' | NO CANDLES: ' + bad.join(' ') : ''));
  }
  await openChart();
  await run(`document.querySelector('[data-candle-metal="gold"]').click(); document.querySelector('[data-candle-bar="1m"]').click()`); await wait(4);
  const last = 'JSON.stringify(candleState.bars[candleState.bars.length - 1])';
  const first = await run(last); let moved = false;
  for (let i = 0; i < 30 && !moved; i++) { await wait(1); moved = (await run(last)) !== first; }
  say(moved ? true : 'NOT SURE', 'Chart moves live', moved ? 'yes' : 'no change in 30 seconds; market may be quiet');
}
main().catch((e) => console.log('STOPPED: ' + e.message)).finally(() => {
  try { adb('forward', '--remove', 'tcp:9333'); } catch {}
  console.log('--- FINISHED. Send a screenshot of this. ---'); process.exit();
});
