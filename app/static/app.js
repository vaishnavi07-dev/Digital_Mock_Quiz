const app = document.querySelector('#app');
const accountBar = document.querySelector('#account-bar');
const welcomeUser = document.querySelector('#welcome-user');
const csrfToken = { value: '' };
let currentUser = null;
let activeAttempt = null;
let attemptState = null;
let currentQuestion = 0;
let timerHandle = null;
let saving = new Map();
let draftKey = '';
let allStudentQuizzes = [];

const EXAM_CATEGORIES = {
  general: 'General',
  upsc: 'UPSC',
  ssc: 'SSC',
  banking: 'Banking',
  railway: 'Railway',
  defence: 'Defence',
  police: 'Police',
  teaching: 'Teaching',
  engineering: 'Engineering',
  medical: 'Medical',
  state: 'State Exams',
  other: 'Other',
};

const assessmentKindLabel = (kind) => ({
  exam: 'Mock exam',
  quiz: 'Practice quiz',
  practice: 'Practice questions',
}[kind] || 'Assessment');

const categoryLabel = (category) => EXAM_CATEGORIES[category] || 'General';

const categoryOptions = (selected = 'general') => Object.entries(EXAM_CATEGORIES)
  .map(([value, label]) => `<option value="${value}" ${selected === value ? 'selected' : ''}>${label}</option>`)
  .join('');

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (csrfToken.value) headers['X-CSRF-Token'] = csrfToken.value;
  const response = await fetch(`/api${path}`, { credentials: 'same-origin', ...options, headers });
  let payload = {};
  try { payload = await response.json(); } catch { payload = {}; }
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}

function showNotice(message, success = false) {
  const existing = document.querySelector('.notice');
  if (existing) existing.remove();
  const notice = document.createElement('div');
  notice.className = `notice${success ? ' success' : ''}`;
  notice.setAttribute('role', success ? 'status' : 'alert');
  notice.textContent = message;
  app.prepend(notice);
}

function updateAccount() {
  if (!currentUser) {
    accountBar.hidden = true;
    return;
  }
  accountBar.hidden = false;
  welcomeUser.textContent = `Hi, ${currentUser.name}`;
}

function setBusy(form, busy) {
  const button = form.querySelector('button[type="submit"]');
  if (button) {
    button.disabled = busy;
    button.dataset.originalText ||= button.textContent;
    button.textContent = busy ? 'Please wait…' : button.dataset.originalText;
  }
}

function renderAuth(registering = false) {
  currentUser = null;
  updateAccount();
  app.innerHTML = `
    <section class="auth-wrap">
      <div class="auth-intro">
        <span class="eyebrow">Practice that feels like the real thing</span>
        <h1>Get exam-ready,<br>one quiz at a time.</h1>
        <p>Create focused practice quizzes or sit a timed mock exam. Your progress saves as you go, and results are ready as soon as you submit.</p>
        <div class="feature-list"><span>Simple, focused practice</span><span>Autosaved answers</span><span>Instant results</span></div>
      </div>
      <section class="form-card" aria-labelledby="auth-title">
        <h2 id="auth-title">${registering ? 'Create your account' : 'Welcome back'}</h2>
        <p class="form-subtitle">${registering ? 'Join to browse and take assessments.' : 'Sign in to continue to your workspace.'}</p>
        <form id="auth-form">
          ${registering ? '<div class="field"><label for="auth-name">Your name</label><input id="auth-name" name="name" autocomplete="name" maxlength="120" required></div>' : ''}
          <div class="field"><label for="auth-email">Email address</label><input id="auth-email" name="email" type="email" autocomplete="email" required></div>
          <div class="field"><label for="auth-password">Password</label><input id="auth-password" name="password" type="password" autocomplete="${registering ? 'new-password' : 'current-password'}" minlength="${registering ? '8' : '1'}" required>${registering ? '<span class="field-hint">Use at least 8 characters.</span>' : ''}</div>
          <button class="button button-block" type="submit">${registering ? 'Create account' : 'Sign in'}</button>
        </form>
        <p class="auth-toggle">${registering ? 'Already have an account?' : 'New to QuizDesk?'} <button id="auth-toggle" class="text-button" type="button">${registering ? 'Sign in' : 'Create an account'}</button></p>
      </section>
    </section>`;
  document.querySelector('#auth-toggle').addEventListener('click', () => renderAuth(!registering));
  document.querySelector('#auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(form, true);
    const values = Object.fromEntries(new FormData(form));
    try {
      const result = await api(registering ? '/auth/register' : '/auth/login', {
        method: 'POST', body: JSON.stringify(values),
      });
      currentUser = result.user;
      const me = await api('/me');
      csrfToken.value = me.csrf_token;
      updateAccount();
      await renderDashboard();
    } catch (error) {
      setBusy(form, false);
      showNotice(error.message);
    }
  });
}

async function loadMe() {
  const me = await api('/me');
  csrfToken.value = me.csrf_token;
  currentUser = me.user;
  updateAccount();
}

