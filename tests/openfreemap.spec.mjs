import {test, expect} from '@playwright/test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

test('OpenFreeMap Liberty renders Karlsruhe and flies to Germersheim', async ({page}) => {
  test.skip(process.env.OPENFREEMAP_LIVE !== '1', 'Opt-in test contacts the public OpenFreeMap tile service.');
  test.setTimeout(360000);
  // For runners where only system HTTP clients can use the outbound proxy.
  // This route is test-only. Application traffic always uses MapLibre's own transport.
  if (process.env.OPENFREEMAP_CURL === '1') {
    const fetch = promisify(execFile);
    await page.context().route('https://tiles.openfreemap.org/**', async route => {
      try {
        const {stdout} = await fetch('curl',['--fail','--silent','--show-error','--location',
          '--max-time','20',route.request().url()],{encoding:'buffer',maxBuffer:24*1024*1024});
        await route.fulfill({body:stdout,headers:{'access-control-allow-origin':'*'}});
      } catch {
        await route.abort().catch(()=>{});
      }
    });
  }
  await page.goto('/?style=live&maxWaitMs=45000');
  await page.waitForFunction(()=>document.querySelector('#status').textContent==='Ready.',null,{timeout:60000});
  const result=await page.evaluate(async()=>{
    const {controller}=await import('/demo/app.js');
    const summarize=()=> {
      const features=controller.map.queryRenderedFeatures();
      return {total:features.length,symbols:features.filter(f=>f.layer.type==='symbol').length,center:controller.map.getCenter().toArray()};
    };
    const jump=await controller.jumpTo({center:[8.4037,49.0069],zoom:13});
    const karlsruhe=summarize();
    const positions=[];
    controller.addEventListener('flightprogress',e=>positions.push(e.detail.k));
    const flight=await controller.flyTo({center:[8.37,49.19],zoom:12,duration:900});
    return {jump,karlsruhe,flight,positions,germersheim:summarize()};
  });
  console.log('OpenFreeMap', JSON.stringify(result));
  expect(result.jump.mode).toBe('jump');
  expect(result.flight.mode).toBe('flight');
  expect(result.positions.length).toBeGreaterThan(10);
  expect(result.positions.at(-1)).toBe(1);
  expect(result.karlsruhe.symbols).toBeGreaterThan(0);
  expect(result.germersheim.symbols).toBeGreaterThan(0);
  expect(result.germersheim.center[0]).toBeCloseTo(8.37);
});
