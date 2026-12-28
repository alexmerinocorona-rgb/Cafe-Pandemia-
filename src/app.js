// Café Pandemia — conexión directa con Supabase mediante su API REST.
// Se evita importar una librería externa para que el módulo también funcione
// cuando el CDN de dependencias no carga en el navegador móvil.
const SUPABASE_URL = 'https://cgmscuykphoyyhkteaxz.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_AvH_Mb4urdUsQ4lelfz9VA_pQubXovU';

const $ = (id) => document.getElementById(id);
const screens = ['home-screen', 'lobby-screen', 'quiz-screen', 'result-screen'];
const PLAYER_NAMES = ['Merino', 'Castor', 'Chore', 'Ramón'];
const SESSION_KEY = 'cafe-pandemia-multiplayer-session-v1';
const show = (id) => screens.forEach((screen) => $(screen).classList.toggle('hidden', screen !== id));
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[char]));

let selectedPlayer = '';
let session = null;
let roomState = null;
let pollHandle = null;
let pollBusy = false;
let actionBusy = false;
let renderedQuestionPosition = null;
let localSelectedAnswer = null;
let lastRevealedPosition = null;

function setMessage(id, message, isError = false) {
  const node = $(id);
  node.textContent = message;
  node.classList.toggle('error-text', isError);
}

function saveSession() {
  if (!session) return;
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function clearSession() {
  localStorage.removeItem(SESSION_KEY);
  session = null;
  roomState = null;
  localSelectedAnswer = null;
  stopPolling();
}

function newToken() {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function showError(message) {
  const clean = String(message || 'Ha ocurrido un error.');
  setMessage('home-message', `No se pudo crear la sala: ${clean}`, true);
  setMessage('lobby-status', clean, true);
}

async function rpc(name, args) {
  let response;
  try {
    response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${encodeURIComponent(name)}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'apikey': SUPABASE_PUBLISHABLE_KEY,
        'Authorization': `Bearer ${SUPABASE_PUBLISHABLE_KEY}`
      },
      body: JSON.stringify(args)
    });
  } catch (error) {
    throw new Error(`No se pudo conectar con Supabase: ${error.message || 'comprueba la conexión a internet'}`);
  }
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
  if (!response.ok) {
    const message = data && typeof data === 'object'
      ? (data.message || data.error_description || data.hint || data.details || JSON.stringify(data))
      : String(data || `Error HTTP ${response.status}`);
    throw new Error(message);
  }
  return data;
}

function stopPolling() {
  if (pollHandle) window.clearInterval(pollHandle);
  pollHandle = null;
  pollBusy = false;
}

function startPolling() {
  stopPolling();
  pollRoomState();
  pollHandle = window.setInterval(pollRoomState, 1100);
}

async function pollRoomState() {
  if (!session || pollBusy || actionBusy) return;
  pollBusy = true;
  try {
    const nextState = await rpc('cp_get_room_state', {
      p_code: session.code,
      p_token: session.token
    });
    roomState = nextState;
    renderRoomState();
  } catch (error) {
    setMessage('lobby-status', error.message, true);
    setMessage('home-message', error.message, true);
    if (/sesión de jugador no válida|sala no encontrada/i.test(error.message)) {
      clearSession();
      show('home-screen');
    }
  } finally {
    pollBusy = false;
  }
}

function renderHomeStats() {
  $('stat-texts').textContent = '314';
  $('stat-authors').textContent = '226';
  $('stat-countries').textContent = '51';
}

function renderLobby(state) {
  $('room-code').textContent = state.code;
  $('lobby-heading-copy').textContent = state.status === 'waiting'
    ? 'Comparte el código con los otros tres jugadores. La partida empieza cuando estén los cuatro.'
    : 'Los cuatro jugadores están en la sala.';
  const joined = state.players || [];
  $('players-grid').innerHTML = PLAYER_NAMES.map((name) => {
    const participant = joined.find((item) => item.name === name);
    return `<div class="player-card ${participant ? '' : 'empty'}">
      <div class="player-avatar">${participant ? escapeHtml(name.slice(0, 1)) : '+'}</div>
      <strong>${escapeHtml(name)}</strong>
      <span>${participant ? (name === session.name ? 'Tú · conectado' : 'Conectado') : 'Esperando jugador'}</span>
    </div>`;
  }).join('');

  const allJoined = joined.length === 4;
  const isHost = session.host === true;
  $('start-room').classList.toggle('hidden', !isHost);
  $('start-room').disabled = !allJoined || actionBusy;
  $('start-room').textContent = allJoined ? 'Comenzar partida ↗' : `Esperando jugadores (${joined.length}/4)`;
  $('lobby-status').textContent = state.status === 'waiting'
    ? (allJoined ? 'Los cuatro jugadores están conectados. El anfitrión puede comenzar.' : `Sala abierta · ${joined.length} de 4 jugadores conectados.`)
    : 'Partida en curso. Sincronizando pregunta…';
  show('lobby-screen');
}