async function renderDashboard() {
  clearInterval(timerHandle);
  activeAttempt = null;
  attemptState = null;
  if (currentUser.role === 'admin') return renderAdmin();
  try {
    const [quizData, resultData] = await Promise.all([api('/quizzes'), api('/results')]);
    app.innerHTML = `
      <div class="page-heading">
        <div><span class="eyebrow">Student workspace</span><h1>Your next practice starts here.</h1><p>Pick up an in-progress attempt or start something new.</p></div>
      </div>
      <div class="tabs"><button class="tab active" type="button">Assessments</button><button id="history-tab" class="tab" type="button">My results (${resultData.results.length})</button></div>
      <div class="quiz-filters">
        <div class="field"><label for="quiz-kind-filter">Assessment type</label><select id="quiz-kind-filter"><option value="all">All types</option><option value="exam">Mock exams</option><option value="quiz">Practice quizzes</option><option value="practice">Practice questions</option></select></div>
        <div class="field"><label for="exam-category-filter">Exam category</label><select id="exam-category-filter"><option value="all">All categories</option>${Object.entries(EXAM_CATEGORIES).map(([value, label]) => `<option value="${value}">${label}</option>`).join('')}</select></div>
      </div>
      <section id="student-content"></section>`;
    allStudentQuizzes = quizData.quizzes;
    renderStudentQuizzes(quizData.quizzes);
    document.querySelector('.tabs .tab:first-child').id = 'assessments-tab';
    document.querySelector('#assessments-tab').addEventListener('click', () => {
      document.querySelector('#history-tab').classList.remove('active');
      document.querySelector('#assessments-tab').classList.add('active');
      renderStudentQuizzes(quizData.quizzes);
    });
    document.querySelector('#history-tab').addEventListener('click', () => renderHistory(resultData.results));
    document.querySelector('#quiz-kind-filter').addEventListener('change', () => renderStudentQuizzes(allStudentQuizzes));
    document.querySelector('#exam-category-filter').addEventListener('change', () => renderStudentQuizzes(allStudentQuizzes));
  } catch (error) {
    app.innerHTML = '<div class="empty-state"><h3>Could not load your workspace</h3><p>Try refreshing the page.</p></div>';
    showNotice(error.message);
  }
}

function renderStudentQuizzes(quizzes) {
  const target = document.querySelector('#student-content');
  const kindFilter = document.querySelector('#quiz-kind-filter')?.value || 'all';
  const categoryFilter = document.querySelector('#exam-category-filter')?.value || 'all';
  const filtered = quizzes.filter((quiz) =>
    (kindFilter === 'all' || quiz.kind === kindFilter)
    && (categoryFilter === 'all' || quiz.exam_category === categoryFilter)
  );
  if (!filtered.length) {
    target.innerHTML = '<div class="empty-state"><h3>No matching assessments</h3><p>Try another assessment type or exam category.</p></div>';
    return;
  }
  target.innerHTML = `<div class="quiz-grid">${filtered.map((quiz) => {
    const inProgress = Boolean(quiz.active_attempt_id);
    const available = inProgress || quiz.attempts_used < quiz.attempt_limit;
    return `<article class="card quiz-card">
      <span class="badge ${quiz.kind !== 'exam' ? 'quiz' : ''}">${assessmentKindLabel(quiz.kind)}</span>
      <h3>${escapeHtml(quiz.title)}</h3>
      <p>${escapeHtml(quiz.description || 'A focused assessment to check your understanding.')}</p>
      <div class="quiz-meta"><span>${categoryLabel(quiz.exam_category)}</span><span>${quiz.question_count} questions</span><span>${quiz.duration_minutes} min</span><span>${quiz.attempts_used}/${quiz.attempt_limit} attempts</span></div>
      <button class="button ${available ? '' : 'button-quiet'}" data-start="${quiz.id}" data-active="${quiz.active_attempt_id || ''}" ${available ? '' : 'disabled'}>${inProgress ? 'Resume attempt' : available ? 'View instructions' : 'Attempts used'}</button>
    </article>`;
  }).join('')}</div>`;
  target.querySelectorAll('[data-start]').forEach((button) => button.addEventListener('click', () => {
    showInstructions(Number(button.dataset.start), button.dataset.active ? Number(button.dataset.active) : null);
  }));
}

function renderHistory(results) {
  const tab = document.querySelector('#history-tab');
  tab.classList.add('active');
  document.querySelectorAll('.tabs .tab:not(#history-tab)').forEach((item) => item.classList.remove('active'));
  const target = document.querySelector('#student-content');
  if (!results.length) {
    target.innerHTML = '<div class="empty-state"><h3>No results yet</h3><p>Completed quizzes and exams will show up here.</p></div>';
    return;
  }
  target.innerHTML = `<div class="table-wrap"><table><thead><tr><th>Assessment</th><th>Score</th><th>Percentage</th><th>Submitted</th><th></th></tr></thead><tbody>${results.map((result) => `<tr><td>${escapeHtml(result.quiz_title)}</td><td>${result.score}/${result.max_score}</td><td>${result.percentage}%</td><td>${formatDate(result.submitted_at)}</td><td><button class="text-button" data-result="${result.id}">Review</button></td></tr>`).join('')}</tbody></table></div>`;
  target.querySelectorAll('[data-result]').forEach((button) => button.addEventListener('click', () => openResult(Number(button.dataset.result))));
}

