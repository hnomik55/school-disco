const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { Pool } = require('pg');

const PORT = Number(process.env.PORT) || 3000;
const DJ_PIN = (process.env.DJ_PIN || '8519').trim();
const DATABASE_URL = (process.env.DATABASE_URL || '').trim();
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'tracks.json');

const MAX_BODY_BYTES = 16 * 1024;
const MAX_FIELD_LEN = 120;
const RATE_LIMIT_MS = 8000;
const ALLOWED_GRADES = new Set(['5-6', '7-8', '9-11']);

// Storage state
let pool = null;
let usePostgres = false;
let tracks = [];
const sseClients = new Set();
const rateLimitMap = new Map();

function createPgPool(connectionString) {
  let useSsl = false;
  try {
    const parsed = new URL(connectionString);
    if (
      parsed.hostname.includes('.') ||
      parsed.searchParams.get('sslmode') === 'require'
    ) {
      useSsl = true;
    }
  } catch {
    useSsl = connectionString.includes('render.com');
  }
  return new Pool({
    connectionString,
    ssl: useSsl ? { rejectUnauthorized: false } : false
  });
}

function rowToTrack(row) {
  return {
    id: row.id,
    artist: row.artist,
    title: row.title,
    gradeGroup: row.grade_group || '',
    status: row.status || 'pending',
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at)
  };
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadTracksFromFile() {
  ensureDataDir();
  if (!fs.existsSync(DATA_FILE)) {
    tracks = [];
    saveTracksToFile();
    return;
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    tracks = Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('Ошибка чтения tracks.json, начинаем с пустого списка:', err.message);
    tracks = [];
  }
}

