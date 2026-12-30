/* Forgia keeps a local copy and syncs it to the private Vercel API when configured. */
const DB_NAME = 'forgia-diario-v1';
const DB_STORE = 'workspace';
const EMPTY = { plans: [], exercises: [], workouts: [], measurements: [], events: [], settings: { unit: 'kg' } };
let db;
let data = structuredClone(EMPTY);
let page = 'dashboard';
let toastTimer;
const SYNC_PASSWORD_KEY = 'forgia-sync-password';
const PENDING_SYNC_KEY = 'forgia-cloud-pending';
let cloudReady = false;
let syncing = Promise.resolve();

const navItems = [
  ['dashboard', '⌂', 'Panoramica'], ['plans', '▤', 'Schede'], ['workouts', '＋', 'Allenamenti'],
  ['exercises', '↗', 'Esercizi'], ['measurements', '◉', 'Misurazioni'], ['calendar', '▦', 'Calendario']
];
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const uid = () => globalThis.crypto?.randomUUID?.() || `id-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const itDate = value => value ? new Date(`${value}T12:00:00`).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const shortDate = value => value ? new Date(`${value}T12:00:00`).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }) : '—';
const num = value => Number(String(value ?? '').replace(',', '.'));
const formatNumber = value => Number.isFinite(Number(value)) ? Number(value).toLocaleString('it-IT', { maximumFractionDigits: 1 }) : '—';
const getPlan = id => data.plans.find(item => item.id === id);
const getExercise = id => data.exercises.find(item => item.id === id);
const numericLoads = sets => (sets || []).filter(set => set.load !== null && set.load !== undefined && set.load !== '' && Number.isFinite(Number(set.load))).map(set => Number(set.load));
const monthNames = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function readData() {
  if (!db) { try { return Promise.resolve(JSON.parse(localStorage.getItem('forgia-data') || 'null') || structuredClone(EMPTY)); } catch { return Promise.resolve(structuredClone(EMPTY)); } }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readonly');
    const request = tx.objectStore(DB_STORE).get('data');
    request.onsuccess = () => resolve(request.result || structuredClone(EMPTY));
    request.onerror = () => reject(request.error);
  });
}
function persist() {
  const localSave = !db ? (localStorage.setItem('forgia-data', JSON.stringify(data)), Promise.resolve()) : new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(data, 'data');
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  return localSave.then(async () => {
    if (!cloudReady) return;
    const snapshot = structuredClone(data);
    syncing = syncing.then(() => cloudRequest('PUT', snapshot)).then(() => localStorage.removeItem(PENDING_SYNC_KEY)).catch(error => {
      localStorage.setItem(PENDING_SYNC_KEY, '1');
      console.error('Cloud sync failed', error);
      notify('Salvato su questo dispositivo; sincronizzazione cloud non riuscita.', 'error');
    });
    await syncing;
  });
}
async function cloudRequest(method, payload) {
  const password = sessionStorage.getItem(SYNC_PASSWORD_KEY);
  const response = await fetch('/api/data', {
    method,
    headers: { 'Content-Type': 'application/json', 'x-sync-password': password || '' },
    ...(payload ? { body: JSON.stringify(payload) } : {})
  });
  if (response.status === 401) throw new Error('Password di sincronizzazione errata o mancante.');
  if (!response.ok) throw new Error(`Cloud API: ${response.status}`);
  return response.json();
}
async function cloudBoot() {
  if (location.protocol === 'file:' || !location.pathname.startsWith('/')) return;
  try {
    let response;
    try { response = await cloudRequest('GET'); }
    catch (error) {
      if (!/Password di sincronizzazione/.test(error.message)) throw error;
      sessionStorage.removeItem(SYNC_PASSWORD_KEY);
      const password = prompt('Inserisci la password di sincronizzazione impostata su Vercel:');
      if (!password) return;
      sessionStorage.setItem(SYNC_PASSWORD_KEY, password);
      response = await cloudRequest('GET');
    }
    if (response.data) {
      if (localStorage.getItem(PENDING_SYNC_KEY) === '1') {
        if (confirm('Ci sono modifiche locali non sincronizzate. Vuoi inviarle al cloud? Scegli Annulla per usare i dati già presenti nel cloud.')) {
          await cloudRequest('PUT', data);
          localStorage.removeItem(PENDING_SYNC_KEY);
          cloudReady = true;
          return;
        }
        localStorage.removeItem(PENDING_SYNC_KEY);
      }
      data = { ...structuredClone(EMPTY), ...response.data };
      await new Promise((resolve, reject) => {
        if (!db) { localStorage.setItem('forgia-data', JSON.stringify(data)); resolve(); return; }
        const tx = db.transaction(DB_STORE, 'readwrite'); tx.objectStore(DB_STORE).put(data, 'data'); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
      });
      cloudReady = true;
      return;
    }
    cloudReady = true;
    const hasLocal = data.plans.length || data.workouts.length || data.measurements.length || data.events.length;
    if (hasLocal && confirm('Il cloud è vuoto. Vuoi caricare lì i dati già presenti su questo dispositivo?')) await cloudRequest('PUT', data);
  } catch (error) {
    console.error('Cloud connection unavailable', error);
    notify(`Cloud: ${error.message} Continuo con i dati locali.`, 'error');
  }
}
function notify(message, type = 'success') {
  const toast = $('#toast'); toast.textContent = message; toast.className = `toast show ${type}`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.className = 'toast', 2800);
}
function go(target) {
  const [next, id] = target.split(':'); page = id ? `${next}:${id}` : next;
  if (id) history.replaceState(null, '', `#${next}/${id}`); else history.replaceState(null, '', `#${next}`);
  render(); window.scrollTo({ top: 0, behavior: 'smooth' });
}