function showInstructions(quizId, activeId) {
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.innerHTML = `<section class="modal" role="dialog" aria-modal="true" aria-labelledby="instruction-title">
    <div class="modal-header"><div><h2 id="instruction-title">${activeId ? 'Resume your assessment' : 'Before you begin'}</h2><p>Take a moment to review the rules.</p></div><button class="modal-close" aria-label="Close">×</button></div>
    <div id="instruction-content"><div class="loading"><span class="spinner"></span> Loading assessment details…</div></div>
  </section>`;
  document.body.append(modal);
  const close = () => modal.remove();
  modal.querySelector('.modal-close').addEventListener('click', close);
  modal.addEventListener('click', (event) => { if (event.target === modal) close(); });
  api(`/quizzes/${quizId}`).then(({ quiz }) => {
    modal.querySelector('#instruction-content').innerHTML = `
      <div class="badge ${quiz.kind !== 'exam' ? 'quiz' : ''}">${assessmentKindLabel(quiz.kind)}</div>
      <h3 style="margin:14px 0 8px">${escapeHtml(quiz.title)}</h3>
      <p style="color:var(--muted);line-height:1.6">${escapeHtml(quiz.description || 'Answer each question carefully.')}</p>
      <div class="quiz-meta"><span>${categoryLabel(quiz.exam_category)}</span><span>${quiz.question_count} questions</span><span>${quiz.duration_minutes} minutes</span><span>Pass mark ${quiz.passing_score}%</span></div>
      <div class="review-explanation">Your answers save automatically. The timer continues if you refresh or reconnect. When time runs out, your attempt is submitted automatically.</div>
      <div class="form-actions"><button class="button button-quiet" data-cancel>Not yet</button><button class="button" data-begin>${activeId ? 'Resume assessment' : 'Start assessment'}</button></div>`;
    modal.querySelector('[data-cancel]').addEventListener('click', close);
    modal.querySelector('[data-begin]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const { attempt } = activeId
          ? await api(`/attempts/${activeId}`)
          : await api(`/quizzes/${quizId}/attempts`, { method: 'POST', body: '{}' });
        close();
        await beginAttempt(attempt);
      } catch (error) {
        close();
        showNotice(error.message);
        await renderDashboard();
      }
    });
  }).catch((error) => {
    modal.querySelector('#instruction-content').innerHTML = `<div class="notice">${escapeHtml(error.message)}</div>`;
  });
}

async function beginAttempt(attempt) {
  activeAttempt = attempt.id;
  attemptState = attempt;
  currentQuestion = 0;
  draftKey = `quizdesk-draft-${currentUser.id}-${attempt.id}`;
  const localDraft = readDraft();
  Object.entries(localDraft).forEach(([questionId, answer]) => {
    attemptState.answers[questionId] = { ...attemptState.answers[questionId], ...answer };
  });
  app.innerHTML = '<div id="exam-root"></div>';
  renderExam();
  for (const [questionId, answer] of Object.entries(localDraft)) {
    if (answer.response !== undefined) void saveAnswer(Number(questionId), answer.response, answer.marked_for_review || false);
  }
}

function readDraft() {
  try { return JSON.parse(localStorage.getItem(draftKey) || '{}'); } catch { return {}; }
}

function writeDraft(questionId, value) {
  const draft = readDraft();
  draft[questionId] = { ...draft[questionId], ...value };
  localStorage.setItem(draftKey, JSON.stringify(draft));
}

