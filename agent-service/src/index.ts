import { createHttpServer } from './http.js';
import { DesktopStore } from './store.js';

const port = Number(process.env.WEB3D_AGENT_SERVICE_PORT ?? 8787);
const store = new DesktopStore();

await store.load();
const server = createHttpServer(store);

server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`Web3D Agent 桌面服务已启动：http://127.0.0.1:${port}\n`);
});

const stop = (): void => { server.close(() => process.exit(0)); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
