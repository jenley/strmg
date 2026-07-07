import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from './server/bootstrap.js';
import { setupLogCapture } from './server/logCapture.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 启动日志捕获（写入 data/logs/ 目录）
const logCapture = setupLogCapture({ logDir: path.join(__dirname, 'data', 'logs'), maxFiles: 7 });

// 全局异常处理 (防止未捕获异常导致进程退出)
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});

// 优雅关闭
function shutdown(signal) {
  console.log(`[shutdown] 收到 ${signal}, 正在关闭...`);
  server.close(() => {
    console.log('[shutdown] 服务已关闭');
    process.exit(0);
  });
  // 10 秒后强制退出
  setTimeout(() => { process.exit(1); }, 10000);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

const { server, port } = createServer(__dirname);

server.listen(port, () => {
  console.log(`strmg listening on http://localhost:${port}`);
});