function renderExam() {
  const questions = attemptState.questions;
  const question = questions[currentQuestion];
  if (!question) return;
  const saved = attemptState.answers[String(question.id)] || {};
  const response = saved.response;
  const trueFalse = question.kind === 'true_false';
  document.querySelector('#exam-root').innerHTML = `
    <div class="exam-layout">
      <section class="panel exam-main">
        <div class="exam-top"><div><span class="eyebrow">${assessmentKindLabel(attemptState.quiz.kind)} · ${categoryLabel(attemptState.quiz.exam_category)}</span><h1>${escapeHtml(attemptState.quiz.title)}</h1></div><div id="timer" class="timer" role="timer" aria-live="off">--:--</div></div>
        <div class="question-progress">Question ${currentQuestion + 1} of ${questions.length} · ${question.points} point${question.points === 1 ? '' : 's'}</div>
        <h2 class="question-title" tabindex="-1">${escapeHtml(question.text)}</h2>
        <div class="answer-list">${question.options.map((option, index) => {
          const selected = trueFalse ? response === (option.text.toLowerCase() === 'true') : response === option.id;
          return `<button type="button" class="answer-option ${selected ? 'selected' : ''}" data-option="${option.id}" data-truefalse="${option.text.toLowerCase() === 'true'}" aria-pressed="${selected}">
            <span class="answer-letter">${String.fromCharCode(65 + index)}</span><span>${escapeHtml(option.text)}</span>
          </button>`;
        }).join('')}</div>
        <div id="feedback"></div>
        <div class="autosave-status" id="save-status" role="status">Answers save automatically</div>
        <div class="exam-controls">
          <div><button class="button button-quiet" id="previous-question" ${currentQuestion === 0 ? 'disabled' : ''}>Previous</button><button class="button button-quiet" id="mark-question">${saved.marked_for_review ? 'Unmark review' : 'Mark for review'}</button></div>
          <div>${currentQuestion < questions.length - 1 ? '<button class="button" id="next-question">Next question</button>' : '<button class="button" id="submit-attempt">Submit assessment</button>'}</div>
        </div>
      </section>
      <aside class="panel navigator" aria-label="Question navigator">
        <h3>Questions</h3><p>Jump to any question</p>
        <div class="navigator-grid">${questions.map((item, index) => {
          const answer = attemptState.answers[String(item.id)] || {};
          return `<button class="nav-number ${answer.response !== undefined && answer.response !== null ? 'answered' : ''} ${answer.marked_for_review ? 'marked' : ''} ${currentQuestion === index ? 'current' : ''}" data-nav="${index}" aria-label="Question ${index + 1}${answer.response !== undefined && answer.response !== null ? ', answered' : ', unanswered'}${answer.marked_for_review ? ', marked for review' : ''}" aria-current="${currentQuestion === index ? 'step' : 'false'}">${index + 1}</button>`;
        }).join('')}</div>
        <div class="legend"><span class="legend-answered">Answered</span><span>Not answered</span><span class="legend-marked">Marked for review</span></div>
      </aside>
    </div>`;
  document.querySelectorAll('.answer-option').forEach((button) => button.addEventListener('click', () => {
    const value = question.kind === 'true_false' ? button.dataset.truefalse === 'true' : Number(button.dataset.option);
    attemptState.answers[String(question.id)] = { ...saved, response: value };
    writeDraft(question.id, { response: value });
    renderExam();
    void saveAnswer(question.id, value, saved.marked_for_review || false);
  }));
  document.querySelector('#previous-question').addEventListener('click', () => moveQuestion(-1));
  document.querySelector('#mark-question').addEventListener('click', () => {
    const marked = !saved.marked_for_review;
    attemptState.answers[String(question.id)] = { ...saved, marked_for_review: marked };
    writeDraft(question.id, { marked_for_review: marked });
    renderExam();
    void saveAnswer(question.id, saved.response, marked);
  });
  document.querySelector('#next-question')?.addEventListener('click', () => moveQuestion(1));
  document.querySelector('#submit-attempt')?.addEventListener('click', confirmSubmit);
  document.querySelectorAll('[data-nav]').forEach((button) => button.addEventListener('click', () => {
    currentQuestion = Number(button.dataset.nav);
    renderExam();
    document.querySelector('.question-title').focus();
  }));
  updateTimer();
  clearInterval(timerHandle);
  timerHandle = setInterval(updateTimer, 1000);
}

function updateTimer() {
  if (!attemptState) return;
  const remaining = Math.max(0, Math.ceil((new Date(attemptState.expires_at).getTime() - Date.now()) / 1000));
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  const timer = document.querySelector('#timer');
  if (timer) {
    timer.textContent = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    timer.classList.toggle('warning', remaining <= 300);
  }
  if (remaining === 0 && activeAttempt) {
    clearInterval(timerHandle);
    void submitAttempt(true);
  }
}

function moveQuestion(delta) {
  currentQuestion = Math.max(0, Math.min(attemptState.questions.length - 1, currentQuestion + delta));
  renderExam();
  document.querySelector('.question-title').focus();
}

async function saveAnswer(questionId, response, marked) {
  const status = document.querySelector('#save-status');
  if (status) { status.textContent = 'Saving…'; status.className = 'autosave-status'; }
  const payload = { marked_for_review: Boolean(marked) };
  if (response !== undefined) payload.response = response;
  const previous = saving.get(questionId) || Promise.resolve(true);
  const task = previous.catch(() => false).then(() => api(`/attempts/${activeAttempt}/answers/${questionId}`, {
    method: 'PUT', body: JSON.stringify(payload),
  })).then(({ feedback }) => {
    const current = attemptState.answers[String(questionId)] || {};
    current.marked_for_review = Boolean(marked);
    if (response !== undefined) current.response = response;
    attemptState.answers[String(questionId)] = current;
    if (status) { status.textContent = 'All changes saved'; status.classList.add('saved'); }
    if (feedback && attemptState.questions[currentQuestion]?.id === questionId) renderFeedback(feedback);
    return true;
  }).catch((error) => {
    if (error.message.includes('expired') || error.message.includes('already submitted')) {
      showNotice(error.message);
      void renderDashboard();
      return false;
    }
    if (status) status.textContent = 'Offline — saved on this device. Will retry when connected.';
    return false;
  }).finally(() => {
    if (saving.get(questionId) === task) saving.delete(questionId);
  });
  saving.set(questionId, task);
  return task;
}