function navMarkup(mobile = false) {
  return navItems.map(([id, icon, label]) => `<button class="nav-item ${page === id ? 'active' : ''}" data-go="${id}" ${page === id ? 'aria-current="page"' : ''}><span class="nav-icon">${icon}</span><span>${label}</span></button>`).join('');
}
function render() {
  $('#side-nav').innerHTML = navMarkup();
  $('#mobile-nav').innerHTML = navMarkup(true);
  $('#top-date').textContent = new Date().toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
  const content = $('#content');
  if (page.startsWith('exercise:')) content.innerHTML = exerciseDetail(page.split(':')[1]);
  else if (page.startsWith('plan:')) content.innerHTML = planDetail(page.split(':')[1]);
  else if (page.startsWith('workout:')) content.innerHTML = workoutDetail(page.split(':')[1]);
  else if (page.startsWith('measurement:')) content.innerHTML = measurementDetail(decodeURIComponent(page.split(':')[1]));
  else if (page === 'plans') content.innerHTML = plansPage();
  else if (page === 'workouts') content.innerHTML = workoutsPage();
  else if (page === 'exercises') content.innerHTML = exercisesPage();
  else if (page === 'measurements') content.innerHTML = measurementsPage();
  else if (page === 'calendar') content.innerHTML = calendarPage();
  else content.innerHTML = dashboardPage();
}
function heading(kicker, title, action = '') {
  return `<div class="page-heading"><div><div class="eyebrow">${kicker}</div><h1>${title}</h1></div>${action}</div>`;
}
function actionButton(label, action, primary = true, icon = '+') {
  return `<button class="button ${primary ? 'primary' : 'subtle'}" data-action="${action}"><span>${icon}</span>${label}</button>`;
}
function emptyState(icon, title, copy, action, label) {
  return `<div class="empty-state"><div class="empty-icon">${icon}</div><h3>${title}</h3><p>${copy}</p>${action ? actionButton(label, action) : ''}</div>`;
}
function panelHeader(title, link, label) { return `<div class="panel-head"><h2>${title}</h2>${link ? `<button class="text-button" data-go="${link}">${label} <span>↗</span></button>` : ''}</div>`; }
function workoutCountThisMonth() {
  const d = today(); return data.workouts.filter(w => w.date?.slice(0, 7) === d.slice(0, 7)).length;
}
function latestWorkout() { return [...data.workouts].sort((a, b) => b.date.localeCompare(a.date))[0]; }
function bestForWorkoutExercise(workout, exerciseId) {
  const entry = workout.exercises?.find(item => item.exerciseId === exerciseId);
  const loads = numericLoads(entry?.sets);
  return loads.length ? Math.max(...loads) : null;
}
function dashboardPage() {
  const active = data.plans.find(p => p.status === 'attiva');
  const recent = [...data.workouts].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4);
  const last = recent[0];
  const recentRecords = data.exercises.map(exercise => {
    const logs = data.workouts.map(w => ({ workout: w, best: bestForWorkoutExercise(w, exercise.id) })).filter(x => x.best != null).sort((a, b) => b.workout.date.localeCompare(a.workout.date));
    if (!logs.length) return null;
    const max = Math.max(...logs.map(x => x.best));
    return { exercise, latest: logs[0], max, isRecord: logs[0].best === max && logs.length > 1 && logs[0].workout.date !== logs[1]?.workout.date };
  }).filter(Boolean).sort((a, b) => b.latest.workout.date.localeCompare(a.latest.workout.date)).slice(0, 3);
  return `${heading('IL TUO DIARIO', 'Buon allenamento.', actionButton('Registra sessione', 'new-workout', true, '＋'))}
    <section class="hero-grid">
      <article class="hero-card"><div class="hero-orbit"></div><div class="hero-kicker"><span class="live-dot"></span> SESSIONE PIÙ RECENTE</div>
        ${last ? `<h2>${esc(last.module ? `Modulo ${last.module}` : 'Allenamento libero')}</h2><p>${esc(getPlan(last.planId)?.name || 'Sessione registrata')} · ${itDate(last.date)}${last.gym ? ` · ${esc(last.gym)}` : ''}</p><button class="hero-link" data-go="workouts">Apri lo storico <span>↗</span></button>` : `<h2>Ogni progresso<br>inizia qui.</h2><p>Registra la tua prima sessione e costruisci il tuo storico, un allenamento alla volta.</p><button class="hero-link" data-action="new-workout">Registra il primo allenamento <span>↗</span></button>`}
        <div class="hero-number">${String(workoutCountThisMonth()).padStart(2, '0')}<small>SESSIONI QUESTO MESE</small></div>
      </article>
      <article class="plan-highlight"><div class="panel-head"><h2>Scheda attiva</h2><button class="text-button" data-go="plans">Tutte <span>↗</span></button></div>
        ${active ? `<div class="plan-name"><span class="plan-glyph">▤</span><div><h3>${esc(active.name)}</h3><p>${esc([active.gym, active.trainer].filter(Boolean).join(' · ') || 'Nessun luogo o trainer indicato')}</p></div></div><div class="module-chips">${(active.modules || []).map(m => `<span>${esc(m.name)} <b>${m.exercises.length}</b></span>`).join('') || '<span>Nessun modulo</span>'}</div><div class="plan-foot"><span>Dal ${itDate(active.startDate)}</span><button class="text-button" data-action="view-plan" data-id="${active.id}">Apri scheda ↗</button></div>` : `<div class="plan-empty"><div class="empty-icon small">▤</div><h3>Nessuna scheda attiva</h3><p>Aggiungi la scheda del tuo trainer per ritrovarla qui.</p>${actionButton('Crea scheda', 'new-plan', false, '+')}</div>`}
      </article>
    </section>
    <section class="stat-grid"><article class="stat-card"><span class="stat-label">ALLENAMENTI · QUESTO MESE</span><strong>${workoutCountThisMonth()}</strong><span class="stat-note">${new Date().toLocaleDateString('it-IT', { month: 'long', year: 'numeric' })}</span><div class="stat-mark lime">↗</div></article><article class="stat-card"><span class="stat-label">ESERCIZI NELLO STORICO</span><strong>${data.exercises.length}</strong><span class="stat-note">archivio personale</span><div class="stat-mark">◎</div></article><article class="stat-card"><span class="stat-label">ULTIMA SESSIONE</span><strong class="stat-date">${last ? shortDate(last.date) : '—'}</strong><span class="stat-note">${last ? esc(last.module || 'Allenamento libero') : 'pronto quando vuoi'}</span><div class="stat-mark">◷</div></article></section>
    <section class="dashboard-lower"><article class="surface recent-panel">${panelHeader('Sessioni recenti', 'workouts', 'Tutto lo storico')}${recent.length ? `<div class="recent-list">${recent.map(w => `<div class="recent-row"><span class="recent-date"><b>${new Date(`${w.date}T12:00:00`).getDate()}</b><small>${new Date(`${w.date}T12:00:00`).toLocaleDateString('it-IT', { month: 'short' })}</small></span><div class="recent-info"><b>${esc(w.module ? `Modulo ${w.module}` : 'Sessione libera')}</b><span>${esc(getPlan(w.planId)?.name || 'Allenamento')}${w.gym ? ` · ${esc(w.gym)}` : ''}</span></div><span class="recent-count">${w.exercises?.length || 0} esercizi</span><span class="row-arrow">↗</span></div>`).join('')}</div>` : emptyState('◷', 'Il tuo storico comincia qui', 'Le sessioni che registri compariranno in questa lista.', 'new-workout', 'Registra sessione')}</article>
      <article class="surface progress-panel">${panelHeader('Progressi recenti', 'exercises', 'Archivio esercizi')}${recentRecords.length ? recentRecords.map(row => `<button class="progress-row" data-go="exercise:${row.exercise.id}"><span class="progress-icon">↗</span><span class="progress-info"><b>${esc(row.exercise.name)}</b><small>${shortDate(row.latest.workout.date)} · serie più pesante</small></span><strong>${formatNumber(row.latest.best)} kg</strong>${row.isRecord ? '<span class="pr-tag">RECORD</span>' : '<span class="row-arrow">↗</span>'}</button>`).join('') : emptyState('↗', 'Ancora nessun dato', 'Registra i carichi per vedere i progressi degli esercizi.', 'new-workout', 'Inizia a registrare')}</article>
    </section>
    <section class="quick-actions"><span>AGGIUNGI AL DIARIO</span><button data-action="new-workout"><b>＋</b> Allenamento</button><button data-action="new-measurement"><b>◉</b> Misurazione</button><button data-action="new-event"><b>▦</b> Giorno in palestra</button><button data-action="import"><b>⇩</b> Importa scheda o backup</button></section><div class="local-data-note"><span class="sync-dot"></span><div><b>Privato e disponibile offline</b><small>Allenamenti, schede e misurazioni restano nel database locale di questo browser. Nessun dato viene sincronizzato o inviato a servizi esterni.</small></div><button data-action="export">Esporta backup JSON ↗</button></div>`;
}

function plansPage() {
  const active = data.plans.filter(p => p.status === 'attiva');
  const scheduled = data.plans.filter(p => p.status === 'programmata');
  const archived = data.plans.filter(p => p.status === 'archiviata');
  const section = (title, items, cls = '') => items.length ? `<section class="plan-section"><div class="section-title"><h2>${title}</h2><span>${String(items.length).padStart(2, '0')}</span></div><div class="plan-grid">${items.map(planCard).join('')}</div></section>` : '';
  return `${heading('PROGRAMMAZIONE', 'Le tue schede', actionButton('Nuova scheda', 'new-plan'))}
    <p class="page-intro">Ogni scheda conserva esercizi e indicazioni nel tempo. I tuoi allenamenti restano nell’archivio anche quando cambi programma.</p>
    ${section('Attiva', active, 'active')}${section('Programmate', scheduled)}${section('Archivio', archived)}
    ${data.plans.length ? '' : emptyState('▤', 'Nessuna scheda salvata', 'Crea la prima scheda per raccogliere moduli, esercizi e note del trainer.', 'new-plan', 'Crea la prima scheda')}`;
}
function planCard(plan) {
  return `<article class="plan-card ${plan.status === 'attiva' ? 'is-active' : ''}"><div class="plan-card-top"><span class="status-pill ${plan.status}">${esc(plan.status)}</span><button class="more-btn" aria-label="Azioni scheda" data-action="plan-menu" data-id="${plan.id}">···</button></div><button class="plan-card-title" data-action="view-plan" data-id="${plan.id}"><h3>${esc(plan.name)}</h3><span>↗</span></button><div class="plan-meta">${esc([plan.gym, plan.trainer].filter(Boolean).join(' · ') || 'Nessun luogo o trainer')}</div><div class="plan-module-list">${(plan.modules || []).map(module => `<span><b>${esc(module.name)}</b> ${module.exercises.length} esercizi</span>`).join('') || '<span>Nessun modulo aggiunto</span>'}</div><div class="plan-card-foot"><span>${itDate(plan.startDate)}${plan.endDate ? ` — ${itDate(plan.endDate)}` : ''}</span><button class="text-button" data-action="view-plan" data-id="${plan.id}">Apri scheda ↗</button></div></article>`;
}
function planDetail(id) {
  const plan = getPlan(id); if (!plan) return plansPage();
  return `<div class="back-row"><button class="back-button" data-go="plans">← Schede</button><div class="detail-actions"><button class="button subtle small-button" data-action="edit-plan" data-id="${plan.id}">Modifica</button><button class="button primary small-button" data-action="new-workout" data-plan="${plan.id}">＋ Registra sessione</button></div></div>
    ${heading('SCHEDA', esc(plan.name), `<span class="status-pill ${plan.status}">${esc(plan.status)}</span>`)}<div class="detail-subtitle">${esc([plan.gym, plan.trainer].filter(Boolean).join(' · ') || 'Luogo e trainer non specificati')} · Dal ${itDate(plan.startDate)}${plan.endDate ? ` al ${itDate(plan.endDate)}` : ''}</div>
    ${plan.notes ? `<div class="notice-card">${esc(plan.notes)}</div>` : ''}
    <div class="module-stack">${(plan.modules || []).map(module => `<details class="module-card"><summary class="module-heading"><div><span class="module-label">SEDUTA</span><h2>${esc(module.name)}</h2></div><span class="exercise-total">${module.exercises.length} esercizi <i class="module-chevron">⌄</i></span></summary><div class="module-exercises">${module.exercises.map((item, index) => `<button class="module-exercise" data-go="exercise:${item.exerciseId}"><span class="exercise-order">${String(index + 1).padStart(2, '0')}</span><span class="module-ex-info"><b>${esc(item.name)}</b>${item.variant ? `<small>${esc(item.variant)}</small>` : ''}</span><span class="prescription">${esc(item.sets || '—')} × ${esc(item.reps || '—')}<small>${item.rest ? `rec. ${esc(item.rest)}` : ''}</small></span><span class="row-arrow">↗</span>${item.notes ? `<span class="trainer-note">${esc(item.notes)}</span>` : ''}</button>`).join('') || '<div class="empty-inline">Aggiungi esercizi a questo modulo modificando la scheda.</div>'}</div></details>`).join('') || emptyState('▤', 'Nessun modulo', 'Modifica la scheda e aggiungi moduli e prescrizioni.')}</div>`;
}

