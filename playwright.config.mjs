import {defineConfig} from '@playwright/test';
// PORT lets several test runs share the machine, such as parallel shards.
const url = 'http://127.0.0.1:' + (process.env.PORT ?? 4177);
export default defineConfig({testDir:'./tests',workers:1,timeout:45000,
  use:{baseURL:url, viewport:{width:720,height:540},
    launchOptions:{executablePath:process.env.CHROMIUM_PATH || undefined,
      args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']}},
  webServer:{command:'node demo/server.mjs',url,reuseExistingServer:false}});
