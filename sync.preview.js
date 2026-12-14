const syncKey = 'journey-shell-server-v1-' + journeyConnection.mode;
const authKey = syncKey + '-account';
const messages = {
  INVALID_CODE: 'Код путешественника не найден. Проверь его и попробуй снова.',
  DAILY_LIMIT: 'Сегодня ты уже завершил локацию. Завершить следующую можно после полуночи по Москве.',
  TASKS_LEFT: 'Сначала выполни все три обязательных задания.',
  CLOSED: 'Сервер путешествия пока закрыт.',
  CONFLICT: 'На другом устройстве появился новый прогресс. Проверь текущие задания.',
  TEMPORARY: 'Сервер временно недоступен. Изменения сохранены в этом браузере и будут отправлены при восстановлении связи.',
};
let account = readLocal(authKey);
let baseline;
let sendTimer;
let sending;
let finishing = false;
let finishingLocation = null;
let clockOffset = 0;
let lastSync = 0;
let authBusy = false;

function readLocal(name) {
  try { return JSON.parse(localStorage.getItem(name)); } catch (_) { return null; }
}

function writeLocal(name, data) {
  try {
    localStorage.setItem(name, JSON.stringify(data));
    return true;
  } catch (_) {
    feedback('Браузер не сохраняет данные на устройстве. Сохрани код путешественника.');
    return false;
  }
}

function initialState() {
  const cached = readLocal(syncKey);
  if (account?.code && cached?.baseline && cached?.state?.traveler === account.code) {
    baseline = cached.baseline;
    return cached.state;
  }
  return {version: 1, items: D.map(() => ({done: [null, null], mouse: false, code: null}))};
}

function feedback(message) {
  const target = document.getElementById('journeyFeedback');
  target.textContent = message;
  target.hidden = !message;
}

function showFailure(error) {
  feedback(messages[error.code] || messages.TEMPORARY);
}

function networkError(code) {
  return Object.assign(new Error(code), {code});
}

async function request(action, payload = {}) {
  if (!journeyConnection.endpoint) throw networkError('CLOSED');
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      let result;
      try {
        const response = await fetch(journeyConnection.endpoint, {
          method: 'POST',
          body: JSON.stringify({action, mode: journeyConnection.mode, ...payload,
            ...(journeyConnection.ticket ? {ticket: journeyConnection.ticket} : {})}),
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'follow',
          signal: controller.signal,
        });
        if (!response.ok) throw networkError('TEMPORARY');
        result = await response.json();
      } finally {
        clearTimeout(timeout);
      }
      if (!result.ok) throw networkError(result.error || 'TEMPORARY');
      clockOffset = result.serverTime - Date.now();
      lastSync = Date.now();
      return result;
    } catch (error) {
      if (error.code && !['BUSY', 'TEMPORARY'].includes(error.code)) throw error;
      if (attempt === 3) throw networkError('TEMPORARY');
      await new Promise(resolve => setTimeout(resolve, 350 * 2 ** attempt + Math.random() * 250));
    }
  }
}

function secureId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte =>
    byte.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function stored() {
  return writeLocal(syncKey, {baseline, state: s});
}

function itemIndex(state) {
  return state.items.findIndex(item => !item.code);
}

function pickTask(index, task, value) {
  const item = s.items[index];
  if (index !== count() || item.done[task] !== null || ![0, 1].includes(value)) return;
  item.choice ||= [...item.done];
  item.choice[task] = value;
  document.getElementById('ready' + task).disabled = false;
  save();
}

function patchBetween(before, after) {
  if (!before) return {};
  const patch = {};
  if (after.scene > before.scene) patch.scene = after.scene;
  if (after.started && !before.started) patch.started = true;
  const index = itemIndex(before);
  if (index === -1 || index !== itemIndex(after)) return patch;
  const a = before.items[index];
  const b = after.items[index];
  const task = {index};
  if (b.done.some((v, i) => v !== a.done[i])) task.done = [...b.done];
  if (b.choice?.some((v, i) => v !== (a.choice || a.done)[i])) task.choice = [...b.choice];
  if (a.mouse !== b.mouse) task.mouse = b.mouse;
  if (a.opt !== b.opt && b.opt != null) task.opt = b.opt;
  if (a.optDone !== b.optDone || ('opt' in task && b.optDone)) task.optDone = !!b.optDone;
  if (Object.keys(task).length > 1) patch.task = task;
  return patch;
}

function combine(remote, prior, local) {
  const delta = patchBetween(prior, local);
  const state = structuredClone(remote);
  if (delta.scene > state.scene) state.scene = delta.scene;
  if (delta.started) state.started = true;
  const task = delta.task;
  if (!task || task.index !== itemIndex(state)) return state;
  const item = state.items[task.index];
  const old = prior.items[task.index];
  if (task.done) item.done = item.done.map((value, j) => value ?? task.done[j]);
  item.choice = (item.choice || [...item.done]).map((value, j) =>
    item.done[j] ?? (task.choice && value === (old.choice || old.done)[j] ? task.choice[j] : value));
  if ('mouse' in task && item.mouse === old.mouse) item.mouse = task.mouse;
  const updatedOption = 'opt' in task && item.opt === old.opt;
  if (updatedOption) {
    item.opt = task.opt;
    item.optDone = false;
  }
  if ('optDone' in task && item.opt === (task.opt ?? old.opt) && (updatedOption || item.optDone === old.optDone)) {
    item.optDone = task.optDone;
  }
  return state;
}