function workoutsPage() {
  const workouts = [...data.workouts].sort((a, b) => b.date.localeCompare(a.date));
  return `${heading('IL TUO STORICO', 'Allenamenti', actionButton('Registra sessione', 'new-workout', true, '＋'))}<p class="page-intro">Ogni sessione mantiene data, palestra, scheda usata e dati di tutte le serie.</p>
    ${workouts.length ? `<div class="surface workout-table"><div class="table-heading"><span>DATA</span><span>SESSIONE</span><span>DETTAGLI</span><span></span></div>${workouts.map(w => `<div class="workout-entry"><span class="workout-date">${itDate(w.date)}</span><div class="workout-title"><b>${esc(w.module ? `Modulo ${w.module}` : 'Allenamento libero')}</b><small>${esc(getPlan(w.planId)?.name || 'Sessione senza scheda')}</small></div><span class="workout-detail">${esc(w.gym || 'Palestra non indicata')} · ${w.exercises?.length || 0} esercizi</span><div class="inline-actions"><button class="mini-action" data-action="view-workout" data-id="${w.id}" aria-label="Apri sessione">↗</button><button class="mini-action danger" data-action="delete-workout" data-id="${w.id}" aria-label="Elimina sessione">×</button></div></div>`).join('')}</div>` : emptyState('◷', 'Nessun allenamento registrato', 'Registra la tua prima sessione. Puoi usare una scheda o allenarti liberamente.', 'new-workout', 'Registra sessione')}`;
}
function workoutDetail(id) {
  const workout = data.workouts.find(w => w.id === id); if (!workout) return workoutsPage();
  return `<div class="back-row"><button class="back-button" data-go="workouts">← Allenamenti</button><div class="detail-actions"><button class="button subtle small-button" data-action="edit-workout" data-id="${id}">Modifica sessione</button><button class="button subtle small-button danger-text" data-action="delete-workout" data-id="${id}">Elimina sessione</button></div></div>${heading('SESSIONE · '+itDate(workout.date), esc(workout.module ? `Modulo ${workout.module}` : 'Allenamento libero'))}<div class="detail-subtitle">${esc(getPlan(workout.planId)?.name || 'Senza scheda')} · ${esc(workout.gym || 'Palestra non indicata')}</div>${workout.notes ? `<div class="notice-card">${esc(workout.notes)}</div>` : ''}<div class="workout-detail-list">${(workout.exercises || []).map((entry, i) => {const ex = getExercise(entry.exerciseId);return `<article class="session-exercise"><button class="session-ex-head" data-go="exercise:${entry.exerciseId}"><span class="exercise-order">${String(i+1).padStart(2,'0')}</span><b>${esc(ex?.name || 'Esercizio')}</b>${ex?.variant ? `<small>${esc(ex.variant)}</small>` : ''}<span class="row-arrow">↗</span></button><div class="set-chips">${(entry.sets || []).map((set, j) => `<span><small>${j+1}</small>${setLabel(set)}</span>`).join('') || '<span>Nessuna serie dettagliata</span>'}</div></article>`}).join('')}</div>`;
}

