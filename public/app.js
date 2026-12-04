// Scholarship Sync - client script (talks to the Express API in server.js)
'use strict';

/* =====================================================
   1. HELPERS & CONSTANTS
   ===================================================== */
function $(selector, root = document) { return root.querySelector(selector); }
function $$(selector, root = document) { return Array.from(root.querySelectorAll(selector)); }

const IS_ADMIN_ROUTE = /^\/(portal-admin|admin-login)\/?$/i.test(location.pathname);
const COLORS = {
  teal: '#22a098', blue: '#1859a6', mint: '#6ae0bd',
  navy: '#1e2649', red: '#b4434e', amber: '#e0a43a', gray: '#809fbd'
};

// Escape text before putting it inside HTML, so user input can never run as code
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function fmtDate(iso) {
  return new Date(iso).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
}
function peso(n) { return '₱' + Number(n).toLocaleString('en-PH'); }

// Call the server. Supports JSON objects and FormData (for multipart file uploads).
async function api(method, url, body) {
  const options = { method, headers: {} };
  if (body instanceof FormData) {
    options.body = body;
  } else if (body !== undefined && body !== null) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(url, options);
  let data = {};
  try { data = await response.json(); } catch (e) { /* no JSON body */ }
  if (!response.ok) {
    if (response.status === 413) {
      throw new Error(data.error || 'Uploaded files are too large together (max ~4 MB total). Please try smaller images or PDFs.');
    }
    throw new Error(data.error || 'Something went wrong. Please try again.');
  }
  return data;
}

// Build a "a=1&b=2" query string, leaving out empty values
function toQuery(object) {
  const params = new URLSearchParams();
  for (const key in object) {
    if (object[key]) params.set(key, object[key]);
  }
  return params.toString();
}

// Everything the page needs to remember
const state = {
  user: null,          // logged-in user
  options: null,       // lists from the server (courses, documents...)
  role: IS_ADMIN_ROUTE ? 'admin' : 'student',
  scholarships: [],    // last loaded list
  selectedId: null,    // scholarship selected on the Scholarships page
  applyId: sessionStorage.getItem('applyId') || '', // scholarship chosen for the Apply page
  files: {},           // File objects the student picked, by document key
  mine: [],            // the student's own applications
  prefilled: false,    // have we filled the apply form with profile data yet?
  dashPage: 1,
  dashOpen: null,      // id of the application whose documents panel is open
  dashData: null,
  setupId: 'new',      // scholarship being edited on the setup page
  auditPage: 1
};

/* ---------- Toast, Dialog & Document Viewer ---------- */
let toastTimer;
let resendTimer;
let mapTimer;
let equityChart;

function toast(message) {
  const box = $('#toast');
  box.textContent = message;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.hidden = true; }, 3200);
}

function openDialog(html) {
  clearInterval(resendTimer);
  $('#dialog').innerHTML = html;
  $('#overlay').hidden = false;
}

function closeDialog() {
  clearInterval(resendTimer);
  $('#overlay').hidden = true;
}

function openDocViewer({ id, key, label, filename }) {
  const url = `/api/files/${encodeURIComponent(id)}/${encodeURIComponent(key)}`;
  $('#doc-viewer-title').textContent = label || 'Document Preview';
  $('#doc-viewer-filename').textContent = filename || '';
  $('#doc-viewer-newtab').href = url;
  const body = $('#doc-viewer-body');
  const isPdf = /\.pdf$/i.test(filename || '');
  if (isPdf) {
    body.innerHTML = `<iframe src="${esc(url)}" title="${esc(label || 'Document preview')}"></iframe>`;
  } else {
    body.innerHTML = `<img src="${esc(url)}" alt="${esc(label || 'Document preview')}">`;
  }
  $('#doc-viewer-overlay').hidden = false;
}

function closeDocViewer() {
  $('#doc-viewer-overlay').hidden = true;
  $('#doc-viewer-body').innerHTML = '';
}

$('#doc-viewer-close').addEventListener('click', closeDocViewer);
$('#doc-viewer-overlay').addEventListener('click', (e) => {
  if (e.target.id === 'doc-viewer-overlay') closeDocViewer();
});

// Coloured label for a status
const PILL_CLASS = {
  Submitted: 'pill-blue', 'Under review': 'pill-amber', Approved: 'pill-green', Declined: 'pill-red',
  Pending: 'pill-amber', Verified: 'pill-green', Rejected: 'pill-red'
};
function pill(status) { return `<span class="pill ${PILL_CLASS[status] || 'pill-gray'}">${esc(status)}</span>`; }
function docName(key) { return state.options.docs[key] || key; }

// Fill every <select data-options="courses"> with the list from the server
function fillSelects() {
  $$('select[data-options]').forEach(select => {
    const list = state.options[select.dataset.options] || [];
    const placeholder = select.dataset.placeholder || 'Select';
    select.innerHTML = `<option value="">${esc(placeholder)}</option>` + list.map(item => `<option>${esc(item)}</option>`).join('');
    select.classList.add('empty');
  });
}

// Grey text while the placeholder option is selected
document.addEventListener('change', (e) => {
  if (e.target.matches('select.input')) e.target.classList.toggle('empty', !e.target.value);
});

// Automatically resize/compress large JPG/PNG photos so multi-file submissions stay fast and under Vercel's 4.5 MB limit
function compressImageIfNeeded(file) {
  if (!/\.(jpe?g|png)$/i.test(file.name) || file.size <= 450 * 1024) return Promise.resolve(file);
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      canvas.toBlob((blob) => {
        if (!blob || blob.size >= file.size) return resolve(file);
        const baseName = file.name.replace(/\.[^.]+$/, '');
        resolve(new File([blob], baseName + '.jpg', { type: 'image/jpeg' }));
      }, 'image/jpeg', 0.82);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(file);
    };
    img.src = url;
  });
}

// Open the file picker and check type and size
function pickFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.jpg,.jpeg,.png,.pdf';
    input.onchange = async () => {
      const rawFile = input.files[0];
      if (!rawFile) return resolve(null);
      if (!/\.(jpe?g|png|pdf)$/i.test(rawFile.name)) { toast('Only JPG, PNG or PDF files are allowed.'); return resolve(null); }
      const file = await compressImageIfNeeded(rawFile);
      if (file.size > 5 * 1024 * 1024) { toast('That file is larger than 5 MB.'); return resolve(null); }
      resolve(file);
    };
    input.click();
  });
}

/* =====================================================
   2. LOGIN / SIGN UP / LOGOUT
   ===================================================== */
function showForm(which) {
  $('#login-form').hidden = which !== 'login';
  $('#signup-form').hidden = which !== 'signup';
}

function setRole(role) {
  state.role = role;
  const isAdmin = role === 'admin';
  const kicker = $('#login-kicker');
  if (kicker) kicker.textContent = isAdmin ? 'ADMINISTRATOR PORTAL' : 'STUDENT PORTAL';
  $('#login-title').textContent = isAdmin ? 'Admin sign in' : 'Welcome back';
  $('#login-sub').textContent = isAdmin
    ? 'Log in to review applications and manage scholarships.'
    : 'Log in to explore scholarships and track your applications.';
  $('#to-signup').hidden = isAdmin; // admins cannot self-register
  const forgotBtn = $('.forgot', $('#login-form'));
  if (forgotBtn) forgotBtn.hidden = isAdmin;
  $('#login-form .error').textContent = '';
  showForm('login');
}

function resetAuthView() {
  $('#app').hidden = true;
  $('#auth').hidden = false;
  $('#menu').hidden = true;
  history.replaceState(null, '', location.pathname);
  setRole(IS_ADMIN_ROUTE ? 'admin' : 'student');
}

const loginForm = $('#login-form');
loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const error = $('.error', form);
  const btn = $('#login-submit');
  if (!form.email.value.trim() || !form.password.value) {
    error.textContent = 'Enter your e-mail and password.';
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Logging in...';
  try {
    const endpoint = IS_ADMIN_ROUTE ? '/api/auth/admin/login' : '/api/auth/login';
    const result = await api('POST', endpoint, {
      email: form.email.value,
      password: form.password.value
    });
    form.reset();
    error.textContent = '';
    enterApp(result.user);
  } catch (err) {
    error.textContent = err.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Log in';
  }
});

$('#signup-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const error = $('.error', form);
  const body = {
    name: form.name.value, course: form.course.value, year: form.year.value,
    school: form.school.value, email: form.email.value, password: form.password.value
  };
  if (Object.values(body).some(value => !value.trim())) { error.textContent = 'Please fill in every field.'; return; }
  if (!form.consent.checked) { error.textContent = 'Please accept the Terms and Data Privacy consent to create an account.'; return; }
  try {
    const result = await api('POST', '/api/auth/signup', { ...body, consent: true });
    form.reset();
    error.textContent = '';
    enterApp(result.user);
  } catch (err) {
    error.textContent = err.message;
  }
});

