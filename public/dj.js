const STORAGE_KEY = 'school_disco_dj_pin';

const loginSection = document.getElementById('login-section');
const dashboardSection = document.getElementById('dashboard-section');
const loginForm = document.getElementById('login-form');
const pinInput = document.getElementById('pin-input');
const loginBtn = document.getElementById('login-btn');
const loginError = document.getElementById('login-error');
const logoutBtn = document.getElementById('logout-btn');

const connectionStatus = document.getElementById('connection-status');
const exportBtn = document.getElementById('export-btn');
const soundToggle = document.getElementById('sound-toggle');
const clearPlayedBtn = document.getElementById('clear-played-btn');
const clearAllBtn = document.getElementById('clear-all-btn');
const guestUrlEl = document.getElementById('guest-url');
const copyUrlBtn = document.getElementById('copy-url-btn');

const tabButtons = document.querySelectorAll('.tab-btn');
const gradeTabButtons = document.querySelectorAll('.grade-tab');
const countPending = document.getElementById('count-pending');
const countPlayed = document.getElementById('count-played');
const countAll = document.getElementById('count-all');
const gradeCountAll = document.getElementById('grade-count-all');
const gradeCount56 = document.getElementById('grade-count-5-6');
const gradeCount78 = document.getElementById('grade-count-7-8');
const gradeCount911 = document.getElementById('grade-count-9-11');
const searchInput = document.getElementById('search-input');
const trackList = document.getElementById('track-list');
const toastEl = document.getElementById('toast');

let currentPin = sessionStorage.getItem(STORAGE_KEY) || '';
let tracks = [];
let activeFilter = 'pending';
let activeGrade = 'all';
let soundEnabled = false;
let eventSource = null;
let toastTimer = null;

function showToast(message) {
  toastEl.textContent = message;
  toastEl.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove('is-visible');
  }, 2200);
}

async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy copy
    }
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

function playNotificationBeep() {
  if (!soundEnabled) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.19);
  } catch {
    // Ignore audio errors
  }
}