function modalShell(title, subtitle, body, submitLabel = 'Salva') {
  $('#modal-root').innerHTML = `<div class="modal-backdrop" data-dismiss="modal"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><button class="modal-close" data-action="close-modal" aria-label="Chiudi">×</button><div class="eyebrow">DIARIO FORGIA</div><h2 id="modal-title">${title}</h2><p class="modal-subtitle">${subtitle}</p><form id="active-form">${body}<div class="modal-actions"><button type="button" class="button subtle" data-action="close-modal">Annulla</button><button type="submit" class="button primary">${submitLabel} <span>↗</span></button></div></form></section></div>`;
  const form=$('#active-form');
  form.addEventListener('submit', event=>{event.preventDefault();submitForm(form).catch(error=>notify(`Salvataggio non riuscito: ${error.message}`,'error'));});
  const first = $('input,select,textarea', $('#modal-root')); first?.focus();
}
function formField(label, name, value = '', options = {}) {
  const type = options.type || 'text'; const required = options.required ? 'required' : ''; const placeholder = options.placeholder ? `placeholder="${esc(options.placeholder)}"` : '';
  if (options.select) return `<label class="field">${label}<select name="${name}" ${required}>${options.select.map(([v,t])=>`<option value="${esc(v)}" ${String(v)===String(value)?'selected':''}>${esc(t)}</option>`).join('')}</select></label>`;
  if (type === 'textarea') return `<label class="field">${label}<textarea name="${name}" rows="${options.rows || 3}" ${required} ${placeholder}>${esc(value)}</textarea></label>`;
  return `<label class="field">${label}<input type="${type}" name="${name}" value="${esc(value)}" ${required} ${placeholder} ${options.step ? `step="${options.step}"` : ''}></label>`;
}
function planForm(plan = null) {
  const lines = (plan?.modules || []).flatMap(m => m.exercises.map(ex => [m.name,ex.name,ex.sets,ex.reps,ex.rest,ex.notes,ex.variant].join(' | '))).join('\n');
  modalShell(plan ? 'Modifica scheda' : 'Crea una scheda', 'Raccogli in un solo posto i moduli e le indicazioni del trainer.', `<input type="hidden" name="id" value="${plan?.id || ''}"><div class="form-grid">${formField('Nome scheda *','name',plan?.name || '',{required:true,placeholder:'Es. Forza · fase 2'})}${formField('Stato','status',plan?.status || 'attiva',{select:[['attiva','Attiva'],['programmata','Programmata'],['archiviata','Archiviata']]})}${formField('Palestra','gym',plan?.gym || '',{placeholder:'Facoltativo'})}${formField('Personal trainer','trainer',plan?.trainer || '',{placeholder:'Facoltativo'})}${formField('Data inizio','startDate',plan?.startDate || today(),{type:'date'})}${formField('Data fine','endDate',plan?.endDate || '',{type:'date'})}</div>${formField('Note della scheda','notes',plan?.notes || '',{type:'textarea',rows:2,placeholder:'Indicazioni generali del trainer'})}${formField('Moduli ed esercizi','lines',lines,{type:'textarea',rows:8,placeholder:'A | Panca manubri | 3 | 8–10 | 90 s | Controllo in discesa | panca inclinata\nA | Chest press | 4 | 10 | 60 s'})}<div class="field-hint">Una riga per esercizio: <b>modulo | nome | serie | ripetizioni | recupero | note | variante</b>. I campi dopo il nome sono facoltativi.</div>`,plan ? 'Salva modifiche' : 'Crea scheda');
  $('#active-form').dataset.form='plan';
}
function exerciseRowMarkup(defaults = {}, prescription = '', last = '') {
  const options = data.exercises.map(ex=>`<option value="${esc(ex.name)}"></option>`).join('');
  return `<div class="exercise-form-row"><div class="row-field name-field"><label>Esercizio *</label><input name="exerciseName" list="exercise-options" required value="${esc(defaults.name || '')}" placeholder="Nome esercizio"></div><div class="row-field variant-field"><label>Variante / attrezzo</label><input name="variant" value="${esc(defaults.variant || '')}" placeholder="es. manubri"></div><div class="row-field reps-field"><label>Ripetizioni · per serie</label><input name="reps" value="${esc(defaults.reps || '')}" placeholder="10; 10; 8"></div><div class="row-field load-field"><label>Carico</label><div class="load-controls"><input name="loads" value="${esc(defaults.loads || '')}" placeholder="49; 49; 50,5"><select name="unit" aria-label="Unità di carico"><option value="kg" ${defaults.unit!=='lb'?'selected':''}>kg</option><option value="lb" ${defaults.unit==='lb'?'selected':''}>lb</option></select></div></div><button type="button" class="remove-ex-row" data-action="remove-ex-row" aria-label="Rimuovi esercizio">×</button><div class="row-field special-field"><label>Corpo libero, assistenza, durata o distanza</label><input name="special" value="${esc(defaults.special || '')}" placeholder="12xBW, 45s, 1km"></div>${last?`<small class="last-record-hint">Ultima registrazione: ${esc(last)}</small>`:''}${prescription ? `<small class="prescription-hint">Prescritto: ${esc(prescription)}</small>` : ''}<datalist id="exercise-options">${options}</datalist></div>`;
}
function latestExerciseEntry(exerciseId) {
  return data.workouts.map(workout=>({workout,entry:workout.exercises?.find(item=>item.exerciseId===exerciseId)})).filter(item=>item.entry).sort((a,b)=>b.workout.date.localeCompare(a.workout.date))[0]||null;
}
function setFields(sets=[]) {
  if(sets.length&&sets.every(set=>set.type==='carico'||(set.type==null&&set.load!=null)))return {reps:sets.map(set=>set.reps??'').join('; '),loads:sets.map(set=>set.load??'').join('; '),unit:sets.find(set=>set.load!=null)?.unit||'kg',special:''};
  return {reps:'',loads:'',unit:'kg',special:sets.map(setInputValue).join(', ')};
}
function latestRecordSummary(entry) {
  if(!entry) return '';
  const sets=entry.entry.sets||[];return `${itDate(entry.workout.date)} · ${sets.map(setInputValue).join(' · ')||'serie non specificate'}`;
}
function workoutForm(options = {}) {
  const workout=options.workout||null;
  const planId = workout?.planId || options.planId || '';
  const plan = getPlan(planId);
  const modules = plan?.modules || [];
  const selectedModule=workout?.module||options.moduleName||'';
  const moduleSelect = `<label class="field">Seduta<select name="module"><option value="">Seleziona seduta</option>${modules.map(m=>`<option value="${esc(m.name)}" ${m.name===selectedModule?'selected':''}>${esc(m.name)}</option>`).join('')}</select></label>`;
  const initialRows=workout?(workout.exercises||[]).map(entry=>{const ex=getExercise(entry.exerciseId);return exerciseRowMarkup({name:ex?.name||'',variant:ex?.variant||'',...setFields(entry.sets)});}).join(''):options.exerciseId?(()=>{const ex=getExercise(options.exerciseId),recent=latestExerciseEntry(options.exerciseId);return exerciseRowMarkup({name:ex?.name,variant:ex?.variant,...setFields(recent?.entry.sets)},'',latestRecordSummary(recent));})():'<div class="empty-inline draft-empty">Scegli una scheda e una seduta per caricare gli esercizi, oppure aggiungili manualmente.</div>';
  modalShell(workout?'Modifica allenamento':'Registra allenamento', 'Seleziona scheda e seduta per caricare gli esercizi previsti; poi inserisci le serie realmente svolte.', `${workout?`<input type="hidden" name="id" value="${workout.id}">`:''}<div class="form-grid">${formField('Data *','date',workout?.date||today(),{type:'date',required:true})}${formField('Scheda','planId',planId,{select:[['','Nessuna scheda'],...data.plans.filter(p=>p.status!=='archiviata').map(p=>[p.id,p.name])]})}${moduleSelect}${formField('Palestra','gym',workout?.gym||plan?.gym||'',{placeholder:'Luogo facoltativo'})}</div>${formField('Note','notes',workout?.notes||'',{type:'textarea',rows:2,placeholder:'Come è andata la sessione?'})}<div class="form-section-head"><div><b>Esercizi e serie</b><small>Formato serie: ripetizioni × carico (10x35kg), BW, assistita, 45s o 1km. La prescrizione della scheda non viene salvata come serie.</small></div><div class="exercise-form-actions"><button type="button" class="text-button" data-action="clear-ex-rows">Svuota esercizi</button><button type="button" class="text-button" data-action="add-ex-row">＋ Aggiungi</button></div></div><div id="exercise-form-list">${initialRows}</div>`, workout?'Salva modifiche':'Salva sessione');
  $('#active-form').dataset.form='workout';
  const list=$('#exercise-form-list');
  const planSelect = $('select[name="planId"]'); if (planSelect) planSelect.addEventListener('change', () => {
    const selected = getPlan(planSelect.value); const field = $('select[name="module"]');
    field.innerHTML = `<option value="">Sessione libera</option>${(selected?.modules || []).map(m=>`<option value="${esc(m.name)}">Modulo ${esc(m.name)}</option>`).join('')}`;
    const gym = $('input[name="gym"]'); if (selected?.gym) gym.value = selected.gym;
    list.innerHTML='<div class="empty-inline draft-empty">Scegli una seduta per caricare gli esercizi previsti.</div>';
  });
  const moduleField=$('select[name="module"]');moduleField?.addEventListener('change',()=>{
    const selected=getPlan(planSelect?.value)?.modules?.find(module=>module.name===moduleField.value);
    if(!selected){list.innerHTML='<div class="empty-inline draft-empty">Scegli una seduta per caricare gli esercizi previsti.</div>';return;}
    list.innerHTML=selected.exercises.map(item=>{const desc=[item.sets?`${item.sets} serie`: '',item.reps?`${item.reps} ripetizioni`:'',item.rest?`recupero ${item.rest}`:'',item.notes||''].filter(Boolean).join(' · ');const recent=latestExerciseEntry(item.exerciseId);return exerciseRowMarkup({name:item.name,variant:item.variant,...setFields(recent?.entry.sets)},desc,latestRecordSummary(recent));}).join('');
  });
}
function setInputValue(set){if(set.type==='carico')return `${set.reps}x${set.load}${set.unit||'kg'}`;if(set.type==='corpo libero')return `${set.reps}xBW`;if(set.type==='assistita')return `${set.reps}xassistita`;if(set.type==='durata')return `${set.duration}${set.durationUnit}${set.speedKmh!=null?`@${set.speedKmh}km/h`:''}${set.inclinationPercent!=null?`incl${set.inclinationPercent}%`:''}`;if(set.type==='distanza')return `${set.distance}${set.distanceUnit}`;return set.note||'';}
function buildWorkoutSets(row){
  if(row.special.trim())return parseSetList(row.special);
  const reps=row.reps.split(';').map(value=>value.trim()),loads=row.loads.split(';').map(value=>value.trim());
  const count=Math.max(reps.reduce((last,value,index)=>value?index+1:last,0),loads.reduce((last,value,index)=>value?index+1:last,0));
  return Array.from({length:count},(_,index)=>{const rep=reps[index]||'',load=loads[index]||'';return {reps:rep?num(rep):null,load:load?num(load):null,unit:load?row.unit:'',type:load?'carico':'corpo libero'};});
}
function parseSetList(raw) {
  return raw.split(',').map(part=>part.trim()).filter(Boolean).map(part=>{
    const value=part.toLowerCase().replace(/\s+/g,'');
    let m=value.match(/^([\d.,]+)[x×]([\d.,]+)(kg|lb)?$/);
    if(m) return {reps:num(m[1]),load:num(m[2]),unit:m[3]||'kg',type:'carico'};
    m=value.match(/^([\d.,]+)[x×](bw|corpolibero)$/); if(m) return {reps:num(m[1]),load:null,unit:'',type:'corpo libero'};
    m=value.match(/^([\d.,]+)[x×](assistita|assisted)$/); if(m) return {reps:num(m[1]),load:null,unit:'',type:'assistita'};
    m=value.match(/^([\d.,]+)(s|sec|min)(?:@([\d.,]+)km\/h)?(?:incl([\d.,]+)%?)?$/); if(m) return {reps:null,load:null,unit:'',type:'durata',duration:num(m[1]),durationUnit:m[2],speedKmh:m[3]!=null?num(m[3]):null,inclinationPercent:m[4]!=null?num(m[4]):null};
    m=value.match(/^([\d.,]+)(km|m)$/); if(m) return {reps:null,load:null,unit:'',type:'distanza',distance:num(m[1]),distanceUnit:m[2]};
    return {reps:null,load:null,unit:'',type:'nota',note:part};
  });
}
function setLabel(set) {
  if(set.type==='durata') return `${formatNumber(set.duration)} ${set.durationUnit}${set.speedKmh!=null?` · ${formatNumber(set.speedKmh)} km/h`:''}${set.inclinationPercent!=null?` · inclinazione ${formatNumber(set.inclinationPercent)}%`:''}`;
  if(set.type==='distanza') return `${formatNumber(set.distance)} ${set.distanceUnit}`;
  if(set.type==='corpo libero') return `${formatNumber(set.reps)} rep · corpo libero`;
  if(set.type==='assistita') return `${formatNumber(set.reps)} rep · assistita`;
  if(set.type==='nota') return set.note;
  return `${formatNumber(set.reps)} × ${formatNumber(set.load)} ${set.unit}${set.sourceRange?` (range file ${formatNumber(set.sourceRange.min)}–${formatNumber(set.sourceRange.max)} ${set.unit})`:''}`;
}
function measurementForm(row = null) {
  const values=row?.values || {};
  const common=[['peso','Peso (kg)','0.1'],['massaGrassa','Massa grassa (kg)','0.1'],['massaMagra','Massa magra (kg)','0.1'],['grasso','Grasso corporeo (%)','0.1'],['vita','Circonferenza vita (cm)','0.1'],['fianchi','Circonferenza fianchi (cm)','0.1'],['petto','Circonferenza petto (cm)','0.1'],['braccio','Circonferenza braccio (cm)','0.1'],['coscia','Circonferenza coscia (cm)','0.1']];
  const fields=common.map(([key,label,step])=>formField(label,key,values[key]??'',{type:'number',step,placeholder:'Facoltativo'})).join('');
  const custom=Object.entries(values).filter(([key])=>!metricMeta[key]).map(([key,value])=>`${key} | ${value} | ${row?.units?.[key] || ''}`).join('\n');
  modalShell(row?'Modifica misurazione':'Nuova misurazione','I valori sono manuali; lascia vuoti i campi che non hai rilevato.',`<input type="hidden" name="id" value="${row?.id || ''}">${formField('Data *','date',row?.date || today(),{type:'date',required:true})}<div class="measurement-form-grid">${fields}</div>${formField('Altre misurazioni','custom',custom,{type:'textarea',rows:2,placeholder:'es. Avambraccio | 28 | cm'})}<div class="field-hint">Formato personalizzato: <b>nome | valore | unità</b>, una voce per riga.</div>`,row?'Salva modifiche':'Salva misurazione');
  $('#active-form').dataset.form='measurement';
}
function eventForm(row = null, date = today()) {
  modalShell(row?'Modifica giornata':'Pianifica una giornata','Segna una presenza in palestra futura o una nota da ricordare.',`<input type="hidden" name="id" value="${row?.id || ''}"><div class="form-grid">${formField('Data *','date',row?.date || date,{type:'date',required:true})}${formField('Titolo','title',row?.title || 'Giornata in palestra',{placeholder:'Facoltativo'})}${formField('Scheda','planId',row?.planId || '',{select:[['','Nessuna scheda'],...data.plans.map(p=>[p.id,p.name])]})}${formField('Modulo','module',row?.module || '',{placeholder:'A, B, C…'})}${formField('Palestra','gym',row?.gym || '',{placeholder:'Facoltativo'})}</div>${formField('Note','notes',row?.notes || '',{type:'textarea',rows:2,placeholder:'Facoltativo'})}`,row?'Salva modifiche':'Pianifica');
}
function exerciseEditForm(ex) {
  modalShell('Dettagli esercizio','Aggiorna gruppo e variante. Gli alias collegano nomi alternativi allo stesso storico.',`<input type="hidden" name="id" value="${ex.id}">${formField('Nome','name',ex.name,{required:true})}<div class="form-grid">${formField('Gruppo muscolare','muscle',ex.muscle || '')}${formField('Categoria','category',ex.category || '')}${formField('Variante / attrezzo','variant',ex.variant || '')}</div>${formField('Alias (uno per riga)','aliases',(ex.aliases || []).join('\n'),{type:'textarea',rows:3,placeholder:'Nome usato in una scheda precedente'})}${formField('Note','notes',ex.notes || '',{type:'textarea',rows:2})}`, 'Salva esercizio');
}
function ensureExercise(name, variant = '', details = {}) {
  let ex = data.exercises.find(item => item.name.trim().toLocaleLowerCase('it') === name.trim().toLocaleLowerCase('it') && (item.variant || '').trim().toLocaleLowerCase('it') === variant.trim().toLocaleLowerCase('it'));
  if (!ex) ex = data.exercises.find(item => (item.aliases || []).some(alias => alias.trim().toLocaleLowerCase('it') === name.trim().toLocaleLowerCase('it')) && (item.variant || '').trim().toLocaleLowerCase('it') === variant.trim().toLocaleLowerCase('it'));
  if (!ex) { ex={id:uid(),name:name.trim(),variant:variant.trim(),muscle:details.muscle || '',category:details.category || '',aliases:[],notes:'',gymHistory:[]}; data.exercises.push(ex); }
  ex.gymHistory ||= [];
  return ex;
}