// Show the app after logging in
function enterApp(user) {
  state.user = user;
  state.prefilled = false;
  state.files = {};
  if (user.role !== 'student') state.applyId = '';
  $('#auth').hidden = true;
  $('#app').hidden = false;

  const roleName = user.role === 'admin' ? 'Administrator' : 'Student';
  $('#avatar').textContent = user.name.trim().charAt(0).toUpperCase();
  $('#who-name').textContent = user.name;
  $('#who-role').textContent = roleName;
  $('#menu-role').textContent = roleName;
  const menuFaq = $('#menu-faq');
  if (menuFaq) menuFaq.hidden = user.role === 'admin';

  // Menu links depend on the role
  $('#nav').innerHTML = NAV[user.role].map(([view, label]) => `<a href="#${view}" data-nav="${view}"><span>${esc(label)}</span></a>`).join('');
  $('#page-foot').className = 'page-foot' + (user.role === 'admin' ? ' narrow' : '');
  $('#page-foot').textContent = 'Scholarship Sync / ' + (user.role === 'admin' ? 'Admin workspace' : 'Student workspace');
  route();
}

async function logout() {
  try { await api('POST', '/api/auth/logout'); } catch (e) { /* ignore */ }
  state.user = null;
  state.applyId = '';
  sessionStorage.removeItem('applyId');
  closeDocViewer();
  resetAuthView();
}

/* =====================================================
   3. PAGE ROUTER (the part after # in the address)
   ===================================================== */
const NAV = {
  student: [['scholarships', 'Scholarships'], ['track', 'Track application']],
  admin: [['dashboard', 'Dashboard'], ['setup', 'Scholarship setup'], ['analytics', 'Analytics'], ['equity', 'Equity report'], ['audit', 'Audit log']]
};
// What to run when each page opens
const PAGE_LOADERS = {
  scholarships: loadScholarships, apply: loadApplyPage, track: loadTrackPage,
  dashboard: loadDashboard, setup: loadSetupPage, analytics: loadAnalytics, equity: loadEquity, audit: loadAudit
};

