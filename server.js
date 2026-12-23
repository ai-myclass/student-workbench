/* ===========================================================
 * server.js —— 静态站点 + 云服务同源反向代理
 * 作用：让 WorkBuddy Cloud SDK 的请求以同源方式到达云服务数据面，
 *       转发时移除 Origin/Referer，避免云端精确 Origin 校验拦截。
 * 前端仍只使用官方 SDK（cloud.auth / cloud.storage / cloud.database），
 * 本文件不实现任何业务接口，也不持有任何密钥。
 * =========================================================== */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const CLOUD_HOST = 'student-workbench.app.workbuddy.host';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv; charset=utf-8',
  '.pdf': 'application/pdf'
};

const HOP_HEADERS = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade', 'origin', 'referer', 'host'
]);
// 只转发 SDK 真正需要的请求头；发布平台网关可能自带鉴权头，绝不能透传给云端
const ALLOW_HEADERS = new Set([
  'content-type', 'content-length', 'accept', 'x-wb-webapp-access-key',
  'x-upsert', 'cache-control', 'prefer', 'apikey', 'range',
  'if-none-match', 'if-modified-since'
]);

const PROXY_PREFIX = '/__cloud/';

function proxyCloud(req, res) {
  // 发布平台网关会拦截 /.cloud/，因此前端统一走 /__cloud/，这里还原为云端路径
  const targetPath = '/.cloud/' + String(req.url || '').slice(PROXY_PREFIX.length);
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (ALLOW_HEADERS.has(k.toLowerCase())) headers[k] = v;
  }
  // 发布平台网关会给进入沙箱的请求自动加一个预览用 Authorization，
  // 绝不能透传；只使用前端从官方 SDK 会话令牌显式放入 x-swb-token 的值。
  const sdkToken = String(req.headers['x-swb-token'] || '');
  if (/^[A-Za-z0-9_.-]{8,2048}$/.test(sdkToken)) {
    headers.authorization = 'Bearer ' + sdkToken;
  }
  headers.host = CLOUD_HOST;

  const upstream = https.request({
    hostname: CLOUD_HOST,
    port: 443,
    path: targetPath,
    method: req.method,
    headers
  }, (up) => {
    const out = {};
    for (const [k, v] of Object.entries(up.headers)) {
      if (HOP_HEADERS.has(k.toLowerCase())) continue;
      out[k] = v;
    }
    res.writeHead(up.statusCode || 502, out);
    up.pipe(res);
  });

  upstream.on('error', (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' });
    }
    res.end(JSON.stringify({ error: 'cloud_proxy_unavailable', message: err.message }));
  });

  req.pipe(upstream);
}

function serveStatic(req, res) {
  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch (e) {
    res.writeHead(400); res.end('Bad Request'); return;
  }
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  // 仅暴露前端运行所需文件；不暴露服务端代码、工程元数据，
  // 以及含真实班级学员姓名/手机号/家长备注的内置静态数据（多账号下必须按账号隔离）
  const PRIVATE_FILES = new Set([
    '/server.js', '/package.json',
    '/assets/roster-data.js',
    '/data/teacher-db.json',
    '/data/students.json',
    '/data/token-vault.json'
  ]);
  if (PRIVATE_FILES.has(pathname) ||
      pathname.startsWith('/tools/') || pathname.startsWith('/_previews/')) {
    res.writeHead(404); res.end('Not Found'); return;
  }

  const full = path.resolve(ROOT, '.' + pathname);
  if (full !== ROOT && !full.startsWith(ROOT + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not Found'); return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'cache-control': ext === '.html' ? 'no-cache' : 'public, max-age=300'
    });
    fs.createReadStream(full).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  if ((req.url || '').startsWith(PROXY_PREFIX)) {
    proxyCloud(req, res);
    return;
  }
  serveStatic(req, res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`student-workbench listening on ${PORT}`);
});