function adopt(remote, prior = baseline, local = s) {
  baseline = remote;
  s = prior ? combine(remote, prior, local) : structuredClone(remote);
  s.traveler = account.code;
  scene = s.scene;
  stored();
}

function save() {
  const persisted = stored();
  clearTimeout(sendTimer);
  if (!finishing) sendTimer = setTimeout(() => syncProgress(), 600);
  return persisted;
}

function syncProgress(refresh = false) {
  if (!account?.code) return Promise.resolve(false);
  if (sending) return sending;
  if (finishing) return Promise.resolve(false);
  sending = settleProgress(refresh).catch(error => {
    if (error.code === 'INVALID_CODE') {
      localStorage.removeItem(authKey);
      account = null;
      baseline = undefined;
      mode = 'resume';
      tab = 'intro';
      s = initialState();
      render();
    }
    showFailure(error);
    if (error.code === 'TEMPORARY') {
      clearTimeout(sendTimer);
      sendTimer = setTimeout(() => syncProgress(), 30000);
    }
    return false;
  }).finally(() => { sending = null; });
  return sending;
}

async function settleProgress(refresh) {
  const code = account.code;
  if (refresh || !baseline) {
    const previous = count();
    const result = await request('sync', {code});
    adopt(result.state);
    if (!s.started) tab = 'intro';
    else if (tab === 'intro') tab = 'map';
    if (count() !== previous && tab === 'diary') go('diary');
    else render();
  }
  for (let i = 0; i < 10; i++) {
    if (finishing) return true;
    const previous = structuredClone(s);
    const patch = patchBetween(baseline, previous);
    if (!Object.keys(patch).length) {
      feedback('');
      return true;
    }
    try {
      const result = await request('save', {code, revision: baseline.revision, patch});
      adopt(result.state, previous);
    } catch (error) {
      if (error.code !== 'CONFLICT') throw error;
      const before = count();
      const result = await request('sync', {code});
      adopt(result.state);
      if (count() !== before && tab === 'diary') go('diary');
      else render();
    }
  }
  throw networkError('TEMPORARY');
}

async function makeTraveler() {
  if (authBusy) return;
  authBusy = true;
  try {
    const pending = readLocal(authKey + '-registration-v2') || secureId();
    writeLocal(authKey + '-registration-v2', pending);
    registrationState = null;
    draft = pending;
    feedback('Сохраняю код путешественника…');
    render();
    const result = await request('register', {registrationId: pending, registrationVersion: 2});
    if (result.code !== pending) throw networkError('TEMPORARY');
    draft = result.code;
    registrationState = result.state;
    feedback('');
    render();
  } catch (error) { showFailure(error); }
  finally { authBusy = false; }
}

let registrationState;
function enroll() {
  if (!draft || !registrationState) return;
  account = {code: draft};
  writeLocal(authKey, account);
  adopt(registrationState, null);
  if (baseline && writeLocal(authKey + '-registration-v2', null)) draft = '';
  tab = 'intro';
  render();
}

async function resume() {
  if (authBusy) return;
  authBusy = true;
  const code = document.getElementById('resumeCode').value.trim().toUpperCase();
  try {
    if (!/^[A-F0-9]{32}$/.test(code)) throw networkError('INVALID_CODE');
    const result = await request('sync', {code});
    account = {code};
    writeLocal(authKey, account);
    adopt(result.state, null);
    tab = s.started ? 'map' : 'intro';
    feedback('');
    render();
  } catch (error) { showFailure(error); }
  finally { authBusy = false; }
}

async function finish(index) {
  if (finishing || index !== count() || !can(index)) return;
  finishing = true;
  finishingLocation = index;
  clearTimeout(sendTimer);
  feedback('');
  go('diary', index);
  try {
    if (sending) await sending;
    if (!account?.code) throw networkError('INVALID_CODE');
    const code = account.code;
    let result;
    for (let attempt = 0; attempt < 2; attempt++) {
      const patch = patchBetween(baseline, s);
      try {
        result = await request('finish', {code, index,
          ...(Object.keys(patch).length ? {revision: baseline.revision, patch} : {})});
        break;
      } catch (error) {
        if (error.code !== 'CONFLICT' || attempt === 1) throw error;
        const fresh = await request('sync', {code});
        adopt(fresh.state);
      }
    }
    adopt(result.state);
    finishingLocation = null;
    feedback('');
    if (tab === 'diary' && page === index && !artifactMode) drawTemplate(false, true);
    else if (tab !== 'diary') render();
  } catch (error) {
    finishingLocation = null;
    if (tab === 'diary' && page === index && !artifactMode) go('tasks');
    showFailure(error);
  } finally {
    finishing = false;
    const button = document.getElementById('finish');
    if (button) button.disabled = !can(count());
  }
}

function startSync() {
  if (account?.code) syncProgress(true);
  window.addEventListener('online', () => syncProgress(true));
  window.addEventListener('focus', () => {
    if (Date.now() - lastSync > 60000) syncProgress(true);
  });
  // The server alone decides whether completion crosses midnight in Moscow.
  setInterval(() => {
    if (tab === 'tasks' && count() < 24 && document.visibilityState === 'visible' &&
        document.querySelector('#finish')?.disabled && can(count())) render();
  }, 30000);
}