function renderFeedback(feedback) {
  const element = document.querySelector('#feedback');
  if (!element) return;
  const question = attemptState.questions[currentQuestion];
  const correctAnswers = question.options
    .filter((option) => feedback.correct_option_ids.includes(option.id))
    .map((option) => option.text);
  element.innerHTML = `<div class="review-explanation"><strong>${feedback.correct ? 'Correct!' : 'Not quite.'}</strong>${feedback.correct ? '' : ` Correct answer: ${escapeHtml(correctAnswers.join(', '))}.`}${feedback.explanation ? ` ${escapeHtml(feedback.explanation)}` : ''}</div>`;
}

window.addEventListener('online', () => {
  if (!activeAttempt) return;
  if (new Date(attemptState.expires_at).getTime() <= Date.now()) {
    void submitAttempt(true);
    return;
  }
  for (const [questionId, answer] of Object.entries(readDraft())) {
    if (answer.response !== undefined) void saveAnswer(Number(questionId), answer.response, answer.marked_for_review || false);
  }
});

async function confirmSubmit() {
  const unanswered = attemptState.questions.filter((question) => {
    const answer = attemptState.answers[String(question.id)];
    return !answer || answer.response === undefined || answer.response === null;
  }).length;
  const message = unanswered
    ? `You have ${unanswered} unanswered question${unanswered === 1 ? '' : 's'}. Submit anyway?`
    : 'Are you sure you want to submit? You cannot change your answers afterward.';
  if (window.confirm(message)) await submitAttempt(false);
}

async function submitAttempt(expired) {
  if (!activeAttempt) return;
  const button = document.querySelector('#submit-attempt');
  if (button) button.disabled = true;
  if (!expired) {
    const unsaved = [];
    for (const question of attemptState.questions) {
      const answer = attemptState.answers[String(question.id)];
      if (answer && answer.response !== undefined) {
        const result = await saveAnswer(question.id, answer.response, answer.marked_for_review || false);
        if (!result) unsaved.push(question.id);
      }
    }
    if (unsaved.length) {
      if (button) button.disabled = false;
      showNotice('Some answers could not be synced. Check your connection and submit again; your local draft is safe.');
      return;
    }
  }
  try {
    const { result } = await api(`/attempts/${activeAttempt}/submit`, { method: 'POST', body: '{}' });
    localStorage.removeItem(draftKey);
    clearInterval(timerHandle);
    activeAttempt = null;
    renderResult(result, true);
  } catch (error) {
    if (button) button.disabled = false;
    showNotice(error.message);
  }
}

async function openResult(id) {
  try {
    const { result } = await api(`/results/${id}`);
    renderResult(result, false);
  } catch (error) { showNotice(error.message); }
}

function renderResult(result, justSubmitted) {
  clearInterval(timerHandle);
  const passed = result.passed;
  const elapsed = result.time_seconds === null || result.time_seconds === undefined
    ? ''
    : result.time_seconds < 60
      ? `${result.time_seconds} sec`
      : `${Math.floor(result.time_seconds / 60)} min${result.time_seconds % 60 ? ` ${result.time_seconds % 60} sec` : ''}`;
  app.innerHTML = `<section class="result-card panel">
    <div class="result-hero"><span class="eyebrow">${justSubmitted ? 'Assessment complete' : 'Attempt review'}</span><h1 style="margin:9px 0">${escapeHtml(result.quiz_title)}</h1>
      <div class="result-score">${result.score}<small> / ${result.max_score}</small></div>
      <div style="color:var(--muted);font-size:14px">${result.percentage}% · Pass mark ${result.passing_score}%${elapsed ? ` · ${elapsed} taken` : ''}</div>
      <div style="margin-top:14px"><span class="pass-label ${passed ? '' : 'fail'}">${passed ? 'Passed' : 'Keep practicing'}</span></div>
    </div>
    <div class="result-body"><h2 style="font-size:18px">Answer review</h2>
      ${result.questions.map((question, index) => {
        const correct = question.correct_options.map((option) => option.text);
        const picked = question.response === null || question.response === undefined
          ? []
          : question.kind === 'true_false'
            ? [question.response ? 'True' : 'False']
            : question.options.filter((option) => option.id === question.response).map((option) => option.text);
        const isCorrect = question.kind === 'true_false'
          ? question.correct_options.some((option) => option.text.toLowerCase() === String(Boolean(question.response)).toLowerCase())
          : picked.length > 0;
        return `<article class="review-item"><h3>${index + 1}. ${escapeHtml(question.text)} <span style="color:var(--muted);font-weight:400">(${question.points} pt)</span></h3>
          <p class="review-answer ${isCorrect ? 'correct' : 'incorrect'}">Your answer: ${picked.length ? escapeHtml(picked.join(', ')) : 'No answer'}</p>
          <p class="review-answer correct">Correct answer: ${escapeHtml(correct.join(', '))}</p>
          ${question.explanation ? `<div class="review-explanation">${escapeHtml(question.explanation)}</div>` : ''}
        </article>`;
      }).join('')}
      <div class="form-actions"><button id="back-dashboard" class="button">Back to assessments</button></div>
    </div>
  </section>`;
  document.querySelector('#back-dashboard').addEventListener('click', renderDashboard);
}

