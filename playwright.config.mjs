import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./tests',workers:1,timeout:45000,
  use:{baseURL:'http://127.0.0.1:4177', viewport:{width:720,height:540},
    launchOptions:{executablePath:process.env.CHROMIUM_PATH || undefined,
      args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']}},
  webServer:{command:'node demo/server.mjs',url:'http://127.0.0.1:4177',reuseExistingServer:false}});