function exportJson() {
  const blob=new Blob([JSON.stringify({format:'forgia-diary',version:1,exportedAt:new Date().toISOString(),data},null,2)],{type:'application/json'});
  const link=document.createElement('a'); link.href=URL.createObjectURL(blob); link.download=`forgia-backup-${today()}.json`; link.click(); setTimeout(()=>URL.revokeObjectURL(link.href),1000); notify('Backup JSON esportato.');
}
function importJson(file) {
  const reader=new FileReader(); reader.onload=async()=>{try{const parsed=JSON.parse(reader.result);if(Array.isArray(parsed?.sedute)){await importTrainingSheet(parsed,file.name);return;}const incoming=parsed.data||parsed;if(!incoming||!Array.isArray(incoming.workouts)||!Array.isArray(incoming.plans))throw new Error('Formato non riconosciuto. Seleziona un backup Forgia o un JSON con programma e sedute.');if(!confirm('Importare questo archivio sostituendo i dati presenti sul dispositivo? Prima crea un backup se vuoi conservarli.'))return;data={...structuredClone(EMPTY),...incoming};await persist();render();notify('Archivio importato.');}catch(error){notify(`Importazione non riuscita: ${error.message}`,'error');}};reader.readAsText(file);
}
async function importTrainingSheet(source, filename='scheda.json') {
  if(!source.sedute.length)throw new Error('Il JSON non contiene sedute.');
  const count=source.sedute.reduce((total,session)=>total+(session.esercizi?.length||0),0), title=String(source.programma||filename.replace(/\.json$/i,'')||'Scheda importata');
  const sessionDates=title.trim().toLocaleLowerCase('it')==='scheda palestra'&&source.sedute.length===4?{'1':'2026-12-27','2':'2026-12-29','3':'2026-12-18','4':'2026-12-23'}:{};
  const dateSummary=source.sedute.map((session,index)=>`${session.nome||`Seduta ${session.numero||index+1}`} · ${itDate(sessionDates[String(session.numero||index+1)]||today())}`).join(', ');
  if(!confirm(`Importare “${title}” con ${source.sedute.length} sedute e ${count} esercizi? Verranno aggiunte allo storico con queste date: ${dateSummary}. Il range 16–18 kg verrà registrato come 16 kg.`))return;
  let plan=data.plans.find(item=>item.name.trim().toLocaleLowerCase('it')===title.trim().toLocaleLowerCase('it'));
  if(!plan){plan={id:uid(),name:title,status:data.plans.some(p=>p.status==='attiva')?'programmata':'attiva',gym:'',trainer:'',startDate:today(),endDate:'',notes:`Importata da ${filename}. Carichi e prescrizioni iniziali provengono dal file.`,modules:source.sedute.map((session,index)=>({name:String(session.nome||`Seduta ${session.numero||index+1}`),exercises:(session.esercizi||[]).map(item=>{
    const equipment=String(item.attrezzatura||'').trim(),exercise=ensureExercise(String(item.nome||'Esercizio'),equipment);
    const reps=item.ripetizioni!=null?String(item.ripetizioni):item.durata_secondi!=null?`${item.durata_secondi} s`:item.durata_minuti!=null?`${item.durata_minuti} min${item.velocita_kmh!=null?` · ${String(item.velocita_kmh).replace('.',',')} km/h`:''}`:'';
    const weight=typeof item.peso_kg==='number'?`${String(item.peso_kg).replace('.',',')} kg`:item.peso_kg&&typeof item.peso_kg==='object'?`${item.peso_kg.min??''}–${item.peso_kg.max??''} kg`:'';
    const notes=[weight,item.inclinazione_percento!=null?`Inclinazione ${String(item.inclinazione_percento).replace('.',',')}%.`:'' ].filter(Boolean).join(' · ');
    return {exerciseId:exercise.id,name:exercise.name,variant:equipment,sets:item.serie!=null?String(item.serie):'',reps,rest:'',notes};
  })}))};data.plans.push(plan);}
  let added=0,skipped=0;
  for(const [index,session] of source.sedute.entries()){
    const number=String(session.numero||index+1),moduleName=String(session.nome||`Seduta ${number}`),date=sessionDates[number]||today(),importKey=`${title}|${number}|${date}`;
    if(data.workouts.some(workout=>workout.importKey===importKey||(workout.planId===plan.id&&workout.module===moduleName&&workout.date===date&&workout.exercises?.length))){skipped++;continue;}
    const exercises=(session.esercizi||[]).map(item=>{
      const equipment=String(item.attrezzatura||'').trim(),exercise=ensureExercise(String(item.nome||'Esercizio'),equipment),setsCount=Math.max(1,Number(item.serie)||1);
      const reps=item.ripetizioni!=null?Number(item.ripetizioni):null;
      if(item.peso_kg!=null){const isRange=typeof item.peso_kg==='object',load=isRange?Number(item.peso_kg.min):Number(item.peso_kg);return {exerciseId:exercise.id,sets:Array.from({length:setsCount},()=>({reps,load,unit:'kg',type:'carico',...(isRange?{sourceRange:{min:Number(item.peso_kg.min),max:Number(item.peso_kg.max)}}:{})}))};}
      if(item.durata_secondi!=null||item.durata_minuti!=null){const duration=item.durata_secondi!=null?Number(item.durata_secondi):Number(item.durata_minuti),durationUnit=item.durata_secondi!=null?'s':'min';return {exerciseId:exercise.id,sets:Array.from({length:setsCount},()=>({reps:null,load:null,unit:'',type:'durata',duration,durationUnit,speedKmh:item.velocita_kmh??null,inclinationPercent:item.inclinazione_percento??null}))};}
      return {exerciseId:exercise.id,sets:Array.from({length:setsCount},()=>({reps,load:null,unit:'',type:'corpo libero'}))};
    });
    data.workouts.push({id:uid(),date,planId:plan.id,module:moduleName,gym:plan.gym||'',notes:`Storico importato da ${filename}.`,importKey,exercises});added++;
  }
  await persist();page='plans';render();notify(added?`Scheda e ${added} sedute importate${skipped?`; ${skipped} già presenti`:''}.`:'Le sedute di questa scheda erano già nello storico.');
}

