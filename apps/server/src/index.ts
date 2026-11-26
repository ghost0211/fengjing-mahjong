import os from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMahjongServer } from './server.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../..');

const port = Number(process.env.PORT || '3002');
const host = process.env.HOST || '0.0.0.0';
const hostName = process.env.HOST_NAME || `${os.hostname()} (枫泾房主)`;
const dbPath = process.env.DB_PATH || resolve(repoRoot, 'apps/server/data/fengjing.sqlite');
const staticDir = process.env.STATIC_DIR || resolve(repoRoot, 'apps/client/dist');

const running = await startMahjongServer({
  port,
  host,
  hostName,
  dbPath,
  staticDir,
  enableLanBeacon: process.env.DISABLE_LAN_BEACON !== '1',
});

console.log('\n================================================');
console.log('  🀄 枫泾麻将联机服务已启动（支持局域网自动发现）');
console.log('================================================');
console.log(`  本机访问:   http://127.0.0.1:${running.port}`);
for (const ip of running.ips) {
  console.log(`  局域网地址: http://${ip}:${running.port}`);
}
console.log('  同 Wi-Fi 下手机/平板/电脑浏览器打开上述地址即可联机');
console.log('================================================\n');

const shutdown = async () => {
  console.log('\n正在关闭枫泾麻将服务...');
  await running.close();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
