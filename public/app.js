const splashEl = document.getElementById('splash');
const form = document.getElementById('track-form');
const artistInput = document.getElementById('artist-input');
const titleInput = document.getElementById('title-input');
const submitBtn = document.getElementById('submit-btn');
const statusBanner = document.getElementById('status-banner');
const queueNote = document.getElementById('queue-note');

function showStatus(message, type) {
  statusBanner.textContent = message;
  statusBanner.className = `status-banner is-visible ${type === 'success' ? 'is-success' : 'is-error'}`;
}

function pluralizeTracks(count) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} трек`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} трека`;
  return `${count} треков`;
}

function renderQueueCount(pending) {
  if (typeof pending !== 'number') return;
  if (pending === 0) {
    queueNote.textContent = 'Очередь сейчас пустая — твой трек будет первым.';
  } else {
    queueNote.textContent = `Сейчас в очереди у диджея: ${pluralizeTracks(pending)}.`;
  }
}

async function fetchStats() {
  try {
    const res = await fetch('/api/stats');
    if (!res.ok) return;
    const data = await res.json();
    renderQueueCount(data.pending);
  } catch {
    // Ignore transient network errors
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();

  const artist = artistInput.value.trim();
  const title = titleInput.value.trim();
  const selectedGrade = form.querySelector('input[name="gradeGroup"]:checked');
  const gradeGroup = selectedGrade ? selectedGrade.value : '';

  if (!artist || !title) {
    showStatus('Заполни оба поля: исполнителя и название песни.', 'error');
    return;
  }

  if (!gradeGroup) {
    showStatus('Выбери, для какой дискотеки трек: 5–6, 7–8 или 9–11 класс.', 'error');
    return;
  }

  submitBtn.disabled = true;

  try {
    const res = await fetch('/api/tracks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ artist, title, gradeGroup })
    });

    const data = await res.json();

    if (!res.ok) {
      showStatus(data.error || 'Не удалось отправить трек. Попробуй ещё раз.', 'error');
      return;
    }

    const gradeLabel = `${data.track.gradeGroup.replace('-', '–')} класс`;
    showStatus(`Отправлено диджею (${gradeLabel}): ${data.track.artist} — ${data.track.title}`, 'success');
    artistInput.value = '';
    titleInput.value = '';
    artistInput.focus();
    if (data.stats) {
      renderQueueCount(data.stats.pending);
    }
  } catch {
    showStatus('Нет связи с сервером. Проверь подключение к Wi-Fi.', 'error');
  } finally {
    submitBtn.disabled = false;
  }
});

fetchStats();

if (splashEl) {
  setTimeout(() => {
    splashEl.classList.add('is-hidden');
    setTimeout(() => {
      splashEl.remove();
    }, 500);
  }, 4500);
}
