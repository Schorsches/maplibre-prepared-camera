// PROTOTYPE measurement. node measure.cjs fixture|live
const {chromium} = require('playwright');
const which = process.argv[2] || 'fixture';
(async () => {
  const b = await chromium.launch({executablePath: process.env.CHROMIUM_PATH, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    proxy: which === 'live' ? {server: process.env.HTTPS_PROXY, bypass: '127.0.0.1,localhost'} : undefined});
  try {
    const vps = [[720, 540, 1], [390, 844, 3]];
    const variants = which === 'live' ? ['prefetch=1&gate=1', 'prefetch=0&gate=1', 'prefetch=1&gate=0&warm=0'] : ['prefetch=1&gate=1', 'prefetch=0&gate=1', 'prefetch=1&gate=0&warm=0'];
    for (const [w, h, d] of vps) for (const v of variants) for (const dur of (which === 'live' ? [1600] : [1600, undefined])) {
      const ctx = await b.newContext({viewport: {width: w, height: h}, deviceScaleFactor: d}); const p = await ctx.newPage();
      p.on('pageerror', e => console.log('pageerror', e.message));
      await p.goto('http://127.0.0.1:4190/?style=' + which + '&' + v);
      await p.waitForFunction(() => window.P && P.map.loaded() && P.map.areTilesLoaded(), null, {timeout: 90000});
      const r = await p.evaluate(async dur => {
        const {map} = P; await new Promise(r => setTimeout(r, 300));
        const probe = document.createElement('canvas'); probe.width = 7; probe.height = 5; const pc = probe.getContext('2d', {willReadFrequently: true});
        let renders = 0, holes = 0, on = true;
        map.on('render', () => { if (!on || map.getContainer().querySelector('.gated-fly-warmup')) return; renders++; pc.drawImage(map.getCanvas(), 0, 0, 7, 5);
          const d = pc.getImageData(0, 0, 7, 5).data; for (let i = 0; i < d.length; i += 4) if (d[i] > 180 && d[i + 1] < 110 && d[i + 2] > 160) { holes++; break; } });
        const res = await P.run({center: [13.405, 52.52], zoom: 11, ...(dur ? {duration: dur} : {})});
        await map.once('idle'); on = false;
        for (const k of Object.keys(res)) if (typeof res[k] === 'number') res[k] = Math.round(res[k] * 100) / 100;
        return {...res, renders, framesWithHoles: holes, end: map.getCenter().toArray().map(x => +x.toFixed(4))};
      }, dur);
      console.log(`${w}x${h}@${d} ${v.padEnd(18)} dur=${dur ?? 'native'}`, JSON.stringify(r)); await ctx.close();
    }
  } finally { await b.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