function route() {
  if (!state.user) return;
  const allowed = state.user.role === 'student'
    ? ['scholarships', 'apply', 'track']
    : NAV[state.user.role].map(item => item[0]);
  let view = location.hash.slice(1);
  if (!allowed.includes(view)) {          // unknown page or wrong role -> go to the first page
    view = allowed[0];
    history.replaceState(null, '', '#' + view);
  }
  $$('.page').forEach(page => { page.hidden = page.dataset.view !== view; });
  const activeNav = view === 'apply' ? 'scholarships' : view;
  $$('#nav a').forEach(link => {
    if (link.dataset.nav === activeNav) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
  PAGE_LOADERS[view]().catch(err => toast(err.message));
}
window.addEventListener('hashchange', route);

/* =====================================================
   4. STUDENT: SCHOLARSHIPS PAGE
   ===================================================== */
async function loadScholarships() {
  const query = toQuery({
    q: $('#f-search').value.trim(), course: $('#f-course').value, year: $('#f-year').value,
    location: $('#f-location').value, deadline: $('#f-deadline').value
  });
  const result = await api('GET', '/api/scholarships?' + query);
  state.scholarships = result.scholarships;
  if (!state.scholarships.some(s => s.id === state.selectedId)) {
    state.selectedId = state.scholarships.length ? state.scholarships[0].id : null;
  }
  renderScholarshipList();
  renderScholarshipDetail();
}

function whenText(s) {
  if (s.closedEarly) return 'Closed early';
  if (s.closed) return 'Closed';
  return s.daysLeft <= 1 ? 'Last day' : s.daysLeft + ' days left';
}

function eligibilityCheck(s) {
  const u = state.user;
  if (!u || u.role !== 'student') return { ok: true, reason: '' };
  const badCourse = s.courses.length && u.course && !s.courses.includes(u.course);
  const badYear = s.years.length && u.year && !s.years.includes(u.year);
  if (!badCourse && !badYear) return { ok: true, reason: '' };
  const parts = [];
  if (badCourse) parts.push(`course (${u.course})`);
  if (badYear) parts.push(`year level (${u.year})`);
  return { ok: false, reason: `Your profile ${parts.join(' and ')} does not match this scholarship's criteria.` };
}

function renderScholarshipList() {
  const list = state.scholarships;
  $('#sch-count').textContent = list.length + ' scholarship' + (list.length === 1 ? '' : 's') + ' found';
  if (list.length === 0) {
    $('#sch-list').innerHTML = '<div class="empty-state">No scholarships match your filters.</div>';
    return;
  }
  $('#sch-list').innerHTML = list.map(s => {
    const isFull = s.slots != null && s.slotsLeft <= 0;
    let label = '<span class="pill pill-green">Open</span>';
    if (s.closed) label = `<span class="pill pill-gray">${s.closedEarly ? 'Closed early' : 'Closed'}</span>`;
    else if (isFull) label = '<span class="pill pill-gray">Full</span>';
    else if (s.daysLeft <= 30) label = '<span class="pill pill-amber">Closing soon</span>';
    const elig = eligibilityCheck(s);
    const eligTag = !s.closed && !isFull && !elig.ok ? ' <span class="pill pill-red">Not eligible</span>' : '';
    return `<button type="button" class="sch" data-id="${esc(s.id)}" aria-pressed="${s.id === state.selectedId}">
      ${label}${eligTag}
      <h3>${esc(s.name)}</h3>
      <p>${esc(s.sponsor)} · ${esc(s.location)}</p>
      <div class="when"><span>Deadline ${esc(fmtDate(s.deadline))}</span><b>${esc(whenText(s))}</b></div>
    </button>`;
  }).join('');
}

// Names of the enabled scoring criteria with their share of the total (in %)
function criteriaShares(s) {
  const enabled = s.criteria.filter(c => c.enabled && c.weight > 0);
  const total = enabled.reduce((sum, c) => sum + c.weight, 0) || 1;
  return enabled.map(c => ({
    label: state.options.criteria.find(def => def.key === c.key).label,
    percent: Math.round((c.weight / total) * 100)
  }));
}

function renderScholarshipDetail() {
  const s = state.scholarships.find(item => item.id === state.selectedId);
  if (!s) {
    $('#detail').innerHTML = '<p class="muted">Select a scholarship to view its requirements and scoring.</p>';
    return;
  }
  const priorityNotes = [['pwd', 'PWD'], ['firstgen', 'first-generation']]
    .map(([group, name]) => `<li>${esc(docName(state.options.priorityDocs[group]))} (if you claim ${name} priority)</li>`).join('');
  const scoring = criteriaShares(s).map(c =>
    `<div class="score-row"><span>${esc(c.label)}</span><div class="bar"><i class="blue" style="width:${c.percent}%"></i></div><b>${c.percent}%</b></div>`).join('');
  const elig = eligibilityCheck(s);
  const isFull = s.slots != null && s.slotsLeft <= 0;
  const canApply = !s.closed && !isFull && elig.ok;
  const slotsText = s.slots == null ? 'Unlimited' : `${s.slotsLeft} of ${s.slots} left`;
  const statusPill = s.closed
    ? `<span class="pill pill-gray">${s.closedEarly ? 'Closed early' : 'Closed'}</span>`
    : isFull
      ? '<span class="pill pill-gray">Full</span>'
      : '<span class="pill pill-green">Open</span>';
  const ctaNote = s.closed
    ? (s.closedEarly ? 'This scholarship was closed early by the office.' : 'This scholarship is closed.')
    : isFull
      ? 'All available slots for this scholarship are filled.'
      : !elig.ok
        ? 'Your profile does not match this scholarship\'s course or year requirements.'
        : whenText(s) + ' before the deadline.';

  $('#detail').innerHTML = `
    <div class="detail-head">
      <div><h2>${esc(s.name)}</h2><p class="muted">${esc(s.sponsor)} · ${esc(s.location)}</p></div>
      ${statusPill}
    </div>
    <dl class="facts facts-4">
      <div><dt>Courses</dt><dd>${esc(s.courses.length ? s.courses.join(', ') : 'All courses')}</dd></div>
      <div><dt>Year levels</dt><dd>${esc(s.years.length ? s.years.join(', ') : 'All years')}</dd></div>
      <div><dt>Deadline</dt><dd>${esc(fmtDate(s.deadline))}</dd></div>
      <div><dt>Slots</dt><dd>${esc(slotsText)}</dd></div>
    </dl>
    ${!s.closed && !isFull && !elig.ok ? `<p class="banner bad" style="margin:0 0 16px">${esc(elig.reason)}</p>` : ''}
    <p>${esc(s.description || 'No description provided.')}</p><br>
    <h3>Requirements</h3>
    <ul class="bullets">${s.docs.map(k => `<li>${esc(docName(k))}</li>`).join('')}${priorityNotes}<li>Essay: why you need this scholarship</li></ul><br>
    <h3>How applications are scored</h3>${scoring}
    <p class="note">Points tied to a document only count after an admin verifies that document.</p>
    <div class="detail-cta">
      <p class="muted small">${esc(ctaNote)}</p>
      <button type="button" class="btn btn-primary" data-action="apply-this" ${canApply ? '' : 'disabled'}>Apply now</button>
    </div>`;
}

// Click a scholarship card to select it
$('#sch-list').addEventListener('click', (e) => {
  const card = e.target.closest('.sch');
  if (!card) return;
  state.selectedId = card.dataset.id;
  renderScholarshipList();
  renderScholarshipDetail();
  if (window.innerWidth <= 820) $('#detail').scrollIntoView({ behavior: 'smooth' });
});
// Reload the list whenever a filter changes
['f-course', 'f-year', 'f-location', 'f-deadline'].forEach(id => {
  $('#' + id).addEventListener('change', () => loadScholarships().catch(err => toast(err.message)));
});
$('#f-search').addEventListener('input', () => loadScholarships().catch(err => toast(err.message)));

/* =====================================================
   5. STUDENT: APPLY PAGE (multipart/form-data)
   ===================================================== */
const applyForm = $('#apply-form');
const PRIORITY_GROUPS = { pwd: 'PWD', firstgen: 'First-generation' };

function chosenScholarship() {
  return state.scholarships.find(s => s.id === state.applyId);
}
function ticked(groupName) { return applyForm[groupName].checked; }

// Documents the student must upload for the chosen scholarship
function neededDocs(scholarship) {
  if (!scholarship) return [];
  const keys = [...scholarship.docs];
  for (const group in PRIORITY_GROUPS) {
    const key = state.options.priorityDocs[group];
    if (ticked(group) && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

function updateSchoolMap(schoolName) {
  const box = $('#a-map');
  if (!box) return;
  const q = String(schoolName || '').trim();
  if (q.length < 3) {
    box.innerHTML = '<p class="muted small">Type your school name to see it on the map.</p>';
    return;
  }
  const src = `https://www.google.com/maps?q=${encodeURIComponent(q + ', Batangas, Philippines')}&output=embed`;
  box.innerHTML = `<iframe class="map-frame" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="${esc(src)}" title="Google Maps preview for ${esc(q)}"></iframe>`;
}

async function loadApplyPage() {
  const scholarshipResult = await api('GET', '/api/scholarships');
  const mineResult = await api('GET', '/api/applications/mine');
  state.scholarships = scholarshipResult.scholarships;
  state.mine = mineResult.applications;

  const s = chosenScholarship();
  if (!s) {
    state.applyId = '';
    sessionStorage.removeItem('applyId');
    toast('Choose a scholarship first.');
    location.hash = '#scholarships';
    return;
  }
  $('#a-scholarship-name').textContent = s.name;
  $('#a-scholarship-meta').textContent = `${s.sponsor} · Deadline ${fmtDate(s.deadline)}`;

  // Fill the form from the student's profile (only once)
  if (!state.prefilled) {
    const u = state.user;
    applyForm.name.value = u.name;
    applyForm.email.value = u.email;
    applyForm.school.value = u.school;
    applyForm.course.value = u.course;
    applyForm.year.value = u.year;
    state.prefilled = true;
  }
  $$('select', applyForm).forEach(sel => sel.classList.toggle('empty', !sel.value));
  updateSchoolMap(applyForm.school.value);
  refreshApplyPage();
}

function resetApplicationInputs() {
  const u = state.user || {};

  applyForm.reset();
  state.files = {};

  applyForm.name.value = u.name || '';
  applyForm.email.value = u.email || '';
  applyForm.school.value = u.school || '';
  applyForm.schoolType.value = '';
  applyForm.course.value = u.course || '';
  applyForm.year.value = u.year || '';
  applyForm.gwa.value = '';
  applyForm.income.value = '';
  applyForm.size.value = '';
  applyForm.essay.value = '';

  $$('select', applyForm).forEach(s => s.classList.toggle('empty', !s.value));
  updateSchoolMap(applyForm.school.value);
}

// Redraw the checklist, scoring, upload boxes and progress bar
function refreshApplyPage() {
  const s = chosenScholarship();
  state.applyId = s ? s.id : '';

  $('#a-reqs').innerHTML = s
    ? neededDocs(s).map(k => `<li>${esc(docName(k))}</li>`).join('') + '<li>Essay</li>'
    : '<li>Choose a scholarship to see its checklist.</li>';

  $('#a-scoring').innerHTML = s
    ? criteriaShares(s).map(c => `<div class="score-row"><span>${esc(c.label)}</span><b>${c.percent}%</b></div>`).join('')
    : '<p>Choose a scholarship to see how it is scored.</p>';

  // Upload boxes (forget files that are no longer needed)
  const keys = neededDocs(s);
  for (const key in state.files) {
    if (!keys.includes(key)) delete state.files[key];
  }
  $('#a-docs').innerHTML = keys.length ? keys.map(k => {
    const file = state.files[k];
    return `<div class="upload ${file ? 'done' : ''}">
      <div><strong>${esc(docName(k))}</strong><small>${file ? esc(file.name) : 'No file chosen'}</small></div>
      <button type="button" class="btn btn-outline" data-upload="${esc(k)}">${file ? 'Replace' : 'Upload'}</button>
    </div>`;
  }).join('') : '<p class="muted small">Choose a scholarship to see the documents you need to upload.</p>';

  updateProgress();
}

// Which required things are done? Returns a list of [name, isDone]
function checkList() {
  const f = applyForm;
  const gwa = parseFloat(f.gwa.value);
  const income = parseFloat(f.income.value);
  const size = parseFloat(f.size.value);
  const list = [
    ['Scholarship', !!chosenScholarship()],
    ['Full name', f.name.value.trim().length >= 2],
    ['Email', /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.value.trim())],
    ['School', f.school.value.trim() !== ''],
    ['School type', f.schoolType.value !== ''],
    ['Course', f.course.value !== ''],
    ['Year level', f.year.value !== ''],
    ['GWA', gwa >= 1 && gwa <= 5],
    ['Household income', income >= 0],
    ['Household size', Number.isInteger(size) && size >= 1 && size <= 30]
  ];
  neededDocs(chosenScholarship()).forEach(k => list.push([docName(k), !!state.files[k]]));
  list.push(['Essay (20+ characters)', f.essay.value.trim().length >= 20]);
  return list;
}

// A reason the student cannot apply, or '' if they can
function blockReason() {
  const s = chosenScholarship();
  if (state.mine.some(a => a.status === 'Approved')) return 'You already have an approved scholarship, so you cannot apply again.';
  if (s && s.closed) return 'This scholarship is already closed.';
  if (s && s.slots != null && s.slotsLeft <= 0) return 'All slots for this scholarship are already filled.';
  if (s && state.mine.some(a => a.scholarshipId === s.id)) return 'You already applied to this scholarship. Use Track application to follow it.';
  if (s && s.courses.length && applyForm.course.value && !s.courses.includes(applyForm.course.value)) return 'Your course is not eligible for this scholarship.';
  if (s && s.years.length && applyForm.year.value && !s.years.includes(applyForm.year.value)) return 'Your year level is not eligible for this scholarship.';
  return '';
}

function updateProgress() {
  const list = checkList();
  const done = list.filter(item => item[1]).length;
  const percent = Math.round((done / list.length) * 100);
  $('#pct').textContent = percent + '%';
  $('#pct-bar').style.width = percent + '%';
  $('#essay-count').textContent = applyForm.essay.value.length + ' characters';

  const missing = list.filter(item => !item[1]).map(item => item[0]);
  const block = blockReason();
  const s = chosenScholarship();
  $('#apply-banner').classList.toggle('bad', block !== '');
  $('#apply-banner').textContent = block || (s ? 'Applying to ' + s.name + '. Deadline ' + fmtDate(s.deadline) + '.' : 'Choose a scholarship to begin.');
  if (block) $('#missing').textContent = '';
  else if (missing.length) $('#missing').textContent = 'Still needed: ' + missing.slice(0, 3).join(', ') + (missing.length > 3 ? ' and ' + (missing.length - 3) + ' more.' : '.');
  else $('#missing').textContent = 'Everything is ready to submit.';
  $('#submit-app').disabled = missing.length > 0 || block !== '';
}

applyForm.addEventListener('input', (e) => {
  if (e.target.type === 'checkbox') {
    refreshApplyPage(); // priority boxes change the needed documents
  } else {
    updateProgress();
    if (e.target.id === 'a-school') {
      clearTimeout(mapTimer);
      mapTimer = setTimeout(() => updateSchoolMap(e.target.value), 500);
    }
  }
});
applyForm.addEventListener('change', (e) => { if (e.target.tagName === 'SELECT') updateProgress(); });

// Upload / Replace buttons
$('#a-docs').addEventListener('click', async (e) => {
  const button = e.target.closest('[data-upload]');
  if (!button) return;
  const file = await pickFile();
  if (!file) return;
  state.files[button.dataset.upload] = file;
  refreshApplyPage();
});

applyForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = $('#submit-app');
  if (button.disabled) return;
  button.disabled = true;
  button.textContent = 'Submitting...';
  try {
    const fd = new FormData();
    fd.append('scholarshipId', state.applyId);
    fd.append('essay', applyForm.essay.value);
    ['name', 'email', 'school', 'schoolType', 'course', 'year', 'gwa', 'income', 'size'].forEach((field) => {
      fd.append(field, applyForm[field].value);
    });
    for (const group in PRIORITY_GROUPS) {
      fd.append(group, ticked(group) ? 'true' : 'false');
    }
    for (const key of neededDocs(chosenScholarship())) {
      fd.append(key, state.files[key]);
    }

    const result = await api('POST', '/api/applications', fd);
    resetApplicationInputs();
    state.prefilled = false;
    state.applyId = '';
    sessionStorage.removeItem('applyId');
    openDialog(`<h2>Application submitted</h2>
      <p>Keep this reference number. You need it to track your application.</p>
      <div class="ref-code">${esc(result.code)}</div>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" data-action="close-dialog">Close</button>
        <button type="button" class="btn btn-primary" data-action="track-now" data-code="${esc(result.code)}">Track application</button>
      </div>`);
    location.hash = '#scholarships';
  } catch (err) {
    toast(err.message);
  }
  button.textContent = 'Submit application';
  updateProgress();
});

/* =====================================================
   6. STUDENT: TRACK PAGE
   ===================================================== */
function showTrackPlaceholder() {
  $('#track-result').innerHTML = '<div class="hash">#</div><h2>No application checked yet</h2><p class="muted">Enter your application code to see its progress and document review.</p>';
}

async function renderMyApplications() {
  const box = $('#my-apps-list');
  if (!box) return;
  try {
    const res = await api('GET', '/api/applications/mine');
    state.mine = res.applications;
    if (!state.mine.length) {
      box.innerHTML = '<p class="muted small">You have not submitted any applications yet.</p>';
      return;
    }
    box.innerHTML = state.mine.map(a => `
      <button type="button" class="my-app-item" data-action="track-code" data-code="${esc(a.code)}">
        <span><strong>${esc(a.code)}</strong><small>${esc(a.scholarship)} · ${esc(fmtDate(a.createdAt))}</small></span>
        ${pill(a.status)}
      </button>`).join('');
  } catch (err) {
    box.innerHTML = `<p class="muted small">${esc(err.message)}</p>`;
  }
}

async function loadTrackPage() {
  if (!$('#track-result').innerHTML.trim()) showTrackPlaceholder();
  await renderMyApplications();
}

async function checkCode(code) {
  const error = $('#track-form .error');
  error.textContent = '';
  code = code.trim().toUpperCase();
  if (!code) { error.textContent = 'Enter your application code.'; return; }
  try {
    const a = await api('GET', '/api/track/' + encodeURIComponent(code));
    const inReview = a.status !== 'Submitted';
    const decided = a.status === 'Approved' || a.status === 'Declined';
    const message = {
      Submitted: 'Your application was received and is waiting for review.',
      'Under review': 'An admin is reviewing your documents and essay.',
      Approved: 'Congratulations! Your application was approved.',
      Declined: 'Your application was not selected this time.'
    }[a.status];

    const docRows = a.docs.map(d => {
      const reason = d.note ? `<br><small class="muted">Reason: ${esc(d.note)}</small>` : '';
      const view = d.hasFile
        ? `<button type="button" class="btn btn-outline" style="min-height:30px;padding:0 12px" data-action="view-doc" data-id="${esc(a.id)}" data-key="${esc(d.key)}" data-label="${esc(d.label)}" data-filename="${esc(d.filename || '')}">View</button>`
        : '';
      const reupload = d.canReupload
        ? `<button type="button" class="btn btn-outline" style="min-height:30px;padding:0 12px" data-action="reupload" data-id="${esc(a.id)}" data-key="${esc(d.key)}" data-code="${esc(a.code)}">Re-upload</button>`
        : '';
      return `<div class="doc-status"><span>${esc(d.label)}${reason}</span><span class="actions">${pill(d.status)}${view}${reupload}</span></div>`;
    }).join('');

    const withdrawBtn = a.canWithdraw
      ? `<div class="track-actions"><button type="button" class="btn decline" data-action="withdraw" data-id="${esc(a.id)}" data-code="${esc(a.code)}">Withdraw application</button></div>`
      : '';

    const rejectedCount = a.docs.filter(d => d.canReupload).length;
    const reuploadBanner = rejectedCount > 0
      ? `<p class="banner bad" style="margin:14px 0 0;text-align:left">Action needed: ${rejectedCount} document${rejectedCount === 1 ? ' needs' : 's need'} to be re-uploaded for re-evaluation. Click <strong>Re-upload</strong> below.</p>`
      : '';

    $('#track-result').innerHTML = `<div class="hash">#</div>
      <h2>${esc(a.code)}</h2>
      <p class="muted">${esc(a.scholarship)} · submitted ${esc(fmtDate(a.submittedAt))}</p>
      <ol class="steps">
        <li class="done"><span>1</span>Submitted</li>
        <li class="${inReview ? 'done' : ''}"><span>2</span>Under review</li>
        <li class="${decided ? 'done' : ''} ${a.status === 'Declined' ? 'declined' : ''}"><span>3</span>${decided ? esc(a.status) : 'Decision'}</li>
      </ol>
      <p>${esc(message)}</p>
      ${reuploadBanner}
      ${a.decisionNote ? `<p class="note" style="margin-top:14px;text-align:left">Note from the scholarship office: ${esc(a.decisionNote)}</p>` : ''}<br>
      <div class="doc-area"><h3>Document review</h3>${docRows}
        ${a.mine ? '' : '<p class="muted small" style="margin-top:12px">You are viewing status only. Details are private to the applicant.</p>'}
      </div>
      ${withdrawBtn}`;
  } catch (err) {
    error.textContent = err.message;
    showTrackPlaceholder();
  }
}

$('#track-form').addEventListener('submit', (e) => {
  e.preventDefault();
  checkCode($('#t-code').value);
});

/* =====================================================
   7. ADMIN: DASHBOARD
   ===================================================== */
async function loadDashboard() {
  const query = toQuery({ q: $('#d-search').value.trim(), status: $('#d-status').value, page: state.dashPage });
  const data = await api('GET', '/api/admin/applications?' + query);
  state.dashPage = data.page;
  state.dashData = data;

  const st = data.stats;
  $('#stats').innerHTML = [['Total applications', st.total], ['Submitted', st.submitted], ['Under review', st.review], ['Approved', st.approved]]
    .map(([label, number]) => `<div class="card stat"><span>${label}</span><strong>${number}</strong></div>`).join('');

  $('#rows').innerHTML = data.applications.length
    ? data.applications.map(applicationRow).join('')
    : '<tr><td colspan="8" class="muted">No applications found.</td></tr>';

  const from = data.total ? (data.page - 1) * data.pageSize + 1 : 0;
  $('#showing').textContent = `Showing ${from}–${Math.min(data.total, data.page * data.pageSize)} of ${data.total}`;
  let pageButtons = '';
  for (let p = 1; p <= data.pages; p++) {
    pageButtons += `<button type="button" data-page="${p}" ${p === data.page ? 'aria-current="true"' : ''}>${p}</button>`;
  }
  $('#pages').innerHTML = pageButtons;
}

function renderDocRow(a, d, decided) {
  const resubmittedTag = d.status === 'Pending' && d.rejections > 0
    ? ' · <strong>Re-submitted for re-evaluation</strong>'
    : '';
  return `<div class="review">
    <div>
      <strong>${esc(d.label)}</strong>
      <small>${d.hasFile ? esc(d.filename) : 'No file uploaded'}${resubmittedTag}${d.note ? ' · Reason: ' + esc(d.note) : ''}</small>
    </div>
    ${pill(d.status)}
    <div class="actions">
      ${d.hasFile ? `<button type="button" class="btn btn-outline" data-act="view-doc" data-id="${esc(a.id)}" data-key="${esc(d.key)}" data-filename="${esc(d.filename || '')}" data-label="${esc(d.label)}">View</button>` : ''}
      <button type="button" class="btn approve" data-act="doc" data-status="Verified" data-id="${esc(a.id)}" data-key="${esc(d.key)}">Verify</button>
      <button type="button" class="btn decline" data-act="doc" data-status="Rejected" data-id="${esc(a.id)}" data-key="${esc(d.key)}">Reject</button>
      ${!decided && d.status !== 'Pending' ? `<button type="button" class="btn btn-outline" data-act="doc" data-status="Pending" data-id="${esc(a.id)}" data-key="${esc(d.key)}">Reset</button>` : ''}
    </div>
  </div>`;
}

// One table row (plus an extra row with documents when it is open)
function applicationRow(a) {
  const isOpen = state.dashOpen === a.id;
  const groups = a.groups.map(g => PRIORITY_GROUPS[g] || g).join(', ') || 'none';
  const flags = a.flags || [];
  const flagBadge = flags.length
    ? `<span class="flag-badge" title="${esc(flags.join('; '))}">⚠ ${flags.length} flag${flags.length > 1 ? 's' : ''}</span>`
    : '';

  let html = `<tr class="${isOpen ? 'open' : ''}">
    <td><span class="code">${esc(a.code)}</span><span class="ref">${esc(fmtDate(a.createdAt))}</span></td>
    <td><strong>${esc(a.name)}</strong><span class="ref">${esc(a.school)}</span>${flagBadge}</td>
    <td class="scholarship">${esc(a.scholarship)}${a.slots ? `<span class="ref">${a.slotsLeft} of ${a.slots} slots left</span>` : ''}</td>
    <td><strong>${a.score}</strong><span class="ref">Rank ${a.rank} of ${a.rankOf}</span></td>
    <td>${a.essayScore === null ? '<span class="muted">Not scored</span>' : esc(a.essayScore)}</td>
    <td><button type="button" class="btn btn-outline" data-act="toggle" data-id="${esc(a.id)}">${isOpen ? 'Hide' : 'Review'} (${a.verifiedCount}/${a.docCount})</button></td>
    <td>${pill(a.status)}</td>
    <td><div class="actions">
      <button type="button" class="btn approve" data-act="approve" data-id="${esc(a.id)}">${a.status === 'Approved' ? 'Approved ✓' : 'Approve'}</button>
      <button type="button" class="btn decline ${a.status === 'Declined' ? 'on' : ''}" data-act="decline" data-id="${esc(a.id)}">${a.status === 'Declined' ? 'Declined ✓' : 'Decline'}</button>
    </div></td></tr>`;

  if (isOpen) {
    const decided = a.status === 'Approved' || a.status === 'Declined';
    const docRows = a.docs.map(d => renderDocRow(a, d, decided)).join('');
    const flagBox = flags.length
      ? `<div class="flag-box"><strong>Integrity alerts:</strong><ul>${flags.map(f => `<li>${esc(f)}</li>`).join('')}</ul></div>`
      : '';

    html += `<tr class="docs-row"><td colspan="8"><div class="docs-panel">
      <p><strong>${esc(a.email)}</strong> · ${esc(a.course)} (${esc(a.year)}) · GWA ${esc(a.gwa)} · Income ${esc(peso(a.income))} for ${esc(a.size)} people (${esc(peso(a.perCapita))} each) · ${esc(a.schoolType)} school · Priority: ${esc(groups)}</p>
      ${flagBox}
      ${a.decisionNote ? `<p>Decision note: ${esc(a.decisionNote)}</p>` : ''}
      ${docRows}
      <div class="essay-box">
        <p>${esc(a.essay)}</p>
        <label>Essay score (0–100)
          <input class="input" type="number" min="0" max="100" step="0.5" value="${a.essayScore ?? ''}" id="essay-${esc(a.id)}">
          <button type="button" class="btn btn-outline" data-act="essay" data-id="${esc(a.id)}">Save score</button>
        </label>
      </div></div></td></tr>`;
  }
  return html;
}

function openReasonDialog({ title, label, placeholder, required, onSubmit }) {
  openDialog(`<h2>${esc(title)}</h2>
    <form id="dialog-reason-form" novalidate>
      <div class="field">
        <label for="dialog-reason-input">${esc(label)}</label>
        <textarea class="input" id="dialog-reason-input" rows="3" maxlength="300" placeholder="${esc(placeholder)}"></textarea>
      </div>
      <p class="error" role="alert"></p>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" data-action="close-dialog">Cancel</button>
        <button class="btn btn-primary">Confirm</button>
      </div>
    </form>`);
  const input = $('#dialog-reason-input');
  input.focus();
  $('#dialog-reason-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    const errBox = $('#dialog-reason-form .error');
    if (required && text.length < 3) { errBox.textContent = 'Please enter at least 3 characters.'; return; }
    try {
      await onSubmit(text);
      closeDialog();
    } catch (err) {
      errBox.textContent = err.message;
    }
  });
}

// All buttons inside the table are handled here
$('#rows').addEventListener('click', async (e) => {
  const button = e.target.closest('[data-act]');
  if (!button) return;
  const action = button.dataset.act;
  const id = button.dataset.id;

  try {
    if (action === 'toggle') {
      state.dashOpen = state.dashOpen === id ? null : id;

    } else if (action === 'view-doc') {
      openDocViewer({
        id,
        key: button.dataset.key,
        label: button.dataset.label,
        filename: button.dataset.filename
      });
      return;

    } else if (action === 'doc') {
      if (button.dataset.status === 'Rejected') {
        openReasonDialog({
          title: 'Reject document',
          label: 'Reason for rejecting this document (the student will see it)',
          placeholder: 'e.g. Scan is blurry or missing signature',
          required: true,
          onSubmit: async (note) => {
            const res = await api('PATCH', `/api/admin/applications/${id}/docs/${button.dataset.key}`, { status: 'Rejected', note });
            await loadDashboard();
            toast(res.emailSent ? 'Document rejected and email sent to student.' : 'Document rejected (student can re-upload on Track page).');
          }
        });
        return;
      }
      await api('PATCH', `/api/admin/applications/${id}/docs/${button.dataset.key}`, { status: button.dataset.status, note: '' });

    } else if (action === 'essay') {
      const value = $('#essay-' + id).value;
      await api('PATCH', `/api/admin/applications/${id}/essay`, { score: value === '' ? null : value });
      toast('Essay score saved.');

    } else if (action === 'approve' || action === 'decline') {
      const application = state.dashData.applications.find(a => a.id === id);
      const wanted = action === 'approve' ? 'Approved' : 'Declined';
      if (application.status === wanted) {
        await api('PATCH', `/api/admin/applications/${id}/decision`, { decision: 'none', note: '' });
      } else if (wanted === 'Declined') {
        openReasonDialog({
          title: 'Decline application',
          label: 'Optional note for the student',
          placeholder: 'Leave blank or explain the decision...',
          required: false,
          onSubmit: async (note) => {
            await api('PATCH', `/api/admin/applications/${id}/decision`, { decision: 'declined', note });
            await loadDashboard();
          }
        });
        return;
      } else {
        await api('PATCH', `/api/admin/applications/${id}/decision`, { decision: 'approved', note: '' });
      }
    }
    await loadDashboard();
  } catch (err) {
    toast(err.message);
  }
});

$('#pages').addEventListener('click', (e) => {
  const button = e.target.closest('[data-page]');
  if (!button) return;
  state.dashPage = Number(button.dataset.page);
  loadDashboard().catch(err => toast(err.message));
});
$('#d-search').addEventListener('input', () => { state.dashPage = 1; loadDashboard().catch(err => toast(err.message)); });
$('#d-status').addEventListener('change', () => { state.dashPage = 1; loadDashboard().catch(err => toast(err.message)); });
// Download ALL applications (not just this page) from the server
$('#d-export-csv').addEventListener('click', () => { window.location.href = '/api/admin/export.csv'; });

/* =====================================================
   8. ADMIN: SCHOLARSHIP SETUP
   ===================================================== */
const setupForm = $('#setup-form');

async function loadSetupPage() {
  const result = await api('GET', '/api/scholarships');
  state.scholarships = result.scholarships;
  if (state.setupId !== 'new' && !state.scholarships.some(s => s.id === state.setupId)) state.setupId = 'new';

  $('#s-pick').innerHTML = '<option value="new">+ New scholarship</option>' + state.scholarships.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  $('#s-pick').value = state.setupId;
  $('#s-docs').innerHTML = state.options.generalDocs.map(k => `<label class="check"><input type="checkbox" value="${k}"> ${esc(docName(k))}</label>`).join('');
  fillSetupForm();
}

// A drop-down with checkboxes (used for courses and year levels)
function drawMultiSelect(element, list, selected, allText) {
  element.dataset.all = allText;
  element.innerHTML = `<summary class="input"><span></span></summary>
    <div class="options">${list.map(item => `<label class="check"><input type="checkbox" value="${esc(item)}" ${selected.includes(item) ? 'checked' : ''}> ${esc(item)}</label>`).join('')}</div>`;
  updateMultiLabel(element);
}
function multiValues(element) { return $$('input:checked', element).map(input => input.value); }
function updateMultiLabel(element) {
  const values = multiValues(element);
  $('summary span', element).textContent = values.length ? values.join(', ') : element.dataset.all;
}
['s-courses', 's-years'].forEach(id => $('#' + id).addEventListener('change', (e) => updateMultiLabel(e.currentTarget)));
// Close an open drop-down when clicking elsewhere
document.addEventListener('click', (e) => {
  $$('.multi[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; });
});

// Put the chosen scholarship (or empty defaults) into the form
function fillSetupForm() {
  const s = state.setupId === 'new' ? null : state.scholarships.find(x => x.id === state.setupId);
  setupForm.name.value = s ? s.name : '';
  setupForm.sponsor.value = s ? s.sponsor : '';
  setupForm.location.value = s ? s.location : '';
  setupForm.deadline.value = s ? s.deadline : '';
  $('#s-slots').value = s && s.slots ? s.slots : '';
  setupForm.description.value = s ? s.description : '';
  $('#s-location').classList.toggle('empty', !setupForm.location.value);
  drawMultiSelect($('#s-courses'), state.options.courses, s ? s.courses : [], 'All courses');
  drawMultiSelect($('#s-years'), state.options.years, s ? s.years : [], 'All year levels');
  $$('#s-docs input').forEach(box => { box.checked = !!s && s.docs.includes(box.value); });

  // One table row per scoring criterion
  const criteria = s ? s.criteria : state.options.defaultCriteria;
  $('#s-criteria').innerHTML = state.options.criteria.map(def => {
    const c = criteria.find(item => item.key === def.key);
    let proof = 'None (admin scores it)';
    if (def.proof === 'priority') proof = 'Priority group document';
    else if (def.proof) proof = docName(def.proof);
    const rangeInput = (field) => def.range ? `<input class="input" type="number" step="any" data-f="${field}" value="${c[field] ?? ''}">` : '—';
    return `<tr data-key="${def.key}" class="${c.enabled ? 'on' : ''}">
      <td><input type="checkbox" data-f="enabled" ${c.enabled ? 'checked' : ''}></td>
      <td>${esc(def.label)}</td><td>${esc(proof)}</td>
      <td><input class="input" type="number" min="0" max="100" step="any" data-f="weight" value="${c.weight || ''}"></td>
      <td>${rangeInput('min')}</td><td>${rangeInput('max')}</td></tr>`;
  }).join('');
  $('#s-submit').textContent = s ? 'Save changes' : 'Add scholarship';
  const statusPill = $('#s-status-pill');
  const toggleBtn = $('#s-toggle-closed');
  if (s) {
    statusPill.innerHTML = s.closed
      ? `<span class="pill pill-gray">${s.closedEarly ? 'Closed early' : 'Deadline passed'}</span>`
      : '<span class="pill pill-green">Open</span>';
    toggleBtn.hidden = false;
    toggleBtn.textContent = s.closedEarly ? 'Reopen scholarship' : 'Close early';
  } else {
    statusPill.innerHTML = '';
    toggleBtn.hidden = true;
  }
  $('#s-error').hidden = true;
  updateEnabledCount();
}

function updateEnabledCount() {
  $('#s-enabled').textContent = $$('#s-criteria tr.on').length + ' of ' + state.options.criteria.length + ' enabled';
}

$('#s-criteria').addEventListener('change', (e) => {
  if (e.target.dataset.f === 'enabled') e.target.closest('tr').classList.toggle('on', e.target.checked);
  updateEnabledCount();
});
$('#s-pick').addEventListener('change', (e) => { state.setupId = e.target.value; fillSetupForm(); });
$('#s-toggle-closed').addEventListener('click', async () => {
  const s = state.scholarships.find(x => x.id === state.setupId);
  if (!s) return;
  try {
    await api('PATCH', `/api/scholarships/${s.id}/closed`, { closed: !s.closedEarly });
    toast(s.closedEarly ? 'Scholarship reopened.' : 'Scholarship closed early.');
    await loadSetupPage();
  } catch (err) { toast(err.message); }
});

setupForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorBox = $('#s-error');
  errorBox.hidden = true;

  // Read the criteria table
  const criteria = $$('#s-criteria tr').map(row => {
    const read = (field) => { const input = $(`[data-f="${field}"]`, row); return input ? input.value : null; };
    return { key: row.dataset.key, enabled: $('[data-f="enabled"]', row).checked, weight: read('weight'), min: read('min'), max: read('max') };
  });
  const body = {
    name: setupForm.name.value, sponsor: setupForm.sponsor.value, location: setupForm.location.value,
    deadline: setupForm.deadline.value, slots: $('#s-slots').value ? Number($('#s-slots').value) : null,
    description: setupForm.description.value,
    courses: multiValues($('#s-courses')), years: multiValues($('#s-years')),
    docs: $$('#s-docs input:checked').map(box => box.value), criteria
  };
  try {
    const isNew = state.setupId === 'new';
    const result = await api(isNew ? 'POST' : 'PUT', isNew ? '/api/scholarships' : '/api/scholarships/' + state.setupId, body);
    state.setupId = result.scholarship.id;
    toast(isNew ? 'Scholarship added.' : 'Changes saved.');
    await loadSetupPage();
  } catch (err) {
    errorBox.textContent = err.message;
    errorBox.hidden = false;
  }
});