async function renderAdmin() {
  try {
    const { quizzes } = await api('/quizzes');
    app.innerHTML = `<div class="page-heading"><div><span class="eyebrow">Teacher workspace</span><h1>Assessment dashboard</h1><p>Create, publish, and review your quizzes and mock exams.</p></div><button id="new-quiz" class="button">＋ Create assessment</button></div>
      <div class="tabs"><button class="tab active" data-admin-tab="assessments">Assessments (${quizzes.length})</button><button class="tab" data-admin-tab="reports">Results &amp; reports</button></div>
      <section id="admin-content"></section>`;
    document.querySelector('#new-quiz').addEventListener('click', () => openQuizForm());
    document.querySelector('[data-admin-tab="assessments"]').addEventListener('click', renderAdmin);
    document.querySelector('[data-admin-tab="reports"]').addEventListener('click', renderReports);
    renderAdminQuizList(quizzes);
  } catch (error) {
    app.innerHTML = '<div class="empty-state"><h3>Could not load the dashboard</h3><p>Try refreshing the page.</p></div>';
    showNotice(error.message);
  }
}

function renderAdminQuizList(quizzes) {
  const target = document.querySelector('#admin-content');
  if (!quizzes.length) {
    target.innerHTML = '<div class="empty-state"><h3>Your question library starts here</h3><p>Create an assessment and add a few questions to publish your first one.</p></div>';
    return;
  }
  target.innerHTML = `<div class="admin-list">${quizzes.map((quiz) => `<article class="card admin-quiz">
    <div><h3>${escapeHtml(quiz.title)} <span class="badge ${quiz.published ? (quiz.kind !== 'exam' ? 'quiz' : '') : 'draft'}">${quiz.published ? 'Published' : 'Draft'}</span></h3>
    <p>${assessmentKindLabel(quiz.kind)} · ${categoryLabel(quiz.exam_category)} · ${quiz.question_count} questions · ${quiz.duration_minutes} min · Pass ${quiz.passing_score}%</p></div>
    <div class="admin-actions"><button class="button button-quiet button-small" data-questions="${quiz.id}">Questions (${quiz.question_count})</button><button class="button button-quiet button-small" data-edit="${quiz.id}">Edit settings</button><button class="button button-quiet button-small" data-publish="${quiz.id}" data-state="${quiz.published}">${quiz.published ? 'Unpublish' : 'Publish'}</button><button class="button button-danger button-small" data-delete="${quiz.id}">Delete</button></div>
  </article>`).join('')}</div>`;
  target.querySelectorAll('[data-questions]').forEach((button) => button.addEventListener('click', () => manageQuestions(Number(button.dataset.questions))));
  target.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => editQuiz(Number(button.dataset.edit))));
  target.querySelectorAll('[data-publish]').forEach((button) => button.addEventListener('click', () => togglePublish(Number(button.dataset.publish), button.dataset.state !== 'true')));
  target.querySelectorAll('[data-delete]').forEach((button) => button.addEventListener('click', () => deleteQuiz(Number(button.dataset.delete))));
}

function openModal(title, subtitle, content) {
  const modal = document.createElement('div');
  modal.className = 'modal-backdrop';
  modal.innerHTML = `<section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-header"><div><h2 id="modal-title">${escapeHtml(title)}</h2><p>${escapeHtml(subtitle)}</p></div><button class="modal-close" aria-label="Close">×</button></div><div id="modal-content">${content}</div></section>`;
  document.body.append(modal);
  modal.querySelector('.modal-close').addEventListener('click', () => modal.remove());
  modal.addEventListener('click', (event) => { if (event.target === modal) modal.remove(); });
  return modal;
}