function formatTime(isoString) {
  try {
    const date = new Date(isoString);
    return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function formatGrade(gradeGroup) {
  if (gradeGroup === '5-6') return '5–6 класс';
  if (gradeGroup === '7-8') return '7–8 класс';
  if (gradeGroup === '9-11') return '9–11 класс';
  return '';
}

function updateCounts() {
  const byGrade = activeGrade === 'all'
    ? tracks
    : tracks.filter((t) => t.gradeGroup === activeGrade);
  const pending = byGrade.filter((t) => t.status === 'pending').length;
  const played = byGrade.filter((t) => t.status === 'played').length;
  countPending.textContent = String(pending);
  countPlayed.textContent = String(played);
  countAll.textContent = String(byGrade.length);

  const byStatus = activeFilter === 'all'
    ? tracks
    : tracks.filter((t) => t.status === activeFilter);
  gradeCountAll.textContent = String(byStatus.length);
  gradeCount56.textContent = String(byStatus.filter((t) => t.gradeGroup === '5-6').length);
  gradeCount78.textContent = String(byStatus.filter((t) => t.gradeGroup === '7-8').length);
  gradeCount911.textContent = String(byStatus.filter((t) => t.gradeGroup === '9-11').length);
}

function getFilteredTracks() {
  const query = searchInput.value.trim().toLowerCase();
  return tracks.filter((t) => {
    if (activeFilter !== 'all' && t.status !== activeFilter) return false;
    if (activeGrade !== 'all' && t.gradeGroup !== activeGrade) return false;
    if (!query) return true;
    return (
      t.artist.toLowerCase().includes(query) ||
      t.title.toLowerCase().includes(query) ||
      formatGrade(t.gradeGroup).toLowerCase().includes(query)
    );
  });
}

function renderTracks() {
  updateCounts();
  const visible = getFilteredTracks();
  trackList.innerHTML = '';

  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const title = document.createElement('strong');
    const sub = document.createElement('p');
    if (searchInput.value.trim()) {
      title.textContent = 'Ничего не найдено';
      sub.textContent = 'Попробуй другой запрос в поиске.';
    } else if (activeFilter === 'pending') {
      title.textContent = 'Очередь пуста';
      sub.textContent = 'Как только ученики отправят трек, он сразу появится здесь.';
    } else if (activeFilter === 'played') {
      title.textContent = 'Сыгранных треков пока нет';
      sub.textContent = 'Отмечай треки кнопкой «Сыграно», чтобы не путаться.';
    } else {
      title.textContent = 'Заявок пока нет';
      sub.textContent = 'Поделись ссылкой с учениками, чтобы они начали заказывать музыку.';
    }
    empty.append(title, sub);
    trackList.appendChild(empty);
    return;
  }

  for (const track of visible) {
    const row = document.createElement('article');
    row.className = `track-row${track.status === 'played' ? ' is-played' : ''}`;
    row.dataset.id = track.id;

    const info = document.createElement('div');
    info.className = 'track-info';

    const line = document.createElement('div');
    line.className = 'track-line';

    const artistSpan = document.createElement('span');
    artistSpan.className = 'track-artist';
    artistSpan.textContent = track.artist;

    const sepSpan = document.createElement('span');
    sepSpan.className = 'track-sep';
    sepSpan.textContent = '—';

    const titleSpan = document.createElement('span');
    titleSpan.textContent = track.title;

    line.append(artistSpan, sepSpan, titleSpan);

    const metaRow = document.createElement('div');
    metaRow.className = 'track-meta-row';

    const gradeText = formatGrade(track.gradeGroup);
    if (gradeText) {
      const badge = document.createElement('span');
      badge.className = 'grade-badge';
      badge.textContent = gradeText;
      metaRow.appendChild(badge);
    }

    const timeEl = document.createElement('span');
    timeEl.className = 'track-time';
    timeEl.textContent = `Отправлено в ${formatTime(track.createdAt)}`;
    metaRow.appendChild(timeEl);

    info.append(line, metaRow);

    const buttons = document.createElement('div');
    buttons.className = 'track-buttons';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn btn-primary btn-sm';
    copyBtn.textContent = 'Скопировать';
    copyBtn.addEventListener('click', async () => {
      const fullText = `${track.artist} - ${track.title}`;
      const ok = await copyText(fullText);
      if (ok) {
        copyBtn.textContent = 'Скопировано';
        copyBtn.classList.add('btn-copy-done');
        showToast(`Скопировано: ${fullText}`);
        setTimeout(() => {
          copyBtn.textContent = 'Скопировать';
          copyBtn.classList.remove('btn-copy-done');
        }, 1400);
      } else {
        showToast('Не удалось скопировать автоматически');
      }
    });

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'btn btn-secondary btn-sm';
    toggleBtn.textContent = track.status === 'played' ? 'Вернуть' : 'Сыграно';
    toggleBtn.addEventListener('click', () => {
      const nextStatus = track.status === 'played' ? 'pending' : 'played';
      updateTrackStatus(track.id, nextStatus);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn btn-danger btn-sm';
    delBtn.textContent = 'Удалить';
    delBtn.addEventListener('click', () => deleteTrack(track.id));

    buttons.append(copyBtn, toggleBtn, delBtn);
    row.append(info, buttons);
    trackList.appendChild(row);
  }
}

async function apiRequest(url, options = {}) {
  const headers = Object.assign(
    { 'X-DJ-PIN': currentPin },
    options.headers || {}
  );
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    logout();
    throw new Error('UNAUTHORIZED');
  }
  return res;
}

async function updateTrackStatus(id, status) {
  try {
    const res = await apiRequest(`/api/tracks/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
    if (!res.ok) return;
    const data = await res.json();
    const idx = tracks.findIndex((t) => t.id === id);
    if (idx !== -1) {
      tracks[idx] = data.track;
      renderTracks();
    }
  } catch {
    showToast('Ошибка обновления статуса');
  }
}

async function deleteTrack(id) {
  try {
    const res = await apiRequest(`/api/tracks/${id}`, { method: 'DELETE' });
    if (!res.ok) return;
    tracks = tracks.filter((t) => t.id !== id);
    renderTracks();
  } catch {
    showToast('Ошибка удаления трека');
  }
}

async function clearTracks(scope) {
  const message =
    scope === 'played'
      ? 'Удалить все сыгранные треки?'
      : 'Очистить весь список заявок?';
  if (!window.confirm(message)) return;

  try {
    const res = await apiRequest(`/api/tracks?scope=${scope}`, { method: 'DELETE' });
    if (!res.ok) return;
    const data = await res.json();
    tracks = data.tracks || [];
    renderTracks();
    showToast(scope === 'played' ? 'Сыгранные треки очищены' : 'Список очищен');
  } catch {
    showToast('Не удалось очистить список');
  }
}

function connectStream() {
  if (eventSource) {
    eventSource.close();
  }
  connectionStatus.textContent = 'Подключение к эфиру...';

  eventSource = new EventSource(`/api/stream?pin=${encodeURIComponent(currentPin)}`);

  eventSource.addEventListener('init', (event) => {
    const data = JSON.parse(event.data);
    tracks = data.tracks || [];
    connectionStatus.textContent = 'В эфире — новые заявки приходят автоматически';
    renderTracks();
  });

  eventSource.addEventListener('track_added', (event) => {
    const data = JSON.parse(event.data);
    if (data.track && !tracks.some((t) => t.id === data.track.id)) {
      tracks.unshift(data.track);
      renderTracks();
      playNotificationBeep();
      showToast(`Новый трек: ${data.track.artist} — ${data.track.title}`);
    }
  });

  eventSource.addEventListener('track_updated', (event) => {
    const data = JSON.parse(event.data);
    const idx = tracks.findIndex((t) => t.id === data.track.id);
    if (idx !== -1) {
      tracks[idx] = data.track;
      renderTracks();
    }
  });

  eventSource.addEventListener('track_deleted', (event) => {
    const data = JSON.parse(event.data);
    tracks = tracks.filter((t) => t.id !== data.id);
    renderTracks();
  });

  eventSource.addEventListener('tracks_cleared', (event) => {
    const data = JSON.parse(event.data);
    tracks = data.tracks || [];
    renderTracks();
  });

  eventSource.onerror = () => {
    connectionStatus.textContent = 'Переподключение...';
  };
}

function showDashboard() {
  loginSection.classList.add('hidden');
  dashboardSection.classList.remove('hidden');
  logoutBtn.classList.remove('hidden');
  guestUrlEl.textContent = `${window.location.origin}/`;
  connectStream();
}

function logout() {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  currentPin = '';
  sessionStorage.removeItem(STORAGE_KEY);
  dashboardSection.classList.add('hidden');
  logoutBtn.classList.add('hidden');
  loginSection.classList.remove('hidden');
  pinInput.value = '';
  pinInput.focus();
}

async function verifyAndEnter(pin, silent = false) {
  if (!silent) {
    loginBtn.disabled = true;
    loginError.classList.remove('is-visible');
  }
  try {
    const res = await fetch('/api/dj/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin })
    });
    if (!res.ok) {
      if (!silent) {
        const data = await res.json().catch(() => ({}));
        loginError.textContent = data.error || 'Неверный PIN-код.';
        loginError.classList.add('is-visible');
      } else {
        logout();
      }
      return;
    }
    currentPin = pin;
    sessionStorage.setItem(STORAGE_KEY, pin);
    showDashboard();
  } catch {
    if (!silent) {
      loginError.textContent = 'Не удалось подключиться к серверу.';
      loginError.classList.add('is-visible');
    }
  } finally {
    if (!silent) {
      loginBtn.disabled = false;
    }
  }
}

loginForm.addEventListener('submit', (event) => {
  event.preventDefault();
  verifyAndEnter(pinInput.value.trim(), false);
});

logoutBtn.addEventListener('click', logout);

function downloadTracksTxt() {
  if (tracks.length === 0) {
    showToast('Список пуст — нечего скачивать');
    return;
  }

  const groups = [
    { key: '5-6', label: '=== 5–6 класс ===' },
    { key: '7-8', label: '=== 7–8 класс ===' },
    { key: '9-11', label: '=== 9–11 класс ===' },
    { key: '', label: '=== Без класса ===' }
  ];

  const lines = [];
  for (const g of groups) {
    const items = tracks.filter((t) => (t.gradeGroup || '') === g.key);
    if (items.length === 0) continue;
    lines.push(g.label);
    for (const t of items) {
      const mark = t.status === 'played' ? '[сыграно] ' : '';
      lines.push(`${mark}${t.artist} - ${t.title}`);
    }
    lines.push('');
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `disco-tracks-${new Date().toISOString().slice(0, 10)}.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast(`Скачано треков: ${tracks.length}`);
}

exportBtn.addEventListener('click', downloadTracksTxt);

soundToggle.addEventListener('click', () => {
  soundEnabled = !soundEnabled;
  soundToggle.textContent = soundEnabled ? 'Звук: Вкл' : 'Звук: Выкл';
  if (soundEnabled) playNotificationBeep();
});

clearPlayedBtn.addEventListener('click', () => clearTracks('played'));
clearAllBtn.addEventListener('click', () => clearTracks('all'));

copyUrlBtn.addEventListener('click', async () => {
  const url = `${window.location.origin}/`;
  const ok = await copyText(url);
  showToast(ok ? 'Ссылка для учеников скопирована' : 'Не удалось скопировать ссылку');
});

for (const btn of tabButtons) {
  btn.addEventListener('click', () => {
    activeFilter = btn.dataset.filter;
    for (const b of tabButtons) {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    }
    renderTracks();
  });
}

for (const btn of gradeTabButtons) {
  btn.addEventListener('click', () => {
    activeGrade = btn.dataset.grade;
    for (const b of gradeTabButtons) {
      const active = b === btn;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    }
    renderTracks();
  });
}

searchInput.addEventListener('input', renderTracks);

if (currentPin) {
  verifyAndEnter(currentPin, true);
} else {
  pinInput.focus();
}