/* =====================================================
   9. ADMIN: EQUITY REPORT
   ===================================================== */
function metricBar(group) {
  const rate = group.rate === null ? 'No decisions yet' : group.rate + '%';
  return `<div class="metric">
    <div><span>${esc(group.label)} (${group.applications})</span><span>${rate}</span></div>
    <div class="bar"><i style="width:${group.rate || 0}%"></i></div>
  </div>`;
}

async function loadEquity() {
  const data = await api('GET', '/api/admin/equity');
  const t = data.totals;
  const degrees = t.rate === null ? 0 : t.rate * 3.6;

  $('#equity-top').innerHTML = `
    <div class="glass"><h2>Overall approval rate</h2>
      <div class="donut-wrap">
        <div class="donut" style="background:conic-gradient(var(--mint-line) 0deg ${degrees}deg, #809fbd ${degrees}deg 360deg)">
          <div><strong>${t.rate === null ? '—' : t.rate + '%'}</strong><small>approved</small></div>
        </div>
        <ul class="legend">
          <li><b>${t.approved}</b>Approved</li>
          <li><b>${t.declined}</b>Declined</li>
          <li class="total"><b>${t.pending}</b>Awaiting decision</li>
        </ul>
      </div></div>
    <div class="stack">
      <div class="card stat"><span>Total applications</span><strong>${t.applications}</strong></div>
      <div class="card stat"><span>Decisions made</span><strong>${t.approved + t.declined}</strong></div>
    </div>`;
  $('#eq-traits').innerHTML = data.traits.map(metricBar).join('');
  $('#eq-income').innerHTML = data.income.map(metricBar).join('');
  $('#eq-school').innerHTML = data.school.map(metricBar).join('');
  const canvas = $('#equity-chart');
  if (canvas && window.Chart && data && Array.isArray(data.traits)) {
    if (equityChart) equityChart.destroy();
    equityChart = new Chart(canvas, {
      type: 'bar',
      data: {
        labels: data.traits.map(tr => `${tr.label} (${tr.applications})`),
        datasets: [{
          label: 'Approval rate (%)',
          data: data.traits.map(tr => tr.rate ?? 0),
          backgroundColor: [COLORS.teal, COLORS.blue, COLORS.gray]
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: { y: { beginAtZero: true, max: 100 } },
        plugins: { legend: { display: false } }
      }
    });
  }
}

/* =====================================================
   9B. ADMIN: AUDIT LOG
   ===================================================== */
async function loadAudit() {
  const data = await api('GET', '/api/admin/audit?page=' + state.auditPage);
  state.auditPage = data.page;

  const banner = $('#audit-chain');
  if (data.chain.intact) {
    banner.className = 'banner good';
    banner.textContent = `Audit hash chain intact (${data.chain.entries} entries verified).`;
  } else {
    banner.className = 'banner bad';
    banner.textContent = `Warning: Audit hash chain mismatch detected at entry #${data.chain.brokenAt}!`;
  }

  $('#audit-rows').innerHTML = data.entries.length
    ? data.entries.map(e => `<tr>
        <td>${e.seq}</td>
        <td><span class="ref">${esc(new Date(e.at).toLocaleString('en-PH'))}</span></td>
        <td>${esc(e.actor)}</td>
        <td><span class="pill pill-blue">${esc(e.action)}</span></td>
        <td>${esc(e.target)}</td>
        <td>${esc(e.detail || '—')}</td>
        <td><code class="small">${esc(e.hash.slice(0, 12))}…</code></td>
      </tr>`).join('')
    : '<tr><td colspan="7" class="muted">No audit entries yet.</td></tr>';

  const from = data.total ? (data.page - 1) * data.pageSize + 1 : 0;
  $('#audit-showing').textContent = `Showing ${from}–${Math.min(data.total, data.page * data.pageSize)} of ${data.total}`;
  let pageButtons = '';
  for (let p = 1; p <= data.pages; p++) {
    pageButtons += `<button type="button" data-audit-page="${p}" ${p === data.page ? 'aria-current="true"' : ''}>${p}</button>`;
  }
  $('#audit-pages').innerHTML = pageButtons;
}

$('#audit-pages').addEventListener('click', (e) => {
  const button = e.target.closest('[data-audit-page]');
  if (!button) return;
  state.auditPage = Number(button.dataset.auditPage);
  loadAudit().catch(err => toast(err.message));
});

/* =====================================================
   10. 3-STEP GMAIL OTP PASSWORD RESET DIALOG
   ===================================================== */
function openForgotPasswordFlow(initialEmail = '') {
  openDialog(`<h2>Reset your password</h2>
    <p>Enter your student Gmail address and we will send a 6-digit verification code.</p>
    <form id="forgot-form" novalidate>
      <div class="field"><label for="fg-email">E-mail</label>
        <input class="input" id="fg-email" type="email" placeholder="you@gmail.com" value="${esc(initialEmail)}"></div>
      <p class="error" role="alert"></p>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" data-action="close-dialog">Cancel</button>
        <button class="btn btn-primary" id="fg-submit">Send 6-digit code</button>
      </div>
    </form>`);

  $('#fg-email').focus();
  $('#forgot-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errBox = $('#forgot-form .error');
    const submitBtn = $('#fg-submit');
    const email = $('#fg-email').value.trim().toLowerCase();
    if (!email) { errBox.textContent = 'Enter your e-mail address.'; return; }
    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending...';
    errBox.textContent = '';
    try {
      const res = await api('POST', '/api/auth/forgot', { email });
      openOtpVerifyStep(email, res.message);
    } catch (err) {
      errBox.textContent = err.message;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Send 6-digit code';
    }
  });
}

function openOtpVerifyStep(email, bannerMessage) {
  openDialog(`<h2>Verify 6-digit code</h2>
    <div class="otp-banner">${esc(bannerMessage)}</div>
    <form id="otp-form" novalidate>
      <div class="field"><label for="otp-code">Verification code</label>
        <input class="input otp-input" id="otp-code" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code" placeholder="000000"></div>
      <div class="resend-row">
        <span id="resend-countdown">Resend available in 60s</span>
        <button type="button" class="link-btn" id="resend-otp-btn" disabled>Resend code</button>
      </div>
      <p class="error" role="alert"></p>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" data-action="close-dialog">Cancel</button>
        <button class="btn btn-primary" id="otp-submit">Verify code</button>
      </div>
    </form>`);

  const otpInput = $('#otp-code');
  otpInput.focus();

  let secondsLeft = 60;
  const countdownEl = $('#resend-countdown');
  const resendBtn = $('#resend-otp-btn');
  const startCooldown = () => {
    clearInterval(resendTimer);
    secondsLeft = 60;
    resendBtn.disabled = true;
    countdownEl.textContent = `Resend available in ${secondsLeft}s`;
    resendTimer = setInterval(() => {
      secondsLeft -= 1;
      if (secondsLeft <= 0) {
        clearInterval(resendTimer);
        countdownEl.textContent = "Didn't receive the code?";
        resendBtn.disabled = false;
      } else {
        countdownEl.textContent = `Resend available in ${secondsLeft}s`;
      }
    }, 1000);
  };
  startCooldown();

  resendBtn.addEventListener('click', async () => {
    const errBox = $('#otp-form .error');
    errBox.textContent = '';
    resendBtn.disabled = true;
    try {
      await api('POST', '/api/auth/forgot', { email });
      toast('A new 6-digit code was sent.');
      startCooldown();
    } catch (err) {
      errBox.textContent = err.message;
      resendBtn.disabled = false;
    }
  });

  $('#otp-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errBox = $('#otp-form .error');
    const submitBtn = $('#otp-submit');
    const otp = otpInput.value.trim();
    if (!/^\d{6}$/.test(otp)) { errBox.textContent = 'Enter the 6-digit verification code.'; return; }
    submitBtn.disabled = true;
    submitBtn.textContent = 'Verifying...';
    errBox.textContent = '';
    try {
      const res = await api('POST', '/api/auth/verify-otp', { email, otp });
      openSetNewPasswordStep(res.resetToken);
    } catch (err) {
      errBox.textContent = err.message;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Verify code';
    }
  });
}