function openQuizForm(quiz = null) {
  const modal = openModal(quiz ? 'Edit assessment settings' : 'Create an assessment', quiz ? 'Update your assessment details.' : 'Choose the basics now—you can add questions next.', `
    <form id="quiz-form">
      <div class="field"><label for="quiz-title">Title</label><input id="quiz-title" name="title" maxlength="180" required value="${escapeHtml(quiz?.title || '')}" placeholder="e.g. Biology midterm practice"></div>
      <div class="field"><label for="quiz-description">Description</label><textarea id="quiz-description" name="description" placeholder="What should students know before starting?">${escapeHtml(quiz?.description || '')}</textarea></div>
      <div class="form-grid">
        <div class="field"><label for="quiz-kind">Assessment type</label><select id="quiz-kind" name="kind"><option value="exam" ${quiz?.kind === 'exam' ? 'selected' : ''}>Mock exam</option><option value="quiz" ${quiz?.kind === 'quiz' ? 'selected' : ''}>Practice quiz</option><option value="practice" ${quiz?.kind === 'practice' ? 'selected' : ''}>Practice questions</option></select></div>
        <div class="field"><label for="quiz-category">Exam category</label><select id="quiz-category" name="exam_category">${categoryOptions(quiz?.exam_category || 'general')}</select></div>
        <div class="field"><label for="quiz-duration">Duration (minutes)</label><input id="quiz-duration" name="duration_minutes" type="number" min="1" max="600" value="${quiz?.duration_minutes || 30}" required></div>
        <div class="field"><label for="quiz-pass">Passing score (%)</label><input id="quiz-pass" name="passing_score" type="number" min="0" max="100" step="1" value="${quiz?.passing_score ?? 60}" required></div>
        <div class="field"><label for="quiz-attempts">Attempt limit</label><input id="quiz-attempts" name="attempt_limit" type="number" min="1" max="100" value="${quiz?.attempt_limit || 1}" required></div>
      </div>
      <label class="check-field"><input name="shuffle_questions" type="checkbox" ${quiz?.shuffle_questions ? 'checked' : ''}> Shuffle question order</label>
      <label class="check-field"><input name="shuffle_options" type="checkbox" ${quiz?.shuffle_options ? 'checked' : ''}> Shuffle answer options</label>
      <div class="form-actions"><button type="button" class="button button-quiet" data-close>Cancel</button><button type="submit" class="button">${quiz ? 'Save changes' : 'Create assessment'}</button></div>
    </form>`);
  modal.querySelector('[data-close]').addEventListener('click', () => modal.remove());
  modal.querySelector('#quiz-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(form, true);
    const formData = new FormData(form);
    const body = Object.fromEntries(formData);
    body.duration_minutes = Number(body.duration_minutes);
    body.passing_score = Number(body.passing_score);
    body.attempt_limit = Number(body.attempt_limit);
    body.shuffle_questions = formData.has('shuffle_questions');
    body.shuffle_options = formData.has('shuffle_options');
    try {
      await api(quiz ? `/quizzes/${quiz.id}` : '/quizzes', { method: quiz ? 'PUT' : 'POST', body: JSON.stringify(body) });
      modal.remove();
      await renderAdmin();
      if (!quiz) showNotice('Assessment created. Add questions before you publish it.', true);
    } catch (error) {
      setBusy(form, false);
      modal.querySelector('#modal-content').prepend(Object.assign(document.createElement('div'), { className: 'notice', textContent: error.message }));
    }
  });
}

async function editQuiz(id) {
  try {
    const { quiz } = await api(`/quizzes/${id}`);
    openQuizForm(quiz);
  } catch (error) { showNotice(error.message); }
}

async function togglePublish(id, published) {
  try {
    const { quiz } = await api(`/quizzes/${id}`);
    if (published && !quiz.question_count) {
      showNotice('Add at least one question before publishing.');
      return;
    }
    await api(`/quizzes/${id}`, { method: 'PUT', body: JSON.stringify({ published }) });
    await renderAdmin();
    showNotice(published ? 'Assessment published.' : 'Assessment unpublished.', true);
  } catch (error) { showNotice(error.message); }
}

async function deleteQuiz(id) {
  if (!window.confirm('Delete this assessment? This cannot be undone.')) return;
  try {
    await api(`/quizzes/${id}`, { method: 'DELETE' });
    await renderAdmin();
    showNotice('Assessment deleted.', true);
  } catch (error) { showNotice(error.message); }
}

async function manageQuestions(id) {
  try {
    const { quiz } = await api(`/quizzes/${id}`);
    const modal = openModal(`Questions · ${quiz.title}`, 'Add single-answer multiple choice or true/false questions.', '<div id="question-modal-content"></div>');
    renderQuestionManager(modal, quiz);
  } catch (error) { showNotice(error.message); }
}

