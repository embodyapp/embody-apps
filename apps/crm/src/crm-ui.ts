import { crmSchema, detailSchema, leadStage, type CrmWorkspace, type Company, type Person, type LeadRecord } from './crm-schema.js';
const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const labels: Record<string, string> = { new: 'New', contacted: 'Contacted', qualified: 'Qualified', proposal: 'Proposal', won: 'Won', lost: 'Lost', engaged: 'Engaged', inactive: 'Inactive' };
const stages = leadStage.options;
const statuses = ['new', 'contacted', 'engaged', 'inactive'];
const button = (action: string, label: string, attrs = '', cls = '') => `<button type="button" data-action="${action}" class="${cls}" ${attrs}>${esc(label)}</button>`;
const input = (name: string, label: string, value = '', type = 'text', attrs = '') => `<label class="field"><span>${label}</span><input name="${name}" type="${type}" value="${esc(value)}" ${attrs}></label>`;
const area = (name: string, label: string, value = '') => `<label class="field"><span>${label}</span><textarea name="${name}" rows="3" maxlength="4000">${esc(value)}</textarea></label>`;
const select = (name: string, label: string, options: { id: string; name: string }[], value = '', attrs = '') => `<label class="field"><span>${label}</span><select name="${name}" aria-label="${esc(label)}" ${attrs}>${options.map(o => `<option value="${esc(o.id)}" ${value === o.id ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}</select></label>`;
const enumOptions = (values: readonly string[]) => values.map(id => ({ id, name: labels[id] ?? id }));
const initials = (name: string) => esc(name.split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase());
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dateLabel = (date: string) => new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short' }).format(new Date(`${date}T12:00:00`));
const badge = (status: string) => `<span class="crm-badge status-${esc(status)}"><i></i>${esc(labels[status] ?? status)}</span>`;
interface Bridge {
  callServerTool(input: { name: string; arguments: Record<string, unknown> }): Promise<{ isError?: boolean; content: { type: string; text?: string }[]; structuredContent?: unknown }>;
  connect(): Promise<void>;
  ontoolresult: (result: { structuredContent?: unknown; content?: { type: string; text?: string }[] }) => void;
  onhostcontextchanged: (context: unknown) => void;
  onteardown: () => Promise<Record<string, never>>;
}
type Tab = 'pipeline' | 'companies' | 'people';
type Detail = { kind: 'company' | 'person' | 'lead'; id?: string; companyId?: string };
export async function mountCrm(app: Bridge) {
  const root = document.querySelector<HTMLElement>('main')!;
  const connection = document.querySelector<HTMLElement>('#connection')!;
  let state: CrmWorkspace | undefined;
  let tab: Tab = 'pipeline', search = '', follow = 'all', showArchived = false, personStatus = 'all', busy = false, disposed = false;
  let detail: Detail | undefined, dialog: HTMLDialogElement | undefined, lastFocus: HTMLElement | null = null;
  let activity: ReturnType<typeof detailSchema.parse> = { activities: [], nextOffset: null };
  let activityAccount = '', activityGeneration = 0;
  const company = (id?: string) => state?.companies.find(c => c.id === id);
  const person = (id?: string | null) => state?.people.find(p => p.id === id);
  const lead = (id?: string) => state?.leads.find(l => l.id === id);
  const companyName = (id: string) => company(id)?.data.name ?? 'Company outside loaded page';
  const activeCompanies = () => state!.companies.filter(c => c.data.status === 'active');
  function status(message: string, error = false) { connection.textContent = message; connection.classList.toggle('error', error); const local = dialog?.querySelector<HTMLElement>('#dialog-status'); if (local) { local.textContent = message; local.classList.toggle('error', error); } }
  let queue = Promise.resolve();
  async function call(target: string, args: Record<string, unknown> = {}) {
    const name = `crm__${target.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replaceAll('.', '_').toLowerCase()}`;
    const run = queue.then(() => app.callServerTool({ name, arguments: args }));
    queue = run.then(() => {}, () => {});
    const result = await run;
    const raw = result.content.find(c => c.type === 'text')?.text;
    if (result.isError) throw Error(raw?.slice(0, 500) ?? 'Could not save. Refresh and try again.');
    return result.structuredContent ?? (raw ? JSON.parse(raw) : {});
  }
  async function refresh() {
    state = crmSchema.parse(await call('pipeline.getWorkspace'));
    if (!disposed) render();
  }
  async function mutation(target: string, args: Record<string, unknown>, close = false) {
    if (busy) return;
    busy = true; root.setAttribute('aria-busy', 'true'); status('Saving…');
    dialog?.querySelectorAll<HTMLButtonElement>('button[data-action="save-record"], button[data-action="log-note"]').forEach(b => b.disabled = true);
    try {
      await call(target, args);
      if (close) closeDetail();
      await refresh(); status('Saved');
    } catch (error) { status(error instanceof Error ? error.message : 'Save failed. Your draft is still open.', true); }
    finally { busy = false; root.removeAttribute('aria-busy'); dialog?.querySelectorAll<HTMLButtonElement>('button[data-action="save-record"], button[data-action="log-note"]').forEach(b => b.disabled = false); }
  }
  function matches(text: string) { return search.toLowerCase().split(/\s+/).filter(Boolean).every(t => text.toLowerCase().includes(t)); }
  function visibleLeads() {
    return state!.leads.filter(l => (showArchived || (!l.data.archived && company(l.data.accountId)?.data.status !== 'archived'))
      && matches(`${l.data.title} ${companyName(l.data.accountId)} ${person(l.data.contactId)?.data.name ?? ''} ${l.data.nextAction}`)
      && (follow === 'all' || (follow === 'overdue' ? !!l.data.followUp && l.data.followUp < today() && !['won', 'lost'].includes(l.data.stage) : follow === 'today' ? l.data.followUp === today() : !l.data.followUp)));
  }
  function card(l: LeadRecord) {
    const d = l.data;
    return `<article class="card crm-lead" draggable="true" data-lead="${l.id}" tabindex="0" role="button" aria-label="Open lead ${esc(d.title)}">
      <div class="crm-card-company">${esc(companyName(d.accountId))}${d.archived ? '<span>Archived</span>' : ''}</div>
      <h3>${esc(d.title)}</h3>${person(d.contactId) ? `<p class="crm-card-person"><span class="avatar">${initials(person(d.contactId)!.data.name)}</span>${esc(person(d.contactId)!.data.name)}</p>` : ''}
      ${d.nextAction ? `<p class="crm-next">${esc(d.nextAction)}</p>` : ''}
      ${d.followUp ? `<span class="crm-date ${d.followUp < today() && !['won', 'lost'].includes(d.stage) ? 'overdue' : ''}">${esc(dateLabel(d.followUp))}${d.followUp < today() && !['won', 'lost'].includes(d.stage) ? ' · Overdue' : ''}</span>` : ''}
    </article>`;
  }
  function render() {
    if (!state || disposed) return;
    const focused = document.activeElement as HTMLInputElement | null;
    const restoreSearch = focused?.id === 'crm-search', cursor = restoreSearch ? focused.selectionStart : null;
    const scroll = root.querySelector('.board-canvas')?.scrollLeft ?? 0;
    root.innerHTML = `<div class="workspace crm-workspace">
      <header class="app-nav"><div class="brand embody-brand" aria-label="Embody CRM"><span class="embody-mark" aria-hidden="true">e</span><span class="embody-wordmark">embody<span class="embody-period">.</span></span><span class="embody-app-name">CRM</span></div>
      <label class="global-search"><span class="sr-only">Search CRM</span><input id="crm-search" type="search" placeholder="Search companies, people, leads…" value="${esc(search)}"></label>
      ${button('add', `+ Add ${tab === 'pipeline' ? 'lead' : tab === 'companies' ? 'company' : 'person'}`, '', 'primary')}</header>
      <section class="crm-header"><div><p class="crm-eyebrow">YOUR WORKSPACE</p><h1>${tab === 'pipeline' ? 'Sales pipeline' : tab === 'companies' ? 'Companies' : 'People'}</h1><p class="muted">${tab === 'pipeline' ? 'Every conversation. One clear next step.' : tab === 'companies' ? 'Your companies and the people behind them.' : 'Keep track of the people you’re building relationships with.'}</p></div>${button('refresh', '↻ Refresh')}</section>
      <nav class="crm-tabs" aria-label="CRM sections">${(['pipeline', 'companies', 'people'] as const).map(t => button(`tab-${t}`, t[0].toUpperCase() + t.slice(1), `aria-current="${tab === t ? 'page' : 'false'}"`, tab === t ? 'active' : '')).join('')}</nav>
      <div class="crm-filters"><span class="muted">${tab === 'pipeline' ? `${visibleLeads().length} leads` : tab === 'companies' ? `${state.companies.length} companies` : `${state.people.length} people`}</span>
      ${tab === 'pipeline' ? select('follow', 'Follow-up', [{ id: 'all', name: 'All follow-ups' }, { id: 'overdue', name: 'Overdue' }, { id: 'today', name: 'Today' }, { id: 'none', name: 'No date' }], follow) : ''}
      ${tab === 'people' ? select('person-status', 'Contact status', [{ id: 'all', name: 'All statuses' }, ...enumOptions(statuses)], personStatus) : ''}
      <label class="crm-archive-toggle"><input type="checkbox" id="show-archived" ${showArchived ? 'checked' : ''}> Show archived companies${tab === 'pipeline' ? ' / leads' : ''}</label></div>
      ${Object.values(state.truncated).some(Boolean) ? '<p class="crm-notice">Showing the first 1,000 records per type. Use the CRM list tools to access additional records.</p>' : ''}
      ${tab === 'pipeline' ? renderBoard() : tab === 'companies' ? renderCompanies() : renderPeople()}
      <footer class="crm-footer">${tab === 'pipeline' ? 'Drag a card to update its stage · Open a card to edit details' : 'Open a record to edit details and view activity'}</footer>
    </div>`;
    const canvas = root.querySelector('.board-canvas'); if (canvas) canvas.scrollLeft = scroll;
    if (restoreSearch) { const s = root.querySelector<HTMLInputElement>('#crm-search')!; s.focus(); if (cursor !== null) s.setSelectionRange(cursor, cursor); }
  }
  function renderBoard() {
    const rows = visibleLeads();
    return `<div class="board-canvas crm-board">${stages.map(stage => `<section class="list crm-column" data-stage="${stage}" aria-label="${labels[stage]} leads"><header class="list-header">${badge(stage)}<span class="crm-count">${rows.filter(l => l.data.stage === stage).length}</span></header><div class="crm-cards">${rows.filter(l => l.data.stage === stage).map(card).join('')}${!rows.some(l => l.data.stage === stage) ? '<p class="crm-empty-column">No leads here yet</p>' : ''}</div>${button('add', '+ Add lead', `data-stage="${stage}"`, 'crm-add-card')}</section>`).join('')}</div>`;
  }
  function renderCompanies() {
    const rows = state!.companies.filter(c => (showArchived || c.data.status === 'active') && matches(`${c.data.name} ${c.data.website ?? ''} ${c.data.notes}`));
    return `<div class="crm-table-wrap"><table class="crm-table"><thead><tr><th>Company</th><th>Website</th><th>People</th><th>Open leads</th><th>Status</th></tr></thead><tbody>${rows.map(c => `<tr><td>${button('open-company', c.data.name, `data-id="${c.id}"`, 'crm-record-link')}</td><td>${esc(c.data.website ?? '—')}</td><td>${state!.people.filter(p => p.data.accountId === c.id).length}</td><td>${state!.leads.filter(l => l.data.accountId === c.id && !l.data.archived && !['won', 'lost'].includes(l.data.stage)).length}</td><td>${esc(c.data.status)}</td></tr>`).join('')}</tbody></table>${!rows.length ? `<div class="crm-empty"><h2>${search ? 'No matching companies' : 'Start with a company'}</h2><p>Add a company, then the people you know there.</p>${button('add', '+ Add company', '', 'primary')}</div>` : ''}</div>`;
  }
  function renderPeople() {
    const rows = state!.people.filter(p => (showArchived || company(p.data.accountId)?.data.status !== 'archived') && (personStatus === 'all' || p.data.status === personStatus) && matches(`${p.data.name} ${p.data.email} ${p.data.jobTitle} ${companyName(p.data.accountId)}`));
    return `<div class="crm-table-wrap"><table class="crm-table"><thead><tr><th>Name</th><th>Company</th><th>Email</th><th>Job title</th><th>Status</th></tr></thead><tbody>${rows.map(p => `<tr><td>${button('open-person', p.data.name, `data-id="${p.id}"`, 'crm-record-link')}</td><td>${button('open-company', companyName(p.data.accountId), `data-id="${p.data.accountId}"`, 'crm-record-link muted')}</td><td>${esc(p.data.email || '—')}</td><td>${esc(p.data.jobTitle || '—')}</td><td>${badge(p.data.status)}</td></tr>`).join('')}</tbody></table>${!rows.length ? `<div class="crm-empty"><h2>${search || personStatus !== 'all' ? 'No matching people' : 'Meet your contacts'}</h2><p>Add people to their companies and track each relationship.</p>${button('add', '+ Add person', '', 'primary')}</div>` : ''}</div>`;
  }
  function closeDetail() {
    activityGeneration++; dialog?.close(); dialog?.remove(); dialog = undefined; detail = undefined;
    if (lastFocus?.isConnected) lastFocus.focus(); else root.querySelector<HTMLButtonElement>('[data-action="add"]')?.focus();
  }
  function companyOptions() { return [{ id: '', name: 'Choose a company' }, ...activeCompanies().map(c => ({ id: c.id, name: c.data.name }))]; }
  function contactOptions(accountId: string) { return [{ id: '', name: 'No primary contact' }, ...state!.people.filter(p => p.data.accountId === accountId).map(p => ({ id: p.id, name: p.data.name }))]; }
  async function openDetail(next: Detail) {
    closeDetail(); lastFocus = document.activeElement as HTMLElement; detail = next;
    const c = next.kind === 'company' ? company(next.id) : undefined;
    const p = next.kind === 'person' ? person(next.id) : undefined;
    const l = next.kind === 'lead' ? lead(next.id) : undefined;
    if (next.id && !c && !p && !l) { status('This record is outside the loaded page.', true); return; }
    const accountId = c?.id ?? p?.data.accountId ?? l?.data.accountId ?? next.companyId ?? '';
    dialog = document.createElement('dialog'); dialog.className = 'card-dialog crm-dialog'; dialog.setAttribute('aria-labelledby', 'detail-heading');
    dialog.innerHTML = `<div class="detail-toolbar"><span class="muted">${next.id ? 'Edit' : 'New'} ${next.kind}</span>${button('close-detail', 'Close', 'aria-label="Close details"')}</div><div class="detail-layout"><section class="detail-main"><h2 id="detail-heading">${esc(c?.data.name ?? p?.data.name ?? l?.data.title ?? `Add ${next.kind}`)}</h2><p id="dialog-status" aria-live="polite"></p><form id="record-form">${next.kind === 'company' ? companyForm(c) : next.kind === 'person' ? personForm(p, accountId) : leadForm(l, accountId)}<div class="crm-form-actions"><button type="button" data-action="save-record" class="primary">${next.id ? 'Save changes' : `Create ${next.kind}`}</button>${button('close-detail', 'Cancel')}</div></form>${next.kind === 'company' && c ? companyRelations(c) : accountId ? `<div class="crm-related-company">Company ${button('open-company', companyName(accountId), `data-id="${accountId}"`, 'crm-record-link')}</div>` : ''}</section><aside class="activity-pane"><h3>Activity</h3><div id="crm-activity">${accountId && next.id ? '<p class="muted">Loading activity…</p>' : '<p class="muted">Save this record to start its activity history.</p>'}</div>${accountId && next.id ? `<form id="note-form">${select('kind', 'Interaction', ['note', 'call', 'meeting', 'email'].map(id => ({ id, name: id[0].toUpperCase() + id.slice(1) })))}${area('body', 'Add a note')}<button type="button" data-action="log-note">Log interaction</button><p class="muted crm-small">Email entries only log an interaction.</p></form>` : ''}</aside></div>`;
    document.body.append(dialog); dialog.showModal(); dialog.addEventListener('cancel', e => { e.preventDefault(); closeDetail(); });
    dialog.addEventListener('click', onClick);
    dialog.addEventListener('keydown', event => {
      if (event.key === 'Enter' && (event.target as HTMLElement).matches('input')) {
        event.preventDefault();
        const form = (event.target as HTMLInputElement).form;
        if (form?.reportValidity()) { if (form.id === 'record-form') void saveForm(next, accountId); else void saveNote(next, accountId); }
      }
    });
    dialog.addEventListener('change', event => {
      const el = event.target as HTMLSelectElement;
      if (el.name === 'accountId' && next.kind === 'lead') {
        const contacts = dialog!.querySelector<HTMLSelectElement>('[name="contactId"]');
        if (contacts) contacts.innerHTML = contactOptions(el.value).map(o => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('');
      }
    });
    dialog.querySelector('#record-form')!.addEventListener('submit', event => { event.preventDefault(); void saveForm(next, accountId); });
    dialog.querySelector('#note-form')?.addEventListener('submit', event => { event.preventDefault(); void saveNote(next, accountId); });
    if (accountId && next.id) { activityAccount = accountId; activity = { activities: [], nextOffset: null }; await loadActivity(0); }
  }
  function companyForm(c?: Company) {
    return input('name', 'Company name', c?.data.name, 'text', 'required maxlength="200"') + input('website', 'Website', c?.data.website ?? '', 'url') + area('notes', 'Notes', c?.data.notes) + (c ? select('status', 'Company status', [{ id: 'active', name: 'Active' }, { id: 'archived', name: 'Archived' }], c.data.status) : '');
  }
  function personForm(p: Person | undefined, accountId: string) {
    return input('name', 'Full name', p?.data.name, 'text', 'required maxlength="200"') + (p ? `<p class="muted">${esc(companyName(accountId))}</p>` : select('accountId', 'Company', companyOptions(), accountId, 'required')) + input('email', 'Email', p?.data.email, 'email') + input('phone', 'Phone', p?.data.phone, 'tel', 'maxlength="100"') + input('jobTitle', 'Job title', p?.data.jobTitle, 'text', 'maxlength="200"') + select('status', 'Contact status', enumOptions(statuses), p?.data.status ?? 'new');
  }
  function leadForm(l: LeadRecord | undefined, accountId: string) {
    return input('title', 'Lead title', l?.data.title, 'text', 'required maxlength="200"') + (l ? `<p class="muted">${esc(companyName(accountId))}</p>` : select('accountId', 'Company', companyOptions(), accountId) + input('companyName', 'Or create company', '', 'text', 'maxlength="200"')) + select('contactId', 'Primary contact', contactOptions(accountId), l?.data.contactId ?? '') + (l ? select('stage', 'Lead stage', enumOptions(stages), l.data.stage) : input('personName', 'Or create person', '', 'text', 'maxlength="200"') + input('email', 'New person email', '', 'email')) + input('nextAction', 'Next action', l?.data.nextAction, 'text', 'maxlength="1000"') + input('followUp', 'Follow-up date', l?.data.followUp ?? '', 'date') + (l ? area('notes', 'Notes', l.data.notes) + `<label class="crm-archive-toggle"><input type="checkbox" name="archived" ${l.data.archived ? 'checked' : ''}> Archived lead</label>` : '');
  }
  function companyRelations(c: Company) {
    return `<div class="crm-relations"><h3>People ${button('add-person', '+ Add person', `data-company="${c.id}"`)}</h3>${state!.people.filter(p => p.data.accountId === c.id).map(p => `<p>${button('open-person', p.data.name, `data-id="${p.id}"`, 'crm-record-link')}${badge(p.data.status)}</p>`).join('') || '<p class="muted">No people yet.</p>'}<h3>Leads ${button('add-lead', '+ Add lead', `data-company="${c.id}"`)}</h3>${state!.leads.filter(l => l.data.accountId === c.id).map(l => `<p>${button('open-lead', l.data.title, `data-id="${l.id}"`, 'crm-record-link')}${badge(l.data.stage)}</p>`).join('') || '<p class="muted">No leads yet.</p>'}</div>`;
  }
  async function saveForm(next: Detail, accountId: string) {
    const form = dialog!.querySelector<HTMLFormElement>('#record-form')!;
    const data = new FormData(form); const v = (name: string) => String(data.get(name) ?? '').trim();
    if (next.kind === 'company') {
      const patch = { name: v('name'), website: v('website') || null, notes: v('notes'), ...(next.id ? { status: v('status') } : {}) };
      await mutation(`relationships.account.${next.id ? 'update' : 'create'}`, { ...(next.id ? { id: next.id } : {}), data: patch }, true);
    } else if (next.kind === 'person') {
      const patch = { name: v('name'), email: v('email'), phone: v('phone'), jobTitle: v('jobTitle'), status: v('status'), ...(!next.id ? { accountId: v('accountId') } : {}) };
      await mutation(`relationships.contact.${next.id ? 'update' : 'create'}`, { ...(next.id ? { id: next.id } : {}), data: patch }, true);
    } else if (next.id) {
      const l = lead(next.id)!;
      await mutation('pipeline.saveLead', { id: next.id, expectedRevision: l.data.revision, patch: { title: v('title'), contactId: v('contactId') || null, stage: v('stage'), nextAction: v('nextAction'), followUp: v('followUp') || null, notes: v('notes'), archived: data.has('archived') } }, true);
    } else {
      await mutation('pipeline.quickAdd', { title: v('title'), accountId: v('accountId') || null, companyName: v('companyName'), contactId: v('contactId') || null, personName: v('personName'), email: v('email'), nextAction: v('nextAction'), followUp: v('followUp') || null }, true);
    }
  }
  async function loadActivity(offset: number) {
    const generation = ++activityGeneration; const accountId = activityAccount;
    try {
      const result = detailSchema.parse(await call('pipeline.getActivity', { accountId, offset }));
      if (generation !== activityGeneration || !dialog) return;
      activity = { activities: offset ? [...activity.activities, ...result.activities] : result.activities, nextOffset: result.nextOffset };
      const filtered = activity.activities.filter(a => detail?.kind === 'company' || (detail?.kind === 'person' ? a.data.contactId === detail.id : a.data.leadId === detail?.id));
      dialog.querySelector('#crm-activity')!.innerHTML = filtered.map(a => `<article class="crm-activity"><span class="crm-small muted">${esc(a.data.kind)} · ${esc(a.data.authorId)} · ${esc(new Date(a.createdAt).toLocaleDateString())}</span><p>${esc(a.data.body)}</p></article>`).join('') + (activity.nextOffset !== null ? button('more-activity', 'Load more activity') : '') || '<p class="muted">No interactions yet.</p>';
    } catch (error) { if (generation === activityGeneration) status(String(error), true); }
  }
  async function saveNote(next: Detail, accountId: string) {
    if (busy) return;
    const form = dialog!.querySelector<HTMLFormElement>('#note-form')!; const data = new FormData(form);
    const body = String(data.get('body') ?? '').trim(); if (!body) { status('Write a note first.', true); return; }
    busy = true;
    try {
      await call('relationships.activity.create', { data: { accountId, body, kind: data.get('kind'), contactId: next.kind === 'person' ? next.id : null, leadId: next.kind === 'lead' ? next.id : null } });
      form.reset(); await loadActivity(0); status('Interaction logged');
    } catch (error) { status(String(error), true); } finally { busy = false; }
  }
  function onClick(event: Event) {
    const el = (event.target as HTMLElement).closest<HTMLElement>('[data-action]'); if (!el) return;
    const action = el.dataset.action!;
    if (busy && action !== 'close-detail') return;
    if (action.startsWith('tab-')) { tab = action.slice(4) as Tab; render(); }
    else if (action === 'refresh') void refresh().then(() => status('Up to date')).catch(e => status(String(e), true));
    else if (action === 'add') void openDetail({ kind: tab === 'pipeline' ? 'lead' : tab === 'companies' ? 'company' : 'person' });
    else if (action.startsWith('open-')) void openDetail({ kind: action.slice(5) as Detail['kind'], id: el.dataset.id });
    else if (action === 'add-person' || action === 'add-lead') void openDetail({ kind: action === 'add-person' ? 'person' : 'lead', companyId: el.dataset.company });
    else if (action === 'save-record' && detail) {
      const form = dialog!.querySelector<HTMLFormElement>('#record-form')!;
      if (form.reportValidity()) void saveForm(detail, detail.companyId ?? '');
    }
    else if (action === 'log-note' && detail) {
      const form = dialog!.querySelector<HTMLFormElement>('#note-form')!;
      if (form.reportValidity()) void saveNote(detail, activityAccount);
    }
    else if (action === 'close-detail') closeDetail();
    else if (action === 'more-activity' && activity.nextOffset !== null) void loadActivity(activity.nextOffset);
  }
  root.addEventListener('click', event => {
    onClick(event); const card = (event.target as HTMLElement).closest<HTMLElement>('[data-lead]'); if (card && !busy) void openDetail({ kind: 'lead', id: card.dataset.lead });
  });
  root.addEventListener('keydown', event => { if (['Enter', ' '].includes(event.key) && (event.target as HTMLElement).matches('[data-lead]')) { event.preventDefault(); if (!busy) void openDetail({ kind: 'lead', id: (event.target as HTMLElement).dataset.lead }); } });
  root.addEventListener('input', event => { const el = event.target as HTMLInputElement; if (el.id === 'crm-search') { search = el.value; render(); } });
  root.addEventListener('change', event => { const el = event.target as HTMLInputElement; if (el.id === 'show-archived') showArchived = el.checked; else if (el.name === 'follow') follow = el.value; else if (el.name === 'person-status') personStatus = el.value; else return; render(); });
  let dragged = '';
  root.addEventListener('dragstart', event => {
    const el = (event.target as HTMLElement).closest<HTMLElement>('[data-lead]');
    if (busy || !el) { event.preventDefault(); return; } dragged = el.dataset.lead!; event.dataTransfer?.setData('text/plain', dragged); if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  });
  root.addEventListener('dragover', event => { if (dragged && (event.target as HTMLElement).closest('.crm-column')) { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'; } });
  root.addEventListener('drop', event => {
    event.preventDefault(); const destination = (event.target as HTMLElement).closest<HTMLElement>('.crm-column');
    const l = lead(dragged); dragged = '';
    if (l && destination && l.data.stage !== destination.dataset.stage) void mutation('pipeline.saveLead', { id: l.id, expectedRevision: l.data.revision, patch: { stage: destination.dataset.stage } });
  });
  root.addEventListener('dragend', () => { dragged = ''; });
  app.ontoolresult = result => { const parsed = crmSchema.safeParse(result.structuredContent); if (parsed.success && !disposed) { state = parsed.data; render(); status('Ready'); } };
  app.onhostcontextchanged = () => {};
  app.onteardown = async () => { disposed = true; closeDetail(); return {}; };
  await app.connect();
  if (!state) await refresh().catch(error => status(String(error), true));
}