function openSetNewPasswordStep(resetToken) {
  openDialog(`<h2>Create a new password</h2>
    <p>Your code is verified. Enter your new password below.</p>
    <form id="reset-form" novalidate>
      <div class="field"><label for="rs-pw">New password (8+ characters)</label>
        <input class="input" id="rs-pw" type="password" placeholder="Enter new password" autocomplete="new-password"></div>
      <div class="field"><label for="rs-conf">Confirm new password</label>
        <input class="input" id="rs-conf" type="password" placeholder="Re-enter new password" autocomplete="new-password"></div>
      <p class="error" role="alert"></p>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" data-action="close-dialog">Cancel</button>
        <button class="btn btn-primary" id="rs-submit">Update password</button>
      </div>
    </form>`);

  $('#rs-pw').focus();
  $('#reset-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errBox = $('#reset-form .error');
    const submitBtn = $('#rs-submit');
    const pw = $('#rs-pw').value;
    const conf = $('#rs-conf').value;
    if (pw.length < 8) { errBox.textContent = 'Password must be at least 8 characters.'; return; }
    if (pw !== conf) { errBox.textContent = 'Passwords do not match.'; return; }
    submitBtn.disabled = true;
    submitBtn.textContent = 'Updating...';
    errBox.textContent = '';
    try {
      await api('POST', '/api/auth/reset', { resetToken, password: pw });
      closeDialog();
      toast('Password updated. You can now log in.');
    } catch (err) {
      errBox.textContent = err.message;
      submitBtn.disabled = false;
      submitBtn.textContent = 'Update password';
    }
  });
}

