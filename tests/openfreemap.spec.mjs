import {test, expect} from '@playwright/test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

test('OpenFreeMap Liberty on plugin defaults: fly Germersheim to Berlin without forced frames, jump back', async ({page}) => {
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
  // Plugin defaults: the demo passes no options unless the URL names them.
  await page.goto('/?style=live');
  await page.waitForFunction(()=>document.querySelector('#status').textContent==='Ready.',null,{timeout:60000});
  const result=await page.evaluate(async()=>{
    const {controller}=await import('/demo/app.js');
    const summarize=()=> {
      const features=controller.map.queryRenderedFeatures();
      return {symbols:features.filter(f=>f.layer.type==='symbol').length,center:controller.map.getCenter().toArray()};
    };
    let holds=0;
    controller.addEventListener('flighthold',()=>holds++);
    const flight=await controller.flyTo({center:[13.405,52.52],zoom:11,duration:1600});
    await controller.map.once('idle');
    const berlin=summarize();
    const jump=await controller.jumpTo({center:[8.37,49.19],zoom:12});
    return {flight,holds,berlin,jump,germersheim:summarize()};
  });
  console.log('OpenFreeMap', JSON.stringify(result));
  expect(result.flight.mode).toBe('flight');
  expect(result.flight.forcedAdvances).toBe(0);
  expect(result.berlin.center[0]).toBeCloseTo(13.405,3);
  expect(result.berlin.symbols).toBeGreaterThan(0);
  expect(result.jump.mode).toBe('jump');
  expect(result.germersheim.symbols).toBeGreaterThan(0);
});
