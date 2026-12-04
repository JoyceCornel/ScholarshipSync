// 1. Login handler (wrapped inside its form submit listener + try block)
loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  btn.disabled = true;
  try {
    const endpoint = IS_ADMIN_ROUTE ? '/api/auth/admin/login' : '/api/auth/login';
    const result = await api('POST', endpoint, {
      email: form.email.value,
      password: form.password.value,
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

// 2. Reset UI / auth state
function resetAuthView() {
  $('#auth').hidden = false;
  $('#menu').hidden = true;
  history.replaceState(null, '', location.pathname);
  setRole(IS_ADMIN_ROUTE ? 'admin' : 'student');
}

// 3. Application submission (inside its submit button/form handler)
async function handleApplicationSubmit() {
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
    return result;
  } catch (err) {
    console.error('Application submission failed:', err);
    throw err;
  } finally {
    button.disabled = false;
    button.textContent = 'Submit';
  }
}

// 4. Document row renderer (used inside your render loop)
function renderDocRow(a, d, decided) {
  return `
    <div>
      <strong>${esc(d.label)}</strong>
      <small>${d.hasFile ? esc(d.filename) : 'No file uploaded'}${d.note ? ' · Reason: ' + esc(d.note) : ''}</small>
    </div>
    ${pill(d.status)}
    <div class="actions">
      ${d.hasFile ? `<button type="button" class="btn btn-outline" data-act="view-doc" data-id="${esc(a.id)}" data-key="${esc(d.key)}" data-filename="${esc(d.filename || '')}" data-label="${esc(d.label)}">View</button>` : ''}
      <button type="button" class="btn approve" data-act="doc" data-status="Verified" data-id="${esc(a.id)}" data-key="${esc(d.key)}">Verify</button>
      <button type="button" class="btn decline" data-act="doc" data-status="Rejected" data-id="${esc(a.id)}" data-key="${esc(d.key)}">Reject</button>
      ${!decided && d.status !== 'Pending' ? `<button type="button" class="btn btn-outline" data-act="doc" data-status="Pending" data-id="${esc(a.id)}" data-key="${esc(d.key)}">Reset</button>` : ''}
    </div>
  `;
}