/* =====================================================
   11. BUTTONS WITH data-action (menu, dialogs, etc.)
   ===================================================== */
function closeMenu() {
  $('#menu').hidden = true;
  const menuBtn = $('[data-action="menu"]');
  if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
}

document.addEventListener('click', async (e) => {
  const button = e.target.closest('[data-action]');

  // Click on empty space: close the menu, dialog or FAQ drawer
  if (!button) {
    if (!e.target.closest('.profile')) closeMenu();
    if (e.target.id === 'overlay') closeDialog();
    if (e.target.id === 'faq') $('#faq').hidden = true;
    return;
  }

  const action = button.dataset.action;
  if (action === 'show-signup') showForm('signup');
  else if (action === 'show-login') showForm('login');
  else if (action === 'forgot') {
    openForgotPasswordFlow($('#login-email').value.trim());
  }
  else if (action === 'change-password') {
    closeMenu();
    openDialog(`<h2>Change password</h2>
      <p>Updating your password logs out all other active devices.</p>
      <form id="cpw-form" novalidate>
        <div class="field"><label for="cp-cur">Current password</label>
          <input class="input" id="cp-cur" type="password" autocomplete="current-password"></div>
        <div class="field"><label for="cp-new">New password (8+ characters)</label>
          <input class="input" id="cp-new" type="password" autocomplete="new-password"></div>
        <div class="field"><label for="cp-conf">Confirm new password</label>
          <input class="input" id="cp-conf" type="password" autocomplete="new-password"></div>
        <p class="error" role="alert"></p>
        <div class="dialog-actions">
          <button type="button" class="btn btn-outline" data-action="close-dialog">Cancel</button>
          <button class="btn btn-primary">Update password</button>
        </div>
      </form>`);
    $('#cpw-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const errBox = $('#cpw-form .error');
      const cur = $('#cp-cur').value;
      const pw = $('#cp-new').value;
      if (!cur || !pw) { errBox.textContent = 'Please fill in all password fields.'; return; }
      if (pw !== $('#cp-conf').value) { errBox.textContent = 'New passwords do not match.'; return; }
      try {
        await api('POST', '/api/auth/change-password', { current: cur, password: pw });
        closeDialog();
        toast('Password changed successfully.');
      } catch (err) { errBox.textContent = err.message; }
    });
  }
  else if (action === 'privacy') {
    openDialog(`<h2>Data Privacy (RA 10173)</h2><p>In line with the Philippine Data Privacy Act, we only collect the details and supporting documents needed to evaluate and administer scholarship grants. Only authorized scholarship office administrators can view your application and files.</p>
      <div class="dialog-actions"><button type="button" class="btn btn-primary" data-action="close-dialog">Close</button></div>`);
  }
  else if (action === 'terms') {
    openDialog(`<h2>Terms &amp; Scholarship Guidelines</h2><p>Provide accurate academic, household income, and personal details along with genuine documents. Applications with falsified documents or unfulfilled eligibility requirements may be declined or revoked.</p>
      <div class="dialog-actions"><button type="button" class="btn btn-primary" data-action="close-dialog">Close</button></div>`);
  }
  else if (action === 'help' || action === 'faq') { closeMenu(); $('#faq').hidden = false; }
  else if (action === 'close-faq') $('#faq').hidden = true;
  else if (action === 'close-dialog') closeDialog();
  else if (action === 'menu') {
    const willOpen = $('#menu').hidden;
    $('#menu').hidden = !willOpen;
    button.setAttribute('aria-expanded', String(willOpen));
  }
  else if (action === 'logout') await logout();
  else if (action === 'apply-this') {
    state.applyId = state.selectedId || '';
    if (state.applyId) sessionStorage.setItem('applyId', state.applyId);
    location.hash = '#apply';
  }
  else if (action === 'back-scholarships') { location.hash = '#scholarships'; }
  else if (action === 'track-code') { $('#t-code').value = button.dataset.code; checkCode(button.dataset.code); }
  else if (action === 'track-now') {
    closeDialog();
    $('#t-code').value = button.dataset.code;
    location.hash = '#track';
    checkCode(button.dataset.code);
  }
  else if (action === 'view-doc') {
    openDocViewer({
      id: button.dataset.id,
      key: button.dataset.key,
      label: button.dataset.label,
      filename: button.dataset.filename
    });
  }
  else if (action === 'withdraw') {
    const id = button.dataset.id;
    const code = button.dataset.code;
    openDialog(`<h2>Withdraw application ${esc(code)}?</h2>
      <p>This will permanently delete your submitted application and uploaded documents before review.</p>
      <div class="dialog-actions">
        <button type="button" class="btn btn-outline" data-action="close-dialog">Keep application</button>
        <button type="button" class="btn decline on" id="confirm-withdraw">Withdraw</button>
      </div>`);
    $('#confirm-withdraw').addEventListener('click', async () => {
      try {
        await api('DELETE', `/api/applications/${id}`);
        closeDialog();
        toast(`Application ${code} withdrawn.`);
        showTrackPlaceholder();
        await renderMyApplications();
      } catch (err) { toast(err.message); }
    });
  }
  else if (action === 'reupload') {
    const file = await pickFile();
    if (!file) return;
    try {
      const fd = new FormData();
      fd.append('file', file);
      await api('PUT', `/api/applications/${button.dataset.id}/docs/${button.dataset.key}`, fd);
      toast('Document replaced. It is waiting for review again.');
      await checkCode(button.dataset.code);
    } catch (err) { toast(err.message); }
  }
  else if (action === 'reload') {
    try { await loadDashboard(); toast('Applications reloaded.'); } catch (err) { toast(err.message); }
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeDocViewer();
    closeDialog();
    closeMenu();
    $('#faq').hidden = true;
  }
});