function saveTracksToFile() {
  ensureDataDir();
  const tmpFile = DATA_FILE + '.tmp';
  fs.writeFileSync(tmpFile, JSON.stringify(tracks, null, 2), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
}

async function initStorage() {
  if (!DATABASE_URL) {
    usePostgres = false;
    loadTracksFromFile();
    return;
  }

  pool = createPgPool(DATABASE_URL);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tracks (
      id TEXT PRIMARY KEY,
      artist TEXT NOT NULL,
      title TEXT NOT NULL,
      grade_group TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const result = await pool.query(
    'SELECT id, artist, title, grade_group, status, created_at FROM tracks ORDER BY created_at DESC'
  );
  tracks = result.rows.map(rowToTrack);
  usePostgres = true;
  console.log(`  PostgreSQL подключен, загружено треков: ${tracks.length}`);
}

async function storageAddTrack(track) {
  if (usePostgres) {
    await pool.query(
      `INSERT INTO tracks (id, artist, title, grade_group, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [track.id, track.artist, track.title, track.gradeGroup, track.status, track.createdAt]
    );
  }
  tracks.unshift(track);
  if (!usePostgres) {
    saveTracksToFile();
  }
}

async function storageUpdateStatus(id, status) {
  if (usePostgres) {
    await pool.query('UPDATE tracks SET status = $1 WHERE id = $2', [status, id]);
  }
  const track = tracks.find((t) => t.id === id);
  if (track) {
    track.status = status;
  }
  if (!usePostgres) {
    saveTracksToFile();
  }
  return track;
}

async function storageDeleteTrack(id) {
  if (usePostgres) {
    await pool.query('DELETE FROM tracks WHERE id = $1', [id]);
  }
  const index = tracks.findIndex((t) => t.id === id);
  if (index !== -1) {
    tracks.splice(index, 1);
  }
  if (!usePostgres) {
    saveTracksToFile();
  }
}

async function storageClearTracks(scope) {
  if (scope === 'played') {
    if (usePostgres) {
      await pool.query("DELETE FROM tracks WHERE status = 'played'");
    }
    tracks = tracks.filter((t) => t.status !== 'played');
  } else {
    if (usePostgres) {
      await pool.query('DELETE FROM tracks');
    }
    tracks = [];
  }
  if (!usePostgres) {
    saveTracksToFile();
  }
}

function broadcast(event, payload) {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(data);
    } catch {
      sseClients.delete(res);
    }
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.socket.remoteAddress || 'unknown';
}

function isAuthorized(req, urlObj) {
  const headerPin = req.headers['x-dj-pin'];
  const queryPin = urlObj.searchParams.get('pin');
  const provided = typeof headerPin === 'string' ? headerPin : queryPin;
  if (!provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(DJ_PIN);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function serveStatic(res, filePath) {
  const safePath = path.normalize(filePath);
  if (!safePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(safePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Страница не найдена');
      return;
    }
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    res.end(content);
  });
}

function getQueueStats() {
  const pending = tracks.filter((t) => t.status === 'pending').length;
  const played = tracks.filter((t) => t.status === 'played').length;
  return { pending, played, total: tracks.length };
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;
  const method = req.method;

  try {
    // Health check for cloud hosting (Render / Railway / VPS)
    if (method === 'GET' && pathname === '/health') {
      return sendJson(res, 200, {
        ok: true,
        storage: usePostgres ? 'postgres' : 'file',
        count: tracks.length
      });
    }

    // Public stats (how many tracks are waiting)
    if (method === 'GET' && pathname === '/api/stats') {
      return sendJson(res, 200, getQueueStats());
    }

    // Guest submits a track
    if (method === 'POST' && pathname === '/api/tracks') {
      const ip = getClientIp(req);
      const now = Date.now();
      const lastTime = rateLimitMap.get(ip) || 0;
      if (now - lastTime < RATE_LIMIT_MS) {
        const waitSec = Math.ceil((RATE_LIMIT_MS - (now - lastTime)) / 1000);
        return sendJson(res, 429, {
          error: `Подожди ${waitSec} сек. перед отправкой следующего трека.`
        });
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, {
          error: 'Некорректные данные запроса.'
        });
      }

      const artist = typeof body.artist === 'string' ? body.artist.trim().replace(/\s+/g, ' ') : '';
      const title = typeof body.title === 'string' ? body.title.trim().replace(/\s+/g, ' ') : '';
      const gradeGroup = typeof body.gradeGroup === 'string' ? body.gradeGroup.trim() : '';

      if (!artist || !title) {
        return sendJson(res, 400, { error: 'Укажи и исполнителя, и название трека.' });
      }
      if (!ALLOWED_GRADES.has(gradeGroup)) {
        return sendJson(res, 400, { error: 'Выбери, для какой дискотеки трек (5–6, 7–8 или 9–11 класс).' });
      }
      if (artist.length > MAX_FIELD_LEN || title.length > MAX_FIELD_LEN) {
        return sendJson(res, 400, { error: `Максимум ${MAX_FIELD_LEN} символов в поле.` });
      }

      const newTrack = {
        id: crypto.randomUUID(),
        artist,
        title,
        gradeGroup,
        status: 'pending',
        createdAt: new Date().toISOString()
      };

      await storageAddTrack(newTrack);
      rateLimitMap.set(ip, now);

      broadcast('track_added', { track: newTrack, stats: getQueueStats() });
      return sendJson(res, 201, { ok: true, track: newTrack, stats: getQueueStats() });
    }

    // DJ PIN verification
    if (method === 'POST' && pathname === '/api/dj/login') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, { error: 'Некорректный запрос.' });
      }
      const pin = typeof body.pin === 'string' ? body.pin.trim() : '';
      const a = Buffer.from(pin);
      const b = Buffer.from(DJ_PIN);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        return sendJson(res, 200, { ok: true });
      }
      return sendJson(res, 401, { error: 'Неверный PIN-код.' });
    }

    // DJ: list all tracks
    if (method === 'GET' && pathname === '/api/tracks') {
      if (!isAuthorized(req, urlObj)) {
        return sendJson(res, 401, { error: 'Требуется авторизация диджея.' });
      }
      return sendJson(res, 200, { tracks, stats: getQueueStats() });
    }

    // DJ: SSE live stream
    if (method === 'GET' && pathname === '/api/stream') {
      if (!isAuthorized(req, urlObj)) {
        return sendJson(res, 401, { error: 'Требуется авторизация диджея.' });
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      });
      res.write(`event: init\ndata: ${JSON.stringify({ tracks, stats: getQueueStats() })}\n\n`);
      sseClients.add(res);

      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(heartbeat);
          sseClients.delete(res);
        }
      }, 25000);

      req.on('close', () => {
        clearInterval(heartbeat);
        sseClients.delete(res);
      });
      return;
    }

    // DJ: update track status (pending <-> played)
    const patchMatch = pathname.match(/^\/api\/tracks\/([a-zA-Z0-9-]+)$/);
    if (method === 'PATCH' && patchMatch) {
      if (!isAuthorized(req, urlObj)) {
        return sendJson(res, 401, { error: 'Требуется авторизация диджея.' });
      }
      const id = patchMatch[1];
      const existing = tracks.find((t) => t.id === id);
      if (!existing) {
        return sendJson(res, 404, { error: 'Трек не найден.' });
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch {
        return sendJson(res, 400, { error: 'Некорректный JSON.' });
      }
      if (body.status === 'played' || body.status === 'pending') {
        const updated = await storageUpdateStatus(id, body.status);
        broadcast('track_updated', { track: updated, stats: getQueueStats() });
        return sendJson(res, 200, { ok: true, track: updated, stats: getQueueStats() });
      }
      return sendJson(res, 400, { error: 'Недопустимый статус.' });
    }

    // DJ: delete single track
    if (method === 'DELETE' && patchMatch) {
      if (!isAuthorized(req, urlObj)) {
        return sendJson(res, 401, { error: 'Требуется авторизация диджея.' });
      }
      const id = patchMatch[1];
      if (!tracks.some((t) => t.id === id)) {
        return sendJson(res, 404, { error: 'Трек не найден.' });
      }
      await storageDeleteTrack(id);
      broadcast('track_deleted', { id, stats: getQueueStats() });
      return sendJson(res, 200, { ok: true, id, stats: getQueueStats() });
    }

    // DJ: clear tracks (all or played)
    if (method === 'DELETE' && pathname === '/api/tracks') {
      if (!isAuthorized(req, urlObj)) {
        return sendJson(res, 401, { error: 'Требуется авторизация диджея.' });
      }
      const scope = urlObj.searchParams.get('scope') || 'all';
      await storageClearTracks(scope);
      broadcast('tracks_cleared', { tracks, stats: getQueueStats() });
      return sendJson(res, 200, { ok: true, tracks, stats: getQueueStats() });
    }

    // --- Static pages ---
    if (method === 'GET') {
      if (pathname === '/' || pathname === '/index.html') {
        return serveStatic(res, path.join(PUBLIC_DIR, 'index.html'));
      }
      if (pathname === '/dj' || pathname === '/admin' || pathname === '/dj.html') {
        return serveStatic(res, path.join(PUBLIC_DIR, 'dj.html'));
      }
      return serveStatic(res, path.join(PUBLIC_DIR, pathname));
    }

    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
  } catch (err) {
    console.error('Ошибка обработки запроса:', err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: 'Внутренняя ошибка сервера.' });
    }
  }
});

function getLocalAddresses() {
  const nets = os.networkInterfaces();
  const addrs = [];
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const net of list) {
      if (net.family === 'IPv4' && !net.internal) {
        addrs.push(net.address);
      }
    }
  }
  return addrs;
}

async function start() {
  await initStorage();
  server.listen(PORT, '0.0.0.0', () => {
    console.log('\n===========================================');
    console.log('  ШКОЛЬНАЯ ДИСКОТЕКА — СЕРВЕР ЗАПУЩЕН');
    console.log('===========================================');
    console.log(`  Хранилище:     ${usePostgres ? 'PostgreSQL (облако)' : 'data/tracks.json (локально)'}`);
    console.log(`  Для учеников:  http://localhost:${PORT}`);
    console.log(`  Админка DJ:    http://localhost:${PORT}/dj`);
    console.log(`  PIN диджея:    ${DJ_PIN}`);
    const ips = getLocalAddresses();
    if (ips.length > 0) {
      console.log('\n  В локальной сети (Wi-Fi школы):');
      for (const ip of ips) {
        console.log(`  -> http://${ip}:${PORT}`);
        console.log(`  -> http://${ip}:${PORT}/dj`);
      }
    }
    console.log('===========================================\n');
  });
}

start().catch((err) => {
  console.error('Критическая ошибка запуска сервера:', err);
  process.exit(1);
});