function renderQuestionManager(modal, quiz) {
  const target = modal.querySelector('#question-modal-content');
  target.innerHTML = `${quiz.questions.length ? `<div class="admin-list" style="margin-bottom:20px">${quiz.questions.map((question, index) => `<article class="question-editor"><div style="display:flex;justify-content:space-between;gap:12px"><h3>${index + 1}. ${escapeHtml(question.text)}</h3><button class="button button-danger button-small" data-remove="${question.id}">Remove</button></div><p class="field-hint">${question.points} point${question.points === 1 ? '' : 's'} · Correct: ${escapeHtml(question.options.find((option) => option.is_correct)?.text || '')}</p></article>`).join('')}</div>` : '<div class="empty-state" style="padding:22px;margin-bottom:17px"><h3>No questions yet</h3><p>Add your first one below.</p></div>'}
    <form id="question-form">
      <div class="field"><label for="question-text">Question</label><textarea id="question-text" name="text" required placeholder="Write the question…"></textarea></div>
      <div class="form-grid"><div class="field"><label for="question-kind">Question type</label><select id="question-kind" name="kind"><option value="single">Multiple choice</option><option value="true_false">True / False</option></select></div><div class="field"><label for="question-points">Points</label><input id="question-points" name="points" type="number" min="0.1" max="1000" step="0.1" value="1" required></div></div>
      <div id="options-fields"></div>
      <div class="field"><label for="question-explanation">Explanation (optional)</label><textarea id="question-explanation" name="explanation" placeholder="Shown to students after they finish a practice quiz."></textarea></div>
      <div class="form-actions"><button class="button" type="submit">Add question</button></div>
    </form>`;
  const renderOptions = () => {
    const kind = target.querySelector('#question-kind').value;
    const options = kind === 'true_false' ? ['True', 'False'] : ['', '', '', ''];
    target.querySelector('#options-fields').innerHTML = `<div class="field"><label>Answer options <span class="field-hint">· Select the correct answer</span></label>${options.map((option, index) => `<div class="option-row"><input type="text" aria-label="Option ${index + 1}" value="${option}" ${kind === 'true_false' ? 'readonly' : ''} placeholder="Option ${index + 1}" ${kind === 'single' ? 'required' : ''}><label><input type="radio" name="correct-option" value="${index}" ${index === 0 ? 'checked' : ''}> Correct</label></div>`).join('')}</div>`;
  };
  renderOptions();
  target.querySelector('#question-kind').addEventListener('change', renderOptions);
  target.querySelector('#question-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(form, true);
    const kind = form.elements.kind.value;
    const textOptions = [...target.querySelectorAll('.option-row input[type="text"]')];
    const correct = Number(target.querySelector('input[name="correct-option"]:checked')?.value);
    const body = {
      text: form.elements.text.value,
      kind,
      points: Number(form.elements.points.value),
      explanation: form.elements.explanation.value,
      options: textOptions.map((input, index) => ({ text: input.value, is_correct: index === correct })),
    };
    if (kind === 'true_false') body.correct_answer = correct === 0;
    try {
      await api(`/quizzes/${quiz.id}/questions`, { method: 'POST', body: JSON.stringify(body) });
      const updated = await api(`/quizzes/${quiz.id}`);
      renderQuestionManager(modal, updated.quiz);
    } catch (error) {
      setBusy(form, false);
      target.prepend(Object.assign(document.createElement('div'), { className: 'notice', textContent: error.message }));
    }
  });
  target.querySelectorAll('[data-remove]').forEach((button) => button.addEventListener('click', async () => {
    if (!window.confirm('Remove this question?')) return;
    try {
      await api(`/quizzes/${quiz.id}/questions/${button.dataset.remove}`, { method: 'DELETE' });
      const updated = await api(`/quizzes/${quiz.id}`);
      renderQuestionManager(modal, updated.quiz);
    } catch (error) { showNotice(error.message); }
  }));
}

async function renderReports() {
  try {
    const { reports } = await api('/admin/analytics');
    const target = document.querySelector('#admin-content');
    document.querySelectorAll('.tabs .tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.adminTab === 'reports'));
    const rows = reports.flatMap((report) => report.attempts.map((attempt) => ({ title: report.quiz.title, ...attempt })));
    target.innerHTML = `<div class="page-heading"><div><h2 style="font-size:20px;margin-bottom:5px">Assessment results</h2><p>${rows.length} submitted attempt${rows.length === 1 ? '' : 's'} across ${reports.length} assessment${reports.length === 1 ? '' : 's'}.</p></div><button id="export-results" class="button button-quiet">Export CSV</button></div>
      ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Assessment</th><th>Student</th><th>Email</th><th>Score</th><th>Submitted</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${escapeHtml(row.title)}</td><td>${escapeHtml(row.student)}</td><td>${escapeHtml(row.email)}</td><td>${row.score}/${row.max_score}</td><td>${formatDate(row.submitted_at)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="empty-state"><h3>No submissions yet</h3><p>Student attempts will appear here after submission.</p></div>'}`;
    document.querySelector('#export-results').addEventListener('click', () => exportCsv(rows));
  } catch (error) { showNotice(error.message); }
}

function exportCsv(rows) {
  const quote = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const csv = [['Assessment', 'Student', 'Email', 'Score', 'Max score', 'Submitted'], ...rows.map((row) => [row.title, row.student, row.email, row.score, row.max_score, row.submitted_at])]
    .map((row) => row.map(quote).join(',')).join('\r\n');
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  link.download = 'quizdesk-results.csv';
  link.click();
  URL.revokeObjectURL(link.href);
}

function formatDate(value) {
  if (!value) return '—';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

document.querySelector('#logout-button').addEventListener('click', async () => {
  try {
    await api('/auth/logout', { method: 'POST', body: '{}' });
    currentUser = null;
    await loadMe();
    renderAuth();
  } catch (error) { showNotice(error.message); }
});

window.addEventListener('beforeunload', () => clearInterval(timerHandle));

(async function start() {
  try {
    await loadMe();
    if (currentUser) await renderDashboard();
    else renderAuth();
  } catch (error) {
    app.innerHTML = `<div class="empty-state"><h3>QuizDesk couldn't start</h3><p>${escapeHtml(error.message)}</p></div>`;
  }
})();