/* =====================================================
   12. ADMIN: BUSINESS ANALYTICS PAGE
   ===================================================== */
const charts = {}; // Chart.js charts by name, so we can destroy them before drawing again

function drawChart(name, canvasId, config) {
  const canvas = $('#' + canvasId);
  if (!canvas || !window.Chart) return;
  if (charts[name]) charts[name].destroy();
  config.options = Object.assign({ responsive: true, maintainAspectRatio: false }, config.options);
  charts[name] = new Chart(canvas, config);
}

function kpiCard(label, value, hint) {
  return `<div class="card stat"><span>${esc(label)}</span><strong>${esc(value)}</strong>${hint ? `<small class="muted kpi-hint">${esc(hint)}</small>` : ''}</div>`;
}

async function loadAnalytics() {
  const d = await api('GET', '/api/admin/analytics');
  const k = d.kpis;
  const none = (value, suffix = '') => (value === null || value === undefined ? '—' : value + suffix);

  // --- Descriptive: key numbers ---
  $('#an-kpis').innerHTML = [
    kpiCard('Total applications', k.total, k.pending + ' still pending'),
    kpiCard('Approval rate', none(k.approvalRate, '%'), k.approved + ' approved, ' + k.declined + ' declined'),
    kpiCard('Average score', k.avgScore, 'Median ' + k.medianScore),
    kpiCard('Avg days to decision', none(k.avgProcessingDays), k.backlog + ' waiting over 7 days'),
    kpiCard('Average GWA', none(k.avgGwa), '1.00 is the best grade'),
    kpiCard('Avg income per person', k.avgPerCapita === null ? '—' : peso(k.avgPerCapita), 'per month'),
    kpiCard('Slots filled', k.slotsFilled + ' / ' + k.slotsTotal, 'across limited scholarships'),
    kpiCard('Scholarships', d.competition.length, d.competition.filter(c => !c.closed).length + ' open')
  ].join('');

  // --- Insights (prescriptive, in plain language) ---
  $('#an-insights').innerHTML = '<h2>Insights</h2>' + (d.insights.length
    ? '<ul class="insights">' + d.insights.map(text => `<li>${esc(text)}</li>`).join('') + '</ul>'
    : '<p>Not enough data yet. Insights appear once applications have been decided.</p>');

  // --- Charts ---
  drawChart('timeline', 'an-timeline', {
    type: 'bar',
    data: { labels: d.timeline.labels, datasets: [
      { type: 'line', label: 'Total so far', data: d.timeline.cumulative, borderColor: COLORS.navy, backgroundColor: COLORS.navy, yAxisID: 'y2', tension: 0.3, pointRadius: 0 },
      { label: 'New per day', data: d.timeline.daily, backgroundColor: COLORS.teal, yAxisID: 'y' }
    ] },
    options: { scales: { y: { beginAtZero: true, ticks: { precision: 0 }, title: { display: true, text: 'Per day' } },
      y2: { position: 'right', beginAtZero: true, grid: { drawOnChartArea: false }, title: { display: true, text: 'Total' } } } }
  });
  drawChart('status', 'an-status', {
    type: 'doughnut',
    data: { labels: Object.keys(d.status), datasets: [{ data: Object.values(d.status), backgroundColor: [COLORS.blue, COLORS.amber, COLORS.teal, COLORS.red] }] },
    options: { plugins: { legend: { position: 'bottom' } } }
  });
  drawChart('course', 'an-course', {
    type: 'bar',
    data: { labels: d.byCourse.map(c => c.label + ' (' + c.applications + ')'), datasets: [{ label: 'Approval rate (%)', data: d.byCourse.map(c => c.rate ?? 0), backgroundColor: COLORS.blue }] },
    options: { indexAxis: 'y', scales: { x: { beginAtZero: true, max: 100 } }, plugins: { legend: { display: false } } }
  });
  drawChart('scores', 'an-scores', {
    type: 'bar',
    data: { labels: d.scoreBins.labels, datasets: [{ label: 'Applications', data: d.scoreBins.counts, backgroundColor: COLORS.mint }] },
    options: { scales: { y: { beginAtZero: true, ticks: { precision: 0 } } }, plugins: { legend: { display: false } } }
  });
  drawChart('docs', 'an-docs', {
    type: 'bar',
    data: { labels: d.docs.map(x => x.label), datasets: [{ label: 'Rejections per 100 uploads', data: d.docs.map(x => x.rate ?? 0), backgroundColor: COLORS.red }] },
    options: { scales: { y: { beginAtZero: true } }, plugins: { legend: { display: false } } }
  });
  const activeComp = d.competition.filter(c => !c.closed || c.applications > 0).slice(0, 8);
  const compList = activeComp.length ? activeComp : d.competition.slice(0, 8);
  const shortLabel = (name) => {
    const clean = name.replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s*—.*$/, '').replace(/\s+/g, ' ').trim();
    return clean.length > 26 ? clean.slice(0, 25).trimEnd() + '…' : clean;
  };
  const competeBox = $('#an-compete') && $('#an-compete').parentElement;
  if (competeBox) competeBox.style.height = Math.max(260, compList.length * 42) + 'px';
  drawChart('compete', 'an-compete', {
    type: 'bar',
    data: {
      labels: compList.map(c => shortLabel(c.name)),
      datasets: [
        { label: 'Slots', data: compList.map(c => c.slots ?? 0), backgroundColor: COLORS.gray, barThickness: 8 },
        { label: 'Applications now', data: compList.map(c => c.applications), backgroundColor: COLORS.teal, barThickness: 8 },
        { label: 'Projected by deadline', data: compList.map(c => c.projected), backgroundColor: COLORS.amber, barThickness: 8 }
      ]
    },
    options: {
      indexAxis: 'y',
      scales: {
        x: { beginAtZero: true, ticks: { precision: 0 } },
        y: { ticks: { autoSkip: false, font: { size: 11 } } }
      },
      plugins: {
        legend: { position: 'bottom' },
        tooltip: {
          callbacks: {
            title: (items) => (items.length && compList[items[0].dataIndex] ? compList[items[0].dataIndex].name : '')
          }
        }
      }
    }
  });
  if (!window.Chart) toast('Charts could not load. Run npm install, or check your internet connection.');

  // --- Predictive + competition table ---
  $('#an-competition').innerHTML = d.competition.map(c => `<tr>
      <td>${esc(c.name)}</td><td>${c.slots ?? 'Unlimited'}</td><td>${c.applications}</td><td>${c.approved}</td>
      <td>${c.slotsLeft ?? '—'}</td><td>${c.competition === null ? '—' : c.competition + ' per slot'}</td>
      <td>${c.closed ? 'Closed' : c.daysLeft + ' days'}</td><td><strong>${c.projected}</strong></td></tr>`).join('');

  // --- Prescriptive: recommended awardees ---
  $('#an-shortlist').innerHTML = d.shortlist.map(group => {
    const rows = group.picks.length ? group.picks.map(p => `<tr>
        <td>#${p.rank}</td><td>${esc(p.code)}</td><td>${esc(p.name)}</td><td><strong>${p.score}</strong></td>
        <td>${p.docsVerified}/${p.docCount}</td><td>${pill(p.status)}</td>
        <td>${p.ready ? '<span class="pill pill-green">Ready to approve</span>' : p.status === 'Approved' ? 'Approved' : '<span class="muted">Needs review</span>'}</td></tr>`).join('')
      : '<tr><td colspan="7" class="muted">No applicants yet.</td></tr>';
    return `<h3 class="shortlist-title">${esc(group.scholarship)} ${group.closed ? '<span class="pill pill-gray">Closed</span>' : ''} <small class="muted">${group.slots ? 'top ' + group.slots + ' (one per slot)' : 'top 5'}</small></h3>
      <div class="table-scroll"><table><thead><tr><th>Rank</th><th>Code</th><th>Applicant</th><th>Score</th><th>Documents</th><th>Status</th><th>Action</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }).join('');
}

/* =====================================================
   13. START
   ===================================================== */
async function start() {
  try {
    state.options = await api('GET', '/api/options');
    fillSelects();
    setRole(IS_ADMIN_ROUTE ? 'admin' : 'student');
    // Already logged in? (the cookie survives a page refresh)
    const result = await api('GET', '/api/auth/me');
    if (result.user) {
      setRole(result.user.role);
      enterApp(result.user);
    }
  } catch (err) {
    toast(err.message);
  }
}
start();