function renderQuestion(state) {
  const question = state.question;
  if (!question) return;
  const position = state.current_position;
  if (renderedQuestionPosition !== position) {
    renderedQuestionPosition = position;
    localSelectedAnswer = session.answers?.[position] ?? null;
    lastRevealedPosition = null;
    $('question-counter').textContent = `PREGUNTA ${String(position).padStart(2, '0')} / 15`;
    $('progress-fill').style.width = `${(position / 15) * 100}%`;
    $('category-label').textContent = `CATEGORÍA ${String(question.category_id).padStart(2, '0')} · ${question.category}`;
    $('question-title').textContent = question.prompt;
    $('answers-grid').innerHTML = question.options.map((option, index) => `
      <button class="answer-btn" type="button" data-answer="${escapeHtml(option)}">
        <span class="letter">${'ABCD'[index]}</span><span>${escapeHtml(option)}</span>
      </button>`).join('');
    $('answers-grid').querySelectorAll('button').forEach((button) => {
      button.addEventListener('click', () => submitAnswer(button.dataset.answer));
    });
  }

  $('timer-value').textContent = state.revealed ? '—' : String(state.seconds_left ?? 0);
  const buttons = [...$('answers-grid').querySelectorAll('button')];
  const isLocked = Boolean(state.my_answered || state.revealed || localSelectedAnswer !== null);
  buttons.forEach((button) => {
    button.disabled = isLocked || actionBusy;
    button.classList.toggle('selected', button.dataset.answer === localSelectedAnswer);
    button.classList.remove('correct', 'wrong');
  });

  if (state.revealed) {
    const correct = state.correct;
    const answersByName = new Map((state.answers || []).map((answer) => [answer.name, answer]));
    buttons.forEach((button) => {
      if (button.dataset.answer === correct) button.classList.add('correct');
      if (localSelectedAnswer !== null && button.dataset.answer === localSelectedAnswer && localSelectedAnswer !== correct) button.classList.add('wrong');
    });
    const mine = answersByName.get(session.name);
    const status = mine?.is_correct
      ? 'Respuesta correcta · +2 puntos'
      : mine?.answer == null
        ? 'Tiempo agotado · 0 puntos'
        : 'Respuesta incorrecta · −1 punto';
    const lines = (state.answers || []).map((answer) => {
      const label = answer.answer == null ? 'Sin respuesta' : answer.answer;
      const points = answer.points == null ? '0' : (answer.points > 0 ? `+${answer.points}` : String(answer.points));
      return `<div class="answer-result-row"><strong>${escapeHtml(answer.name)}</strong><span>${escapeHtml(label)}</span><b>${points}</b></div>`;
    }).join('');
    $('answer-feedback').innerHTML = `<strong>${status}</strong><p>${escapeHtml(state.explanation || '')}</p><div class="answer-results">${lines}</div>`;
    $('answer-feedback').classList.remove('hidden');
    const isHost = session.host === true;
    $('next-question').classList.toggle('hidden', !isHost);
    $('next-question').disabled = actionBusy;
    $('next-question').textContent = position === 15 ? 'Ver clasificación final →' : 'Siguiente pregunta →';
    if (lastRevealedPosition !== position) lastRevealedPosition = position;
    $('question-hint').textContent = 'Respuesta revelada para todos los jugadores.';
  } else {
    $('answer-feedback').classList.add('hidden');
    $('next-question').classList.add('hidden');
    $('question-hint').textContent = state.my_answered || localSelectedAnswer !== null
      ? `Respuesta registrada. Esperando a los demás (${state.answered_count}/4).`
      : `Responde antes de que termine el tiempo. ${state.answered_count}/4 respuestas recibidas.`;
  }
  show('quiz-screen');
}

function renderResults(state) {
  const ranking = [...(state.players || [])].sort((a, b) => b.score - a.score || b.correct_count - a.correct_count);
  $('final-score').textContent = String(ranking.find((player) => player.name === session.name)?.score ?? 0);
  $('result-detail').innerHTML = `<strong>Clasificación final</strong><div class="leaderboard">${ranking.map((player, index) => `
    <div class="leaderboard-row"><span>${index + 1}.</span><strong>${escapeHtml(player.name)}</strong><span>${player.correct_count} aciertos</span><b>${player.score} puntos</b></div>`).join('')}</div>
    <p>15 preguntas · +2 por acierto · −1 por error · 0 por pregunta sin responder.</p>`;
  $('play-again').textContent = 'Crear otra sala ↗';
  show('result-screen');
}

function renderRoomState() {
  if (!roomState || !session) return;
  if (roomState.status === 'waiting') renderLobby(roomState);
  else if (roomState.status === 'active') renderQuestion(roomState);
  else if (roomState.status === 'finished') {
    stopPolling();
    renderResults(roomState);
  }
}