async function submitForm(form) {
  const formData=new FormData(form); const value=name=>String(formData.get(name)||'').trim();
  if (form.dataset.form === 'plan') {
    const id=value('id'); const plan={id:id||uid(),name:value('name'),status:value('status'),gym:value('gym'),trainer:value('trainer'),startDate:value('startDate')||today(),endDate:value('endDate'),notes:value('notes'),modules:[]};
    const groups=new Map();
    value('lines').split('\n').map(line=>line.trim()).filter(Boolean).forEach(line=>{const parts=line.split('|').map(p=>p.trim());const [moduleName,name,sets='',reps='',rest='',notes='',variant='']=parts;if(!moduleName||!name)return;const exercise=ensureExercise(name,variant);if(!groups.has(moduleName))groups.set(moduleName,[]);groups.get(moduleName).push({exerciseId:exercise.id,name:exercise.name,variant:exercise.variant,sets,reps,rest,notes});});
    plan.modules=[...groups].map(([name,exercises])=>({name,exercises}));
    if(plan.status==='attiva') data.plans.forEach(p=>{if(p.id!==plan.id&&p.status==='attiva')p.status='archiviata';});
    const index=data.plans.findIndex(p=>p.id===plan.id);if(index>=0)data.plans[index]=plan;else data.plans.push(plan);
    await persist();$('#modal-root').innerHTML='';notify(id?'Scheda aggiornata.':'Scheda salvata.');page='plans';render();return;
  }
  if (form.dataset.form === 'workout') {
    const rows=$$('.exercise-form-row',form).map(row=>({name:$('[name="exerciseName"]',row).value.trim(),variant:$('[name="variant"]',row).value.trim(),reps:$('[name="reps"]',row).value.trim(),loads:$('[name="loads"]',row).value.trim(),unit:$('[name="unit"]',row).value,special:$('[name="special"]',row).value.trim()})).filter(row=>row.name);
    if(!rows.length){notify('Aggiungi almeno un esercizio.','error');return;}
    const gym=value('gym'); const id=value('id')||uid(); const workout={id,date:value('date')||today(),planId:value('planId'),module:value('module'),gym,notes:value('notes'),exercises:rows.map(row=>{const exercise=ensureExercise(row.name,row.variant);if(gym&&!exercise.gymHistory.includes(gym))exercise.gymHistory.push(gym);return {exerciseId:exercise.id,sets:buildWorkoutSets(row)};})};
    const index=data.workouts.findIndex(item=>item.id===id);if(index>=0)data.workouts[index]=workout;else data.workouts.push(workout);await persist();$('#modal-root').innerHTML='';notify(index>=0?'Allenamento aggiornato.':'Allenamento registrato.');render();return;
  }
  if (form.dataset.form === 'measurement') {
    const values={},units={};for(const key of Object.keys(metricMeta)){const field=value(key);if(field!==''){const parsed=num(field);if(!Number.isFinite(parsed)||parsed<0){notify('Inserisci valori numerici pari o superiori a zero.','error');return;}values[key]=parsed;units[key]=metricMeta[key][1];}}
    for(const line of value('custom').split('\n').map(line=>line.trim()).filter(Boolean)){const [key,val,unit='']=line.split('|').map(part=>part.trim());const parsed=num(val);if(!key||!Number.isFinite(parsed)||parsed<0){notify(`Controlla la misurazione personalizzata: “${line}”.`,'error');return;}values[key]=parsed;units[key]=unit;}
    if(!Object.keys(values).length){notify('Inserisci almeno una misurazione.','error');return;}
    const id=value('id')||uid();const row={id,date:value('date')||today(),values,units,origin:'manuale'};const index=data.measurements.findIndex(item=>item.id===id);if(index>=0)data.measurements[index]=row;else data.measurements.push(row);
    await persist();$('#modal-root').innerHTML='';notify(index>=0?'Misurazione aggiornata.':'Misurazione salvata.');render();return;
  }
  if (form.dataset.form === 'event') {
    const id=value('id')||uid();const event={id,date:value('date')||today(),title:value('title')||'Giornata in palestra',planId:value('planId'),module:value('module'),gym:value('gym'),notes:value('notes')};const index=data.events.findIndex(item=>item.id===id);if(index>=0)data.events[index]=event;else data.events.push(event);
    await persist();$('#modal-root').innerHTML='';notify(index>=0?'Giornata aggiornata.':'Giornata pianificata.');render();return;
  }
  if (form.dataset.form === 'exercise') {
    const ex=getExercise(value('id'));if(ex){ex.name=value('name');ex.muscle=value('muscle');ex.category=value('category');ex.variant=value('variant');ex.aliases=value('aliases').split('\n').map(s=>s.trim()).filter(Boolean);ex.notes=value('notes');await persist();$('#modal-root').innerHTML='';notify('Esercizio aggiornato.');render();}return;
  }
}

document.addEventListener('click', async event=>{
  const dismiss=event.target.closest('[data-dismiss="modal"]');if(dismiss&&event.target===dismiss){$('#modal-root').innerHTML='';return;}
  const nav=event.target.closest('[data-go]');if(nav){go(nav.dataset.go);return;}
  const calendarDate=event.target.closest('[data-calendar-date]');if(calendarDate){eventForm(null,calendarDate.dataset.calendarDate);return;}
  const control=event.target.closest('[data-action]');if(!control)return;
  const action=control.dataset.action;const id=control.dataset.id;
  if(action==='close-modal'){$('#modal-root').innerHTML='';return;}
  if(action==='new-plan'){planForm();return;}
  if(action==='edit-plan'){planForm(getPlan(id));return;}
  if(action==='view-plan'){go(`plan:${id}`);return;}
  if(action==='plan-menu'){const plan=getPlan(id);if(!plan)return;if(confirm(`Archiviare la scheda “${plan.name}”? I dati degli allenamenti restano consultabili.`)){plan.status='archiviata';await persist();render();notify('Scheda archiviata.');}return;}
  if(action==='delete-plan'){const plan=getPlan(id);if(plan&&confirm(`Eliminare la scheda “${plan.name}”? Gli allenamenti registrati non verranno eliminati.`)){data.plans=data.plans.filter(p=>p.id!==id);await persist();render();notify('Scheda eliminata.');}return;}
  if(action==='new-workout'){workoutForm({planId:control.dataset.plan,exerciseId:control.dataset.exercise});return;}
  if(action==='edit-workout'){const workout=data.workouts.find(item=>item.id===id);if(workout)workoutForm({workout});return;}
  if(action==='add-ex-row'){$('#exercise-form-list').insertAdjacentHTML('beforeend',exerciseRowMarkup());return;}
  if(action==='clear-ex-rows'){$('#exercise-form-list').innerHTML='<div class="empty-inline draft-empty">Esercizi rimossi. Puoi aggiungerne altri manualmente o scegliere una seduta.</div>';return;}
  if(action==='remove-ex-row'){const rows=$$('.exercise-form-row');if(rows.length>1)control.closest('.exercise-form-row').remove();else control.closest('.exercise-form-row').querySelectorAll('input').forEach(input=>input.value='');return;}
  if(action==='view-workout'){go(`workout:${id}`);return;}
  if(action==='delete-workout'){const workout=data.workouts.find(w=>w.id===id);if(workout&&confirm(`Eliminare l’allenamento del ${itDate(workout.date)}?`)){data.workouts=data.workouts.filter(w=>w.id!==id);await persist();page='workouts';render();notify('Allenamento eliminato.');}return;}
  if(action==='edit-exercise'){const ex=getExercise(id);if(ex)exerciseEditForm(ex);$('#active-form').dataset.form='exercise';return;}
  if(action==='new-measurement'){measurementForm();$('#active-form').dataset.form='measurement';return;}
  if(action==='edit-measurement'){const row=data.measurements.find(item=>item.id===id);if(row)measurementForm(row);$('#active-form').dataset.form='measurement';return;}
  if(action==='delete-measurement'){if(confirm('Eliminare questa misurazione?')){data.measurements=data.measurements.filter(row=>row.id!==id);await persist();render();notify('Misurazione eliminata.');}return;}
  if(action==='new-event'){eventForm();$('#active-form').dataset.form='event';return;}
  if(action==='edit-event'){const row=data.events.find(item=>item.id===id);if(row)eventForm(row);$('#active-form').dataset.form='event';return;}
  if(action==='delete-event'){if(confirm('Eliminare questa giornata pianificata?')){data.events=data.events.filter(row=>row.id!==id);await persist();render();notify('Voce rimossa dal calendario.');}return;}
  if(action==='unit'){data.settings.unit=control.dataset.unit;await persist();render();return;}
  if(action==='calendar-shift'){const current=new URLSearchParams(location.search).get('month');const date=current?new Date(`${current}-01T12:00:00`):new Date();date.setMonth(date.getMonth()+Number(control.dataset.delta));const month=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}`;history.replaceState(null,'',`#calendar?month=${month}`);render();return;}
  if(action==='calendar-today'){history.replaceState(null,'','#calendar');render();return;}
  if(action==='export'){exportJson();return;}
  if(action==='import'){ $('#import-file').click();return;}
  if(action==='clear-data'){if(confirm('Cancellare tutte le schede, sessioni, esercizi e misurazioni salvati su questo dispositivo? Questa operazione non si può annullare.')){data=structuredClone(EMPTY);await persist();render();notify('Dati locali cancellati.');}return;}
});

document.addEventListener('input',event=>{
  if(['exercise-from','exercise-to','exercise-gym'].includes(event.target.id)){const node=$('#exercise-chart');if(node){const id=page.split(':')[1];const fresh=exerciseDetail(id);const temp=document.createElement('div');temp.innerHTML=fresh;const replacement=$('#exercise-chart',temp);node.innerHTML=replacement?.innerHTML||'';}}
});
document.addEventListener('change',event=>{if(event.target.id==='import-file'&&event.target.files?.[0]){importJson(event.target.files[0]);event.target.value='';}});
window.addEventListener('hashchange',()=>{const part=location.hash.slice(1).split('?')[0];if(part)page=part.split('/')[0]+(part.includes('/')?`:${part.split('/')[1]}`:'');render();});

async function boot() {
  try { db=await openDb();data=await readData(); }
  catch(error) { console.error(error);db=null;try{data=await readData();}catch{}notify('Uso l’archivio locale di emergenza del browser. Esporta copie di sicurezza regolari.','error'); }
  await cloudBoot();
  const hash=location.hash.slice(1).split('?')[0];if(hash){const [route,id]=hash.split('/');page=id?`${route}:${id}`:route;}
  render();
  navigator.storage?.persist?.().catch(()=>{});
  if('serviceWorker' in navigator&&location.protocol!=='file:')navigator.serviceWorker.register('./sw.js').catch(error=>console.info('PWA offline non attiva',error));
}
boot();

function exercisesPage() {
  const sorted = [...data.exercises].sort((a, b) => a.name.localeCompare(b.name, 'it'));
  const count = ex => data.workouts.reduce((n, w) => n + (w.exercises?.some(row => row.exerciseId === ex.id) ? 1 : 0), 0);
  return `${heading('ARCHIVIO PERSONALE', 'Esercizi', `<span class="count-badge">${sorted.length} totali</span>`)}<p class="page-intro">Archivio unico per tutte le schede e sessioni. Varianti diverse restano separate; puoi aggiungere alias per collegare nomi alternativi.</p>
    ${sorted.length ? `<div class="surface exercise-list">${sorted.map(ex => `<button class="exercise-row" data-go="exercise:${ex.id}"><span class="exercise-symbol">↗</span><span class="exercise-row-main"><b>${esc(ex.name)}</b><small>${esc([ex.muscle, ex.category, ex.variant].filter(Boolean).join(' · ') || 'Nessun dettaglio')}</small></span><span class="exercise-log-count">${count(ex)} sessioni</span><span class="row-arrow">↗</span></button>`).join('')}</div>` : emptyState('↗', 'L’archivio è pronto', 'Gli esercizi si aggiungeranno mentre registri i tuoi allenamenti.', 'new-workout', 'Registra sessione')}`;
}
function exerciseDetail(id) {
  const ex = getExercise(id); if (!ex) return exercisesPage();
  const params = new URLSearchParams(location.search);
  const from = params.get('from') || '';
  const logs = data.workouts.map(workout => ({ workout, entry: workout.exercises?.find(row => row.exerciseId === id) })).filter(x => x.entry);
  const filtered = logs.filter(x => (!$('#exercise-from')?.value || x.workout.date >= $('#exercise-from').value) && (!$('#exercise-to')?.value || x.workout.date <= $('#exercise-to').value) && (!$('#exercise-gym')?.value || x.workout.gym === $('#exercise-gym').value));
  const points = filtered.map(({ workout, entry }) => ({ date: workout.date, value: Math.max(...numericLoads(entry.sets)), unit: entry.sets?.find(s => s.load !== null && s.load !== undefined && s.load !== '' && Number.isFinite(Number(s.load)))?.unit || 'kg' })).filter(point => Number.isFinite(point.value)).sort((a,b) => a.date.localeCompare(b.date));
  const unit = data.settings.unit || 'kg';
  return `<div class="back-row"><button class="back-button" data-go="${from || 'exercises'}">← ${from === 'plans' ? 'Scheda' : 'Esercizi'}</button><div class="detail-actions"><button class="button subtle small-button" data-action="edit-exercise" data-id="${ex.id}">Modifica</button><button class="button primary small-button" data-action="new-workout" data-exercise="${ex.id}">＋ Registra</button></div></div>
    ${heading('ARCHIVIO ESERCIZI', esc(ex.name), `<span class="unit-toggle"><button class="${unit==='kg'?'selected':''}" data-action="unit" data-unit="kg">kg</button><button class="${unit==='lb'?'selected':''}" data-action="unit" data-unit="lb">lb</button></span>`)}<div class="detail-subtitle">${esc([ex.muscle, ex.category, ex.variant].filter(Boolean).join(' · ') || 'Dettagli non specificati')}${ex.gymHistory?.length ? ` · ${esc([...new Set(ex.gymHistory)].join(', '))}` : ''}</div>
    ${ex.aliases?.length ? `<div class="alias-line"><span>ALIAS</span>${ex.aliases.map(alias => `<b>${esc(alias)}</b>`).join('')}</div>` : ''}${ex.notes ? `<div class="notice-card">${esc(ex.notes)}</div>` : ''}
    <section class="surface chart-card"><div class="chart-head"><div><div class="eyebrow">ANDAMENTO</div><h2>Carico nel tempo</h2><p>Serie più pesante di ogni sessione · dato originale conservato</p></div><span class="chart-unit">${unit}</span></div><div class="filters"><label>Da<input id="exercise-from" type="date" value=""></label><label>A<input id="exercise-to" type="date" value=""></label><label>Palestra<select id="exercise-gym"><option value="">Tutte</option>${[...new Set(logs.map(x => x.workout.gym).filter(Boolean))].map(g => `<option>${esc(g)}</option>`).join('')}</select></label></div><div id="exercise-chart" class="chart-wrap">${lineChart(points, unit)}</div><div class="chart-summary"><div><small>ULTIMO CARICO</small><b>${points.length ? `${formatNumber(convert(points.at(-1).value, points.at(-1).unit, unit))} ${unit}` : '—'}</b></div><div><small>MASSIMO REGISTRATO</small><b>${points.length ? `${formatNumber(Math.max(...points.map(p => convert(p.value, p.unit, unit))))} ${unit}` : '—'}</b></div><div><small>SESSIONI</small><b>${filtered.length}</b></div></div></section>
    <section class="surface history-card">${panelHeader('Storico sessioni', null, '')}${filtered.length ? [...filtered].sort((a,b)=>b.workout.date.localeCompare(a.workout.date)).map(({workout, entry}) => {const loads=numericLoads(entry.sets);const peak=loads.length?Math.max(...loads):null;const peakUnit=entry.sets.find(s=>s.load!==null&&s.load!==undefined&&s.load!==''&&Number.isFinite(Number(s.load)))?.unit||'kg';return `<div class="history-session"><div class="history-session-head"><b>${itDate(workout.date)}</b><span>${esc(workout.gym || 'Palestra non indicata')} · ${esc(getPlan(workout.planId)?.name || 'Sessione libera')}</span><strong>${peak===null?'—':`${formatNumber(peak)} ${peakUnit}`}</strong></div><div class="set-chips">${(entry.sets || []).map((s, i) => `<span><small>${i+1}</small>${setLabel(s)}</span>`).join('')}</div></div>`}).join('') : `<div class="empty-inline">Non ci sono ancora sessioni${filtered.length ? '' : ' con un carico numerico'} per questo esercizio.</div>`}</section>`;
}
function convert(value, from, to) { if (!Number.isFinite(value) || from === to) return value; if (from === 'kg' && to === 'lb') return value * 2.20462; if (from === 'lb' && to === 'kg') return value / 2.20462; return value; }
function lineChart(points, unit) {
  if (!points.length) return `<div class="chart-empty"><span>↗</span><b>Il grafico prende forma con le tue sessioni</b><small>Registra serie con carico per confrontare i progressi nel tempo.</small></div>`;
  const vals = points.map(p => convert(p.value, p.unit, unit)); const min = Math.min(...vals); const max = Math.max(...vals); const spread = max - min || max * .18 || 1; const left = 44, right = 612, top = 20, bottom = 178;
  const coords = vals.map((value, i) => ({ x: points.length === 1 ? (left+right)/2 : left + i * (right-left)/(points.length-1), y: bottom - ((value - (min-spread*.15)) / (spread*1.3)) * (bottom-top), value }));
  const labels = coords.map((point, i) => `<text x="${point.x}" y="205" text-anchor="middle">${esc(shortDate(points[i].date))}</text>`).join('');
  const circles = coords.map((point, i) => `<circle cx="${point.x}" cy="${point.y}" r="4.5"><title>${esc(itDate(points[i].date))}: ${formatNumber(point.value)} ${unit}</title></circle>`).join('');
  const line = coords.map(p => `${p.x},${p.y}`).join(' '); const area = `${coords[0].x},${bottom} ${line} ${coords.at(-1).x},${bottom}`;
  return `<svg viewBox="0 0 656 218" class="line-chart" role="img" aria-label="Carico nel tempo in ${unit}"><defs><linearGradient id="chart-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#b7f36b" stop-opacity=".23"/><stop offset="1" stop-color="#b7f36b" stop-opacity="0"/></linearGradient></defs><line x1="${left}" x2="${right}" y1="${bottom}" y2="${bottom}" class="chart-axis"/><polygon points="${area}" class="chart-area"/><polyline points="${line}" class="chart-line"/>${circles}${labels}<text x="0" y="24" class="axis-value">${formatNumber(max)} ${unit}</text><text x="0" y="${bottom}" class="axis-value">${formatNumber(Math.max(0, min-spread*.15))}</text></svg>`;
}