async function createRoom() {
  if (!selectedPlayer) {
    setMessage('home-message', 'Primero selecciona Merino, Castor, Chore o Ramón.', true);
    return;
  }
  if (actionBusy) return;
  actionBusy = true;
  $('create-room').disabled = true;
  try {
    const token = newToken();
    const result = await rpc('cp_create_room', { p_name: selectedPlayer, p_token: token });
    session = { code: result.code, token: result.player_token, name: selectedPlayer, host: true, answers: {} };
    saveSession();
    renderedQuestionPosition = null;
    setMessage('home-message', `Sala ${result.code} creada.`);
    startPolling();
  } catch (error) {
    showError(error.message);
  } finally {
    actionBusy = false;
    $('create-room').disabled = !selectedPlayer;
  }
}

async function joinRoom() {
  const code = $('room-code-input').value.trim().toUpperCase();
  if (!selectedPlayer) return setMessage('home-message', 'Selecciona primero tu nombre.', true);
  if (!/^[A-Z0-9]{6}$/.test(code)) return setMessage('home-message', 'Introduce un código de seis caracteres.', true);
  if (actionBusy) return;
  actionBusy = true;
  $('join-room').disabled = true;
  try {
    const token = newToken();
    const result = await rpc('cp_join_room', { p_code: code, p_name: selectedPlayer, p_token: token });
    session = { code: result.code, token: result.player_token, name: selectedPlayer, host: false, answers: {} };
    saveSession();
    renderedQuestionPosition = null;
    startPolling();
  } catch (error) {
    setMessage('home-message', error.message, true);
  } finally {
    actionBusy = false;
    $('join-room').disabled = false;
  }
}

async function startRoom() {
  if (!session?.host || actionBusy) return;
  actionBusy = true;
  $('start-room').disabled = true;
  try {
    await rpc('cp_start_room', { p_code: session.code, p_token: session.token });
    await pollRoomState();
  } catch (error) {
    setMessage('lobby-status', error.message, true);
  } finally {
    actionBusy = false;
    if (roomState?.status === 'waiting') $('start-room').disabled = (roomState.players || []).length !== 4;
  }
}

async function submitAnswer(answer) {
  if (!session || !roomState || roomState.revealed || roomState.my_answered || actionBusy || localSelectedAnswer !== null) return;
  actionBusy = true;
  localSelectedAnswer = answer;
  const position = roomState.current_position;
  session.answers = { ...(session.answers || {}), [position]: answer };
  saveSession();
  $('answers-grid').querySelectorAll('button').forEach((button) => {
    button.disabled = true;
    button.classList.toggle('selected', button.dataset.answer === answer);
  });
  $('question-hint').textContent = 'Respuesta enviada. Esperando a los demás jugadores…';
  try {
    await rpc('cp_submit_answer', { p_code: session.code, p_token: session.token, p_answer: answer });
    await pollRoomState();
  } catch (error) {
    // Si el servidor rechazó la respuesta, se recupera el estado autoritativo.
    localSelectedAnswer = null;
    delete session.answers[position];
    saveSession();
    setMessage('question-hint', error.message, true);
    await pollRoomState();
  } finally {
    actionBusy = false;
  }
}

async function nextQuestion() {
  if (!session?.host || !roomState?.revealed || actionBusy) return;
  actionBusy = true;
  $('next-question').disabled = true;
  try {
    await rpc('cp_next_question', { p_code: session.code, p_token: session.token });
    renderedQuestionPosition = null;
    localSelectedAnswer = null;
    await pollRoomState();
  } catch (error) {
    setMessage('question-hint', error.message, true);
  } finally {
    actionBusy = false;
  }
}

async function resumeSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    if (!saved?.code || !saved?.token || !PLAYER_NAMES.includes(saved.name)) return;
    session = saved;
    await pollRoomState();
    if (session && roomState?.status !== 'finished') startPolling();
  } catch {
    clearSession();
  }
}

document.querySelectorAll('.player-choice').forEach((button) => {
  button.addEventListener('click', () => {
    selectedPlayer = button.dataset.player;
    document.querySelectorAll('.player-choice').forEach((choice) => choice.classList.toggle('selected', choice === button));
    $('create-room').disabled = false;
    setMessage('home-message', `Jugador seleccionado: ${selectedPlayer}`);
  });
});
$('create-room').addEventListener('click', createRoom);
$('join-room').addEventListener('click', joinRoom);
$('start-room').addEventListener('click', startRoom);
$('next-question').addEventListener('click', nextQuestion);
$('copy-code').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(session?.code || roomState?.code || '');
    $('copy-code').textContent = 'Copiado';
  } catch {
    $('copy-code').textContent = session?.code || roomState?.code || '—';
  }
});
$('play-again').addEventListener('click', () => {
  clearSession();
  selectedPlayer = '';
  document.querySelectorAll('.player-choice').forEach((button) => button.classList.remove('selected'));
  $('create-room').disabled = true;
  $('room-code-input').value = '';
  setMessage('home-message', 'Selecciona tu nombre para crear una nueva sala.');
  show('home-screen');
});
$('back-home').addEventListener('click', () => {
  clearSession();
  show('home-screen');
});

try {
  renderHomeStats();
  resumeSession();
} catch (error) {
  const message = `Error al iniciar la aplicación: ${error.message || error}`;
  const node = $('home-message');
  if (node) { node.textContent = message; node.classList.add('error-text'); }
  console.error(message, error);
}