const metricMeta = { peso: ['Peso', 'kg'], massaGrassa: ['Massa grassa', 'kg'], massaMagra: ['Massa magra', 'kg'], grasso: ['Grasso corporeo', '%'], vita: ['Circonferenza vita', 'cm'], fianchi: ['Circonferenza fianchi', 'cm'], petto: ['Circonferenza petto', 'cm'], braccio: ['Circonferenza braccio', 'cm'], coscia: ['Circonferenza coscia', 'cm'] };
function measurementsPage() {
  const rows = [...data.measurements].sort((a,b)=>b.date.localeCompare(a.date));
  const latest = rows[0];
  const keys = [...new Set(rows.flatMap(r => Object.keys(r.values || {})))];
  return `${heading('CORPO & BENESSERE', 'Misurazioni', actionButton('Aggiungi misurazione', 'new-measurement'))}<p class="page-intro">Registra valori con data e unità. Ogni misurazione è inserita manualmente e resta sul tuo dispositivo.</p>
    ${latest ? `<div class="measurement-snapshot"><div><span>ULTIMA RILEVAZIONE</span><b>${itDate(latest.date)}</b></div>${keys.slice(0,4).filter(key=>latest.values[key]!==undefined).map(key => {const meta=metricMeta[key]||[key,''];return `<div class="snapshot-metric"><span>${esc(meta[0])}</span><b>${formatNumber(latest.values[key])} <small>${esc(latest.units?.[key]||meta[1])}</small></b></div>`}).join('')}<button class="text-button" data-go="measurement:${encodeURIComponent(keys[0] || 'peso')}">Grafici ↗</button></div>` : ''}
    ${keys.length ? `<div class="metric-grid">${keys.map(key => metricCard(key, rows)).join('')}</div>` : ''}
    <section class="surface measurement-history">${panelHeader('Storico misurazioni', null, '')}${rows.length ? rows.map(row => `<div class="measurement-row"><span class="measurement-date">${itDate(row.date)}</span><div class="measurement-values">${Object.entries(row.values || {}).map(([key,value]) => {const meta=metricMeta[key]||[key,''];return `<span><b>${formatNumber(value)} ${esc(row.units?.[key]||meta[1])}</b> ${esc(meta[0])}</span>`}).join('') || '<span>Nessun valore inserito</span>'}</div><span class="manual-tag">MANUALE</span><button class="mini-action" data-action="edit-measurement" data-id="${row.id}" aria-label="Modifica misurazione">✎</button><button class="mini-action danger" data-action="delete-measurement" data-id="${row.id}" aria-label="Elimina misurazione">×</button></div>`).join('') : emptyState('◉', 'Nessuna misurazione', 'Aggiungi valori per costruire il tuo storico fisico. I campi vuoti non vengono stimati.', 'new-measurement', 'Aggiungi misurazione')}</section>`;
}
function metricCard(key, rows) {
  const [name, baseUnit] = metricMeta[key] || [key, '']; const unit=rows.find(r=>r.values?.[key]!==undefined)?.units?.[key]||baseUnit; const points = rows.filter(r => Number.isFinite(Number(r.values?.[key]))).map(r => ({ date:r.date, value:Number(r.values[key]), unit:r.units?.[key]||baseUnit })).sort((a,b)=>a.date.localeCompare(b.date));
  return `<button class="metric-card" data-go="measurement:${encodeURIComponent(key)}"><div><span>${esc(name)}</span><b>${points.length ? `${formatNumber(points.at(-1).value)} <small>${esc(unit)}</small>` : '—'}</b></div><div class="sparkline">${sparkline(points)}</div><small>${points.length ? `${points.length} rilevazioni · apri grafico ↗` : 'Nessun dato'}</small></button>`;
}
function sparkline(points) {
  if (points.length < 2) return '<span class="spark-empty">···</span>';
  const vals=points.map(p=>p.value), min=Math.min(...vals), max=Math.max(...vals), span=max-min||1;
  return `<svg viewBox="0 0 150 42" aria-hidden="true"><polyline points="${vals.map((v,i)=>`${i*150/(vals.length-1)},${37-((v-min)/span)*32}`).join(' ')}"/></svg>`;
}
function measurementDetail(key) {
  const [name, baseUnit] = metricMeta[key] || [key, '']; const unit=data.measurements.find(r=>r.values?.[key]!==undefined)?.units?.[key]||baseUnit; const points = data.measurements.filter(r=>Number.isFinite(Number(r.values?.[key]))).map(r=>({date:r.date,value:Number(r.values[key]),unit:r.units?.[key]||baseUnit})).sort((a,b)=>a.date.localeCompare(b.date));
  return `<div class="back-row"><button class="back-button" data-go="measurements">← Misurazioni</button><button class="button primary small-button" data-action="new-measurement">＋ Aggiungi valore</button></div>${heading('MISURAZIONI · GRAFICO',esc(name),`<span class="chart-unit">${esc(unit)}</span>`)}<section class="surface chart-card"><div class="chart-head"><div><h2>${esc(name)} nel tempo</h2><p>Dati inseriti manualmente</p></div></div><div class="chart-wrap">${lineChart(points, unit || 'valore')}</div><div class="chart-summary"><div><small>ULTIMO VALORE</small><b>${points.length?`${formatNumber(points.at(-1).value)} ${esc(unit)}`:'—'}</b></div><div><small>RILEVAZIONI</small><b>${points.length}</b></div></div></section><section class="surface history-card">${panelHeader('Rilevazioni',null,'')}${points.length?[...points].reverse().map(point=>{const row=data.measurements.find(r=>r.date===point.date&&Number(r.values[key])===point.value);return `<div class="history-session"><div class="history-session-head"><b>${itDate(point.date)}</b><span>Inserimento manuale</span><strong>${formatNumber(point.value)} ${esc(unit)}</strong></div><button class="text-button" data-action="edit-measurement" data-id="${row?.id}">Modifica rilevazione</button></div>`}).join(''):'<div class="empty-inline">Nessun valore registrato per questa caratteristica.</div>'}</section>`;
}

function calendarPage() {
  const hashQuery=location.hash.includes('?')?location.hash.split('?').slice(1).join('?'):'';const params = new URLSearchParams(hashQuery || location.search); const monthParam = params.get('month'); const base = monthParam ? new Date(`${monthParam}-01T12:00:00`) : new Date();
  const year=base.getFullYear(), month=base.getMonth(), first=new Date(year,month,1), offset=(first.getDay()+6)%7, days=new Date(year,month+1,0).getDate();
  const all = [...data.events.map(event=>({...event, kind:'event'})), ...data.workouts.map(workout=>({...workout, kind:'workout', status:'completato'}))];
  const dayItems = date => all.filter(item=>item.date===date);
  const cells = Array.from({length:offset},()=>'<div class="calendar-cell blank"></div>');
  for(let day=1;day<=days;day++) { const date=`${year}-${String(month+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`, items=dayItems(date); cells.push(`<button class="calendar-cell ${date===today()?'today':''} ${items.length?'has-items':''}" data-calendar-date="${date}"><span class="calendar-day">${day}</span>${items.slice(0,2).map(item=>`<span class="cal-dot ${item.kind==='workout'?'done':'planned'}"></span>`).join('')}${items.length?`<span class="calendar-count">${items.length}</span>`:''}</button>`); }
  const monthKey=`${year}-${String(month+1).padStart(2,'0')}`;
  const daysNames=['LUN','MAR','MER','GIO','VEN','SAB','DOM'];
  const monthRows=all.filter(item=>item.date?.startsWith(monthKey)).sort((a,b)=>a.date.localeCompare(b.date));
  return `${heading('PRESENZE', 'Calendario', actionButton('Pianifica giorno', 'new-event'))}<section class="surface calendar-card"><div class="calendar-head"><button class="calendar-arrow" data-action="calendar-shift" data-delta="-1" aria-label="Mese precedente">←</button><h2>${monthNames[month]} <span>${year}</span></h2><button class="calendar-arrow" data-action="calendar-shift" data-delta="1" aria-label="Mese successivo">→</button><button class="text-button today-button" data-action="calendar-today">Oggi</button></div><div class="calendar-grid">${daysNames.map(d=>`<div class="calendar-weekday">${d}</div>`).join('')}${cells.join('')}</div><div class="calendar-legend"><span><i class="planned"></i>Pianificato</span><span><i class="done"></i>Completato</span></div></section>
    <section class="surface calendar-list">${panelHeader(`Attività · ${monthNames[month]}`,null,'')}${monthRows.length?monthRows.map(item=>`<div class="calendar-list-row"><span class="cal-status ${item.kind==='workout'?'done':'planned'}"></span><span class="calendar-list-date">${itDate(item.date)}</span><div><b>${esc(item.kind==='workout'?(item.module?`Modulo ${item.module}`:'Allenamento libero'):(item.title||'Giornata in palestra'))}</b><small>${esc(item.kind==='workout'?(getPlan(item.planId)?.name||'Sessione completata'):(item.module?`Modulo ${item.module}`:'Pianificato'))}${item.gym?` · ${esc(item.gym)}`:''}</small></div>${item.kind==='event'?`<button class="mini-action" data-action="edit-event" data-id="${item.id}">✎</button><button class="mini-action danger" data-action="delete-event" data-id="${item.id}">×</button>`:`<button class="mini-action" data-action="view-workout" data-id="${item.id}">↗</button>`}</div>`).join(''):'<div class="empty-inline">Nessuna attività in questo mese. Pianifica una giornata o registra un allenamento.</div>'}</section>`;
}
