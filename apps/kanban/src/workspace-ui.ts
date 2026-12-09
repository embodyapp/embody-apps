import { colors, priorities, workspaceSchema, type Workspace, type WorkspaceCard } from './workspace-schema.js';
import { renderMarkdown } from './markdown.js';

const icons: Record<string, string> = {
  board: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18M15 3v18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', close: '<path d="m6 6 12 12M18 6 6 18"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  filter: '<path d="M4 6h16M7 12h10M10 18h4"/>', search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 5 5"/>',
  check: '<path d="m5 12 4 4L19 6"/>', calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4M17 3v4M3 11h18"/>',
  text: '<path d="M4 6h16M4 10h16M4 14h10M4 18h7"/>', attachment: '<path d="m8 14 7-7a3 3 0 0 1 4 4l-9 9a5 5 0 0 1-7-7l9-9"/>',
  comment: '<path d="M4 4h16v13H9l-5 4z"/>', checklist: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m7 12 3 3 7-7"/>',
  member: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a8 8 0 0 1 16 0v2"/>',
  label: '<path d="M3 4h8l10 10-7 7L3 10z"/><circle cx="7" cy="8" r="1"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>', star: '<path d="m12 3 3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z"/>',
  down: '<path d="m6 9 6 6 6-6"/>', archive: '<rect x="3" y="3" width="18" height="5" rx="1"/><path d="M5 8v13h14V8M9 12h6"/>',
  inbox: '<path d="M4 4h16v16H4zM4 13h5l2 3h2l2-3h5"/>', copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
  table: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M9 9v12M15 9v12"/>',
  timeline: '<path d="M4 4v16h16M7 7h7M10 11h10M7 15h5"/>', dashboard: '<path d="M4 20V10h4v10M10 20V4h4v16M16 20v-7h4v7"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9 8a3 3 0 0 1 6 1c0 2-3 2-3 4M12 17v.1"/>',
  refresh: '<path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5"/>', location: '<path d="M12 22S4 14 4 9a8 8 0 0 1 16 0c0 5-8 13-8 13z"/><circle cx="12" cy="9" r="3"/>',
};
const icon = (name: string) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${icons[name] ?? icons.board}</svg>`;
const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const attr = esc;
const btn = (action: string, label: string, name?: string, classes = '', extra = '') => `<button type="button" data-action="${attr(action)}" class="${classes}" title="${attr(label)}" ${extra}>${name ? icon(name) : ''}<span>${esc(label)}</span></button>`;
const ib = (action: string, label: string, name: string, classes = '', extra = '') => `<button type="button" data-action="${attr(action)}" class="icon-button ${classes}" aria-label="${attr(label)}" title="${attr(label)}" ${extra}>${icon(name)}</button>`;
const field = (label: string, name: string, value = '', type = 'text', extra = '') => `<label class="field"><span>${esc(label)}</span><input name="${attr(name)}" type="${type}" value="${attr(value)}" ${extra}></label>`;
const option = (id: string, name: string, selected?: boolean) => `<option value="${attr(id)}" ${selected ? 'selected' : ''}>${esc(name)}</option>`;
const initials = (name: string) => name.split(/[\s@.-]+/).filter(Boolean).slice(0, 2).map(p => p[0]).join('').toUpperCase();
const avatar = (name: string) => `<span class="avatar" title="${attr(name)}" aria-label="${attr(name)}">${esc(initials(name))}</span>`;
const dateLabel = (date: string) => new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`));
const localDate = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const uid = () => crypto.randomUUID();
type Detail = { card: WorkspaceCard; comments: { id: string; body: string; authorId: string; createdAt: string }[]; activity: { id: string; body: string; authorId: string; createdAt: string }[]; nextCommentsOffset: number | null; nextActivityOffset: number | null };
type View = 'board' | 'table' | 'calendar' | 'timeline' | 'dashboard';
const viewNames: Record<View, string> = { board: 'Board', table: 'Table', calendar: 'Calendar', timeline: 'Timeline', dashboard: 'Dashboard' };

// Narrow adapter for the installed MCP Apps API. Construction lives in the JS browser
// entrypoint because ext-apps' published declarations currently use extensionless imports.
interface WorkspaceBridge {
  callServerTool(input: { name: string; arguments: Record<string, unknown> }): Promise<{ isError?: boolean; structuredContent?: unknown; content: { type: string; text?: string }[]; _meta?: Record<string, unknown> }>;
  connect(): Promise<void>; close(): Promise<void>;
  openLink?(input: { url: string }): Promise<unknown>;
  ontoolresult: (result: { structuredContent?: unknown; content?: { type: string; text?: string }[] }) => void;
  onhostcontextchanged: (context: { theme?: string }) => void;
  onteardown: () => Promise<Record<string, never>>;
}
export async function mountWorkspace(app: WorkspaceBridge) {
  const root = document.querySelector<HTMLElement>('main')!;
  const connection = document.querySelector<HTMLElement>('#connection')!;
  // Pin the initial layout height so the host's auto-resize feedback cannot grow
  // the board indefinitely; the canvas and lists scroll inside this viewport.
  root.style.setProperty('--workspace-height', `${Math.min(860, Math.max(620, window.innerHeight - 26))}px`);
  let state: Workspace | undefined, busy = false, disposed = false, initialized = false, uncertain = false;
  let view: View = 'board', search = '', labelFilter = '', memberFilter = '', completionFilter = '', dueFilter = '', exactMatch = false;
  let filterOpen = false, labelText = false, menu = '', menuId = '', composer = '', collapsed = new Set<string>(), starred = new Set<string>();
  let timelineScale: 'week'|'month'|'quarter' = 'month';
  let month = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  let selected = new Set<string>(), selectionAnchor = '';
  let detail: Detail | undefined, showActivity = false, dialog: HTMLDialogElement | undefined, popover: HTMLDialogElement | undefined;
  let returnFocus: HTMLElement | null = null, lastHover = '', scrollFrame = 0, dragging: { kind: 'card' | 'list'; id: string } | undefined;
  let dragBefore: string | null = null, dropList = '', generation = 0;
  const preferences = new Map<string, { view: View; search: string; labelFilter: string; memberFilter: string; completionFilter: string; dueFilter: string; collapsed: Set<string> }>();
  const board = () => state?.board;
  const activeLists = () => state?.lists.filter(l => !l.archived) ?? [];
  const current = (id: string) => state?.cards.find(c => c.id === id);
  const listOf = (id: string | null) => state?.lists.find(l => l.id === id);
  const boardLabels = () => board()?.labels ?? [];
  const selectedCard = () => detail?.card;
  const isArchived = (card: WorkspaceCard) => card.archived || !!listOf(card.listId)?.archived;
  const filtersActive = () => !!(search || labelFilter || memberFilter || completionFilter || dueFilter);
  function matches(card: WorkspaceCard) {
    const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
    const text = `${card.title} ${card.description} ${card.epic} ${card.sprint}`.toLowerCase();
    const keyword = !terms.length || (exactMatch ? terms.every(t => text.includes(t)) : terms.some(t => text.includes(t)));
    const today = localDate(); const week = new Date(); week.setDate(week.getDate() + 7);
    return keyword && (!labelFilter || card.labelIds.includes(labelFilter)) && (!memberFilter || card.members.includes(memberFilter)) && (!completionFilter || card.completed === (completionFilter === 'complete')) && (!dueFilter || (dueFilter === 'none' ? !card.due : dueFilter === 'overdue' ? !!card.due && card.due < today && !card.completed : dueFilter === 'week' ? !!card.due && card.due >= today && card.due <= localDate(week) && !card.completed : card.completed));
  }
  const visibleCards = () => state?.cards.filter(c => !isArchived(c) && matches(c)) ?? [];
  function toast(message: string, error = false) {
    connection.textContent = message; connection.classList.toggle('error', error); connection.hidden = false;
  }
  let transport = Promise.resolve();
  async function call(target: string, input: Record<string, unknown> = {}) {
    if (disposed) throw Error('This view has closed.');
    const name = `kanban__${target.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replaceAll('.', '_').toLowerCase()}`;
    const request = transport.then(() => app.callServerTool({ name, arguments: input }));
    transport = request.then(() => {}, () => {});
    const result = await request;
    if (result.isError) {
      const message = result.content.find(c => c.type === 'text');
      const definitive = ['HOOK_VETO','VALIDATION_ERROR','FORBIDDEN','NOT_FOUND'].includes(String(result._meta?.['embody/errorCode']));
      throw Object.assign(Error(message?.type === 'text' ? (message.text ?? '').slice(0, 500) : 'The action could not be saved.'), { uncertain: !definitive });
    }
    const text = result.content.find(c => c.type === 'text');
    return result.structuredContent ?? (text?.type === 'text' ? JSON.parse(text.text ?? '{}') : undefined);
  }
  let preferenceTimer: ReturnType<typeof setTimeout>;
  const savedPreferences = new Map<string,string>();
  function persistPreferences() {
    if(!board()||disposed)return;
    const projectId=board()!.id;const settings={view,starred:starred.has(projectId),collapsed:[...collapsed],labelText,search,labelFilter,memberFilter,completionFilter,dueFilter,exactMatch};
    const serialized=JSON.stringify(settings);if(savedPreferences.get(projectId)===serialized)return;
    clearTimeout(preferenceTimer);preferenceTimer=setTimeout(()=>{void call('tracker.savePreferences',{projectId,settings}).then(()=>{savedPreferences.set(projectId,serialized);}).catch(()=>toast('Display preferences could not be saved.',true));},500);
  }
  function remember() {
    if (board()) preferences.set(board()!.id, { view, search, labelFilter, memberFilter, completionFilter, dueFilter, collapsed: new Set(collapsed) });
  }
  function restore(id: string) {
    const p = preferences.get(id) ?? state?.preferences;
    if(state?.preferences?.starred)starred.add(id);
    if(state?.preferences){labelText=state.preferences.labelText;exactMatch=state.preferences.exactMatch;}
    view = p?.view ?? 'board'; search = p?.search ?? ''; labelFilter = p?.labelFilter ?? ''; memberFilter = p?.memberFilter ?? ''; completionFilter = p?.completionFilter ?? ''; dueFilter = p?.dueFilter ?? ''; collapsed = new Set(p?.collapsed ?? []);
  }
  async function load(projectId?: string, prepare = false) {
    let data = workspaceSchema.parse(await call('tracker.getWorkspace', projectId ? { projectId } : {}));
    if (prepare && data.needsPreparation && data.board && !data.board.archived) {
      await call('tracker.prepareBoard', { projectId: data.board.id });
      data = workspaceSchema.parse(await call('tracker.getWorkspace', { projectId: data.board.id }));
    }
    state = data;
  }
  async function refreshCard() {
    if (detail) detail = await call('tracker.getCard', { id: detail.card.id }) as Detail;
  }
  async function execute(target: string, input: Record<string, unknown>, success: string, after?: (result: any) => void | Promise<void>) {
    if (busy) return;
    if (uncertain) { toast('Refresh the board before retrying an uncertain save.', true); return false; }
    let mutationConfirmed = false;
    busy = true; root.setAttribute('aria-busy', 'true'); document.body.classList.add('saving');
    try {
      const result = await call(target, target==='tracker.updateBoard' ? { ...input, expectedRevision: board()!.revision } : input);
      mutationConfirmed = true;
      if (target === 'tracker.deleteBoard') { detail = undefined; selected.clear(); await load(); }
      else { await load(board()?.id); await refreshCard(); }
      await after?.(result); render(); if (detail) renderDetail(); toast(success);
      return true;
    } catch (error) {
      const err = error as Error & { uncertain?: boolean };
      uncertain = !!err.uncertain || mutationConfirmed;
      toast(uncertain ? `Save outcome uncertain. Refresh before retrying. ${err.message}` : err.message, true);
      // Keep the editor/draft intact; do not replace typed content with an unsolicited read.
      return false;
    } finally {
      busy = false; root.removeAttribute('aria-busy'); document.body.classList.remove('saving'); const status=root.querySelector('.board-status .muted');if(status)status.textContent=uncertain?'Refresh required':'Changes saved through Embody';
    }
  }
  async function updateCard(patch: Record<string, unknown>, card = selectedCard(), success = 'Card saved') {
    if (!card) return;
    return execute('tracker.updateCard', { id: card.id, expectedRevision: card.revision, patch }, success);
  }
  // A blocker stays open until it is done; canceled or missing blockers do not resolve it.
  const openBlockers = (card: WorkspaceCard) => card.blockerIds.filter(id => !current(id)?.completed);
  function badges(card: WorkspaceCard) {
    const labels = boardLabels().filter(l => card.labelIds.includes(l.id));
    const items = card.checklists.flatMap(c => c.items), done = items.filter(i => i.complete).length;
    return `${labels.length ? `<div class="card-labels">${labels.map(l => `<button type="button" data-action="label-text" class="card-label color-${l.color} ${labelText ? 'expanded' : ''}" title="${attr(l.name || l.color)}" aria-label="Label: ${attr(l.name || l.color)}">${labelText ? esc(l.name || l.color) : ''}</button>`).join('')}</div>` : ''}
      <div class="card-badges">${card.priority ? `<span class="badge" title="Priority">${card.priority}</span>` : ''}${openBlockers(card).length ? `<span class="badge overdue" title="Blocked by ${openBlockers(card).length} open ticket${openBlockers(card).length === 1 ? '' : 's'}">Blocked ${openBlockers(card).length}</span>` : ''}${card.epic ? `<span class="badge" title="Epic">${esc(card.epic)}</span>` : ''}${card.sprint ? `<span class="badge" title="Sprint">${esc(card.sprint)}</span>` : ''}${card.template ? '<span class="badge">Template</span>' : ''}${card.due ? `<span class="badge date-badge ${card.completed ? 'complete' : card.due < localDate() ? 'overdue' : ''}" title="Due ${attr(card.due)}">${icon('calendar')}${esc(dateLabel(card.due))}</span>` : ''}${card.description ? `<span title="This card has a description">${icon('text')}</span>` : ''}${items.length ? `<span class="badge ${done === items.length ? 'complete' : ''}" title="Checklist progress">${icon('checklist')}${done}/${items.length}</span>` : ''}${card.commentCount ? `<span title="Comments">${icon('comment')}${card.commentCount}</span>` : ''}${card.attachments.length ? `<span title="Attachments">${icon('attachment')}${card.attachments.length}</span>` : ''}<span class="avatars">${card.members.map(avatar).join('')}</span></div>`;
  }
  function cardHTML(card: WorkspaceCard) {
    return `<article class="card ${selected.has(card.id) ? 'card-selected' : ''} ${card.completed ? 'is-complete' : ''}" data-card-id="${card.id}" data-board-card="${card.id}" draggable="true" tabindex="0" role="button" aria-label="Open card: ${attr(card.title)}">${card.cover ? `<div class="card-cover color-${card.cover}"></div>` : ''}<div class="card-body">${badges(card).split('<div class="card-badges">')[0]}<div class="card-title-row">${ib(`complete:${card.id}`, card.completed ? `Mark incomplete: ${card.title}` : `Mark complete: ${card.title}`, 'check', `completion ${card.completed ? 'checked' : ''}`)}<h3>${esc(card.title)}</h3></div>${badges(card).includes('<div class="card-badges">') ? `<div class="card-badges">${badges(card).split('<div class="card-badges">')[1]}` : ''}</div>${ib(`quick:${card.id}`, `Quick edit: ${card.title}`, 'more', 'card-quick')}</article>`;
  }
  function composerHTML(listId: string) {
    return `<form data-form="new-card" class="composer" data-list-id="${listId}"><textarea name="title" aria-label="Card title" placeholder="Enter a title or paste a list…" rows="3" maxlength="1000" required></textarea><div class="row"><button class="primary" type="submit">Add card</button>${ib('composer-close', 'Cancel adding card', 'close')}</div></form>`;
  }
  function listHTML(list: Workspace['lists'][number]) {
    const all = state!.cards.filter(c => c.listId === list.id && !c.archived), cards = all.filter(matches);
    const collapse = collapsed.has(list.id);
    return `<section class="list ${collapse ? 'collapsed' : ''} ${list.color ? `list-color-${list.color}` : ''}" data-list-id="${list.id}" data-board-status="${attr(list.legacyStatus ?? list.id)}" aria-label="${attr(list.name)}"><header class="list-header" draggable="true" data-list-drag="${list.id}">${btn(`rename-list:${list.id}`, list.name, undefined, 'list-title')}<span class="list-count" title="${all.length} cards">${filtersActive() ? `${cards.length}/` : ''}${all.length}</span>${ib(`collapse:${list.id}`, collapse ? `Expand ${list.name}` : `Collapse ${list.name}`, 'board', 'collapse-list')}${ib(`list-menu:${list.id}`, `List actions: ${list.name}`, 'more')}</header>${!collapse ? `<div class="list-cards" data-drop-list="${list.id}">${cards.map(cardHTML).join('')}</div><footer class="list-footer">${composer === list.id ? composerHTML(list.id) : `${btn(`add-card:${list.id}`, 'Add a card', 'plus', 'add-card')}${ib(`templates:${list.id}`, 'Create from template', 'copy')}`}</footer>` : ''}</section>`;
  }
  function filterHTML() {
    if (!filterOpen) return '';
    return `<section class="filter-panel" aria-label="Board filters"><div class="filter-fields">${field('Keyword', 'search', search, 'search', 'placeholder="Search cards…"')}<label class="field"><span>Labels</span><select name="labelFilter">${option('', 'Any label',!labelFilter)}${boardLabels().map(l => option(l.id, l.name || l.color, l.id === labelFilter)).join('')}</select></label><label class="field"><span>Members</span><select name="memberFilter">${option('', 'Any member',!memberFilter)}${(board()?.members ?? []).map(m => option(m, m, m === memberFilter)).join('')}</select></label><label class="field"><span>Completion</span><select name="completionFilter">${option('', 'Any completion',!completionFilter)}${option('complete','Complete',completionFilter==='complete')}${option('incomplete','Incomplete',completionFilter==='incomplete')}</select></label><label class="field"><span>Due date</span><select name="dueFilter">${option('','Any due date',!dueFilter)}${option('overdue','Overdue',dueFilter==='overdue')}${option('week','Next 7 days',dueFilter==='week')}${option('none','No date',dueFilter==='none')}</select></label><label class="check-row"><input type="checkbox" name="exactMatch" ${exactMatch ? 'checked' : ''}> Match every keyword</label>${btn('clear-filters','Clear filters','close')}</div><p>${visibleCards().length} matching cards</p></section>`;
  }
  function boardHTML() {
    return `<div class="board-canvas" tabindex="0" role="region" aria-label="Board lists. Scroll horizontally to see more lists.">${activeLists().map(listHTML).join('')}<div class="add-list-wrap">${composer === 'list' ? `<form data-form="new-list" class="list list-composer">${field('List name','name','','text','placeholder="Enter list name…" required maxlength="200"')}<div class="row"><button class="primary" type="submit">Add list</button>${ib('composer-close','Cancel adding list','close')}</div></form>` : btn('add-list','Add another list','plus','add-list')}</div></div>`;
  }
  function tableHTML() {
    return `<div class="view-surface table-wrap"><table><thead><tr><th scope="col">Card</th><th scope="col">List</th><th scope="col">Priority</th><th scope="col">Epic</th><th scope="col">Sprint</th><th scope="col">Blockers</th><th scope="col">Labels</th><th scope="col">Members</th><th scope="col">Due date</th><th scope="col">Complete</th></tr></thead><tbody>${visibleCards().map(c => `<tr><td>${btn(`open:${c.id}`,c.title,undefined,'table-title')}</td><td>${btn(`move:${c.id}`,listOf(c.listId)?.name ?? 'No list','board')}</td><td>${btn(`priority:${c.id}`,c.priority ?? 'Set priority')}</td><td>${btn(`epic:${c.id}`,c.epic || 'Set epic')}</td><td>${btn(`sprint:${c.id}`,c.sprint || 'Set sprint')}</td><td>${btn(`blockers:${c.id}`,c.blockerIds.length?`${openBlockers(c).length} open of ${c.blockerIds.length}`:'Add blockers')}</td><td>${btn(`labels:${c.id}`, boardLabels().filter(l=>c.labelIds.includes(l.id)).map(l=>l.name||l.color).join(', ') || 'Add labels','label')}</td><td>${btn(`members:${c.id}`,c.members.join(', ')||'Assign','member')}</td><td>${btn(`dates:${c.id}`,c.due ? dateLabel(c.due) : 'Set date','calendar')}</td><td>${ib(`complete:${c.id}`,c.completed ? `Mark incomplete: ${c.title}` : `Mark complete: ${c.title}`,'check',c.completed?'completion checked':'completion')}</td></tr>`).join('')}</tbody></table>${!visibleCards().length ? '<p class="empty">No matching cards</p>' : ''}</div>`;
  }
  function calendarHTML() {
    const first = new Date(month.getFullYear(), month.getMonth(), 1); const start = new Date(first); start.setDate(start.getDate() - start.getDay());
    const cards = visibleCards();
    return `<section class="calendar-view view-surface"><header class="view-toolbar"><h2>${esc(new Intl.DateTimeFormat('en',{month:'long',year:'numeric'}).format(month))}</h2><div class="row">${btn('month-prev','Previous month')}${btn('month-today','Today')}${btn('month-next','Next month')}</div></header><div class="calendar-weekdays">${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(d=>`<span>${d}</span>`).join('')}</div><div class="calendar-grid">${Array.from({length:42},(_,i)=>{const day=new Date(start);day.setDate(start.getDate()+i);const date=localDate(day);return `<div class="calendar-day ${day.getMonth()!==month.getMonth()?'other-month':''} ${date===localDate()?'today':''}" data-drop-date="${date}"><time datetime="${date}">${day.getDate()}</time>${cards.filter(c=>c.due===date).map(cardHTML).join('')}</div>`;}).join('')}</div><section class="unscheduled"><h3>Unscheduled cards</h3><p>Set a date or drag a card onto the calendar.</p><div class="unscheduled-cards">${cards.filter(c=>!c.due).map(cardHTML).join('')}</div></section></section>`;
  }
  function timelineHTML() {
    const first=timelineScale==='week'?new Date(month.getFullYear(),month.getMonth(),month.getDate()-month.getDay()):new Date(month.getFullYear(),month.getMonth(),1);
    const next=timelineScale==='week'?new Date(first.getFullYear(),first.getMonth(),first.getDate()+7):new Date(first.getFullYear(),first.getMonth()+(timelineScale==='quarter'?3:1),1);
    const start=localDate(first),end=localDate(new Date(next.getFullYear(),next.getMonth(),next.getDate()-1));
    const days=Math.round((Date.parse(`${localDate(next)}T12:00Z`)-Date.parse(`${start}T12:00Z`))/86400000);
    const offset=(date:string)=>Math.round((Date.parse(`${date}T12:00Z`)-Date.parse(`${start}T12:00Z`))/86400000);
    return `<section class="view-surface timeline-view"><header class="view-toolbar"><h2>${esc(new Intl.DateTimeFormat('en',{month:'long',year:'numeric'}).format(first))}</h2><div class="row"><select name="timelineScale" aria-label="Timeline zoom">${option('week','Week',timelineScale==='week')}${option('month','Month',timelineScale==='month')}${option('quarter','Quarter',timelineScale==='quarter')}</select>${btn('month-prev','Previous period')}${btn('month-today','Today')}${btn('month-next','Next period')}</div></header><div class="timeline-scroll"><div class="timeline-ruler"><span>Card / list</span><div>${Array.from({length:days},(_,i)=>{const d=new Date(first);d.setDate(first.getDate()+i);return `<span>${days>40&&i%7!==0?'':d.getDate()}</span>`;}).join('')}</div></div>${activeLists().map(l=>`<section class="timeline-group"><h3>${esc(l.name)}</h3>${visibleCards().filter(c=>c.listId===l.id&&c.due&&c.due>=start&&(c.start??c.due)<=end).map(c=>{const from=Math.max(0,offset(c.start??c.due!)),to=Math.min(days-1,offset(c.due!));return `<div class="timeline-row"><span>${btn(`open:${c.id}`,c.title,undefined,'subtle')}</span><div class="timeline-track" data-range-start="${start}" data-range-days="${days}"><div class="timeline-bar" data-timeline-card="${c.id}" draggable="true" style="left:${from/days*100}%;width:${Math.max(1,to-from+1)/days*100}%"><button type="button" class="timeline-resize" data-range-card="${c.id}" data-range-edge="start" aria-label="Change start date for ${attr(c.title)}"></button>${btn(`open:${c.id}`,c.title,undefined,'timeline-title')}<button type="button" class="timeline-resize" data-range-card="${c.id}" data-range-edge="end" aria-label="Change due date for ${attr(c.title)}"></button></div></div></div>`;}).join('')}</section>`).join('')}</div><h3>Unscheduled</h3><div class="unscheduled-cards">${visibleCards().filter(c=>!c.due).map(cardHTML).join('')}</div></section>`;
  }
  function dashboardHTML() {
    const cards=visibleCards(), done=cards.filter(c=>c.completed).length, overdue=cards.filter(c=>c.due&&c.due<localDate()&&!c.completed).length;
    const chart=(title:string,entries:{name:string;count:number}[])=>`<section class="chart"><h3>${esc(title)}</h3>${entries.length ? entries.map(item=>`<div class="chart-label"><span>${esc(item.name)}</span><b>${item.count}</b></div><div class="chart-track"><div style="width:${cards.length?item.count/cards.length*100:0}%"></div></div>`).join(''):'<p>No data yet</p>'}</section>`;
    return `<section class="dashboard-view view-surface"><h2>Board overview</h2><div class="stats">${[{name:'Cards',value:cards.length},{name:'Completed',value:done},{name:'Overdue',value:overdue},{name:'Unscheduled',value:cards.filter(c=>!c.due).length}].map(i=>`<div class="stat"><span>${i.name}</span><strong>${i.value}</strong></div>`).join('')}</div><div class="charts">${chart('Cards by list',activeLists().map(l=>({name:l.name,count:cards.filter(c=>c.listId===l.id).length})))}${chart('Cards by member',(board()?.members??[]).map(m=>({name:m,count:cards.filter(c=>c.members.includes(m)).length})))}${chart('Cards by label',boardLabels().map(l=>({name:l.name||l.color,count:cards.filter(c=>c.labelIds.includes(l.id)).length})))}</div><p class="muted">Counts reflect the current board and active filters.</p></section>`;
  }
  function wireEvents(container: HTMLElement) {
    // The app runs in a sandboxed frame, so the host has to open links.
    container.addEventListener('click',event=>{const link=(event.target as HTMLElement).closest<HTMLAnchorElement>('.markdown a[href]');if(!link)return;event.preventDefault();void app.openLink?.({url:link.href}).catch(error=>toast((error as Error).message,true));});
    container.addEventListener('click',event=>{void clickHandler(event).catch(error=>toast((error as Error).message,true));});
    container.addEventListener('submit',event=>{void submitHandler(event).catch(error=>toast((error as Error).message,true));});
    container.addEventListener('change',event=>{void changeHandler(event).catch(error=>toast((error as Error).message,true));});
  }
  function wireForms(container: HTMLElement) {
    // MCP Apps iframes intentionally omit allow-forms. Dispatch through the bridge,
    // using normal form validation but never initiating browser form submission.
    container.querySelectorAll<HTMLSelectElement>('label.field > select').forEach(select => { select.setAttribute('aria-label', select.parentElement!.querySelector(':scope > span')?.textContent ?? 'Choose option'); });
    container.querySelectorAll<HTMLButtonElement>('button[type="submit"]').forEach(button => {
      button.type = 'button'; button.dataset.submit = 'true';
    });
  }
  function render() {
    if (!state) return;
    const draft = root.querySelector<HTMLTextAreaElement | HTMLInputElement>('.composer textarea,.list-composer input');
    const draftValue = draft?.value; const draftList = draft?.closest<HTMLElement>('[data-list-id]')?.dataset.listId ?? (draft ? 'list' : '');
    const scroller = root.querySelector('.board-canvas'); const x=scroller?.scrollLeft??0;
    const ys = new Map(Array.from(root.querySelectorAll<HTMLElement>('.list-cards')).map(el=>[el.dataset.dropList,el.scrollTop]));
    root.dataset.background=board()?.background??'purple';
    root.innerHTML=`<div class="workspace"><nav class="app-nav" aria-label="Application"><div class="brand embody-brand" aria-label="Embody Kanban"><span class="embody-mark" aria-hidden="true">e</span><span class="embody-wordmark">embody<span class="embody-period">.</span></span><span class="embody-app-name">Kanban</span></div><div class="global-search">${icon('search')}<input name="globalSearch" aria-label="Search this board" placeholder="Search this board" value="${attr(search)}"></div>${btn('create-board','Create','plus','primary')}${ib('help','Keyboard shortcuts','help')}${avatar(state.actorId)}</nav><section class="board-shell"><header class="board-toolbar"><div class="board-identity">${btn('boards',board()?.name??'Your boards',undefined,'board-name')}${isDefault()?'<span class="badge complete default-badge" title="Opens first for everyone in this workspace">Default</span>':''}${btn('views',viewNames[view],view,'view-picker')}${ib('star', starred.has(board()?.id??'')?'Unstar board':'Star board','star',starred.has(board()?.id??'')?'starred':'')}</div><div class="board-controls"><div class="avatars board-members">${(board()?.members??[]).slice(0,4).map(avatar).join('')}</div>${btn('filter','Filters','filter',filtersActive()?'active':'')}${ib('refresh','Refresh board','refresh')}${ib('board-menu','Board menu','more')}</div></header>${selected.size ? `<div class="selection-toolbar"><strong>${selected.size} cards selected</strong>${btn('bulk-move','Move selected','arrow')}${btn('bulk-copy','Copy selected','copy')}${btn('bulk-archive','Archive selected','archive')}${ib('clear-selection','Clear selection','close')}</div>` : ''}${filterHTML()}${board()?.archived ? `<div class="archive-banner">This board is archived. ${btn('reopen-board','Reopen board','archive')}</div>` : ''}${!board() ? `<div class="welcome"><div class="welcome-icon">${icon('board')}</div><h1>A little structure.<br>A lot of possibility.</h1><p>Give your next project a place to take shape.</p>${btn('create-board','Create your first board','plus','primary')}</div>` : view==='board'?boardHTML():view==='table'?tableHTML():view==='calendar'?calendarHTML():view==='timeline'?timelineHTML():dashboardHTML()}<footer class="board-status"><span>${board()?`${activeLists().length} lists · ${visibleCards().length} cards`:''}</span>${filtersActive()?btn('clear-filters','Clear filters','close'):''}<span class="muted">${busy?'Saving…':uncertain?'Refresh required':'Changes saved through Embody'}</span></footer></section><nav class="bottom-nav" aria-label="Workspace navigation">${btn('boards','Switch boards','board')}${btn('set-view:board','Board','board',view==='board'?'selected':'')}${btn('set-view:calendar','Calendar','calendar',view==='calendar'?'selected':'')}${btn('set-view:table','Table','table',view==='table'?'selected':'')}</nav></div>`;
    wireForms(root);
    if(draftValue!==undefined&&draftList===composer){const nextDraft=root.querySelector<HTMLTextAreaElement | HTMLInputElement>('.composer textarea,.list-composer input');if(nextDraft)nextDraft.value=draftValue;}
    const next=root.querySelector('.board-canvas');if(next)next.scrollLeft=x;
    root.querySelectorAll<HTMLElement>('.list-cards').forEach(el=>el.scrollTop=ys.get(el.dataset.dropList)??0);
    if(composer) root.querySelector<HTMLElement>('.composer textarea,.list-composer input')?.focus();
    remember();persistPreferences();
  }
  function closePopover() { popover?.close();popover?.remove();popover=undefined; menu=''; }
  function popup(title: string, body: string, wide=false) {
    closePopover(); popover=document.createElement('dialog');popover.className=`popover ${wide?'wide':''}`;
    popover.setAttribute('aria-label',title);popover.innerHTML=`<header class="popover-header"><h2>${esc(title)}</h2>${ib('close-popover','Close menu','close')}</header><div class="popover-body">${body}</div>`;
    wireForms(popover);document.body.append(popover);popover.showModal();wireEvents(popover);
    popover.addEventListener('click',e=>{if(e.target===popover)closePopover();});popover.addEventListener('cancel',event=>{event.preventDefault();closePopover();});
    popover.querySelector<HTMLElement>('input:not([type=checkbox]),textarea,select')?.focus();
  }
  async function openCard(id:string) {
    if(busy)return; const request=++generation; returnFocus=document.activeElement as HTMLElement;
    try { const value=await call('tracker.getCard',{id}) as Detail;if(request!==generation)return;detail=value;closePopover();renderDetail(); }
    catch(error){toast((error as Error).message,true);}
  }
  function closeCard() {
    if(busy)return;
    if(dialog?.querySelector('form[data-dirty="true"]')) { popup('Unsaved changes',`<p>Your card edits have not been saved.</p>${btn('discard-card','Discard edits and close',undefined,'danger')}${btn('close-popover','Keep editing')}`);return; }
    const closedId=detail?.card.id;detail=undefined;generation++;dialog?.close();dialog?.remove();dialog=undefined;if(returnFocus?.isConnected)returnFocus.focus();else if(closedId)root.querySelector<HTMLElement>(`[data-board-card="${closedId}"]`)?.focus();
  }
  function markdownField(name:'plan'|'definitionOfDone',title:string,value:string,max:number,placeholder:string) {
    return `<div class="description-heading"><h3>${title}</h3>${value?btn(`edit-field:${name}`,`Edit ${title.toLowerCase()}`,undefined,'subtle'):''}</div>${value?`<div class="markdown" data-preview="${name}">${renderMarkdown(value)}</div>`:''}<textarea name="${name}" aria-label="${title}" placeholder="${placeholder}" rows="${value?8:2}" maxlength="${max}" ${value?'hidden':''}>${esc(value)}</textarea>`;
  }
  function renderDetail() {
    if(!detail)return; const c=detail.card;const open=!!dialog;
    if(!dialog){dialog=document.createElement('dialog');dialog.className='card-dialog';dialog.setAttribute('aria-label','Card details');document.body.append(dialog);wireEvents(dialog);dialog.addEventListener('input',e=>{const f=(e.target as HTMLElement).closest('form');if(f){f.dataset.dirty='true';const save=f.querySelector<HTMLElement>('.content-save');if(save)save.hidden=false;}const target=e.target as HTMLTextAreaElement;if(target.matches('textarea[name=title]')){target.style.height='auto';target.style.height=`${target.scrollHeight}px`;}});dialog.addEventListener('cancel',e=>{e.preventDefault();closeCard();});dialog.addEventListener('click',e=>{if(e.target===dialog)closeCard();});}
    dialog.innerHTML=`<div class="detail-cover ${c.cover?`color-${c.cover}`:''}"><header class="detail-toolbar">${btn(`move:${c.id}`,listOf(c.listId)?.name??'Choose list','board')}${c.archived?'<span class="badge">Archived</span>':''}<div class="spacer"></div>${btn(`cover:${c.id}`,'Cover','board')}${ib(`card-menu:${c.id}`,'Card actions','more')}${ib('close-card','Close card','close')}</header></div><div class="detail-layout"><section class="detail-main"><form data-form="card-content" data-card-id="${c.id}"><div class="detail-title">${ib(`complete:${c.id}`,c.completed?'Mark card incomplete':'Mark card complete','check',`completion ${c.completed?'checked':''}`)}<textarea name="title" aria-label="Card title" rows="1" required maxlength="1000">${esc(c.title)}</textarea></div><div class="card-actions">${btn(`labels:${c.id}`,'Labels','label')}${btn(`dates:${c.id}`,'Dates','calendar')}${btn(`checklist:${c.id}`,'Checklist','checklist')}${btn(`members:${c.id}`,'Members','member')}${btn(`attachment:${c.id}`,'Attachment','attachment')}</div><div class="description-heading"><h3>${icon('text')} Description</h3>${btn('edit-description','Edit description',undefined,'subtle')}</div><div class="description-preview markdown">${c.description?renderMarkdown(c.description):'<span class="muted">Add a more detailed description…</span>'}</div><div class="description-editor" hidden><div class="description-format">${btn('format-description:bold','Bold')}${btn('format-description:italic','Italic')}${btn('format-description:bullet','Bullet list')}${btn('preview-description','Preview')}</div><textarea name="description" aria-label="Description" placeholder="Add a more detailed description…" rows="5" maxlength="20000">${esc(c.description)}</textarea><p class="muted">Supports Markdown.</p></div>${markdownField('plan','Plan',c.plan,20000,'How will this be done?')}${markdownField('definitionOfDone','Definition of done',c.definitionOfDone,10000,'What must be true to call this done?')}<details class="task-extra" ${c.parentTaskId||c.cancellationReason?'open':''}><summary>Task details</summary>${c.parentTaskId?`<p>Parent: ${btn(`open:${c.parentTaskId}`,current(c.parentTaskId)?.title??'Open parent')}</p>`:''}<p class="muted">Task status: ${esc(c.status.replace('_',' '))}</p>${c.cancellationReason?`<p>Cancellation reason: ${esc(c.cancellationReason)}</p>`:''}${btn(`task-status:${c.id}`,'Change task status','arrow')}</details><div class="row content-save" hidden><button type="submit" class="primary">Save card</button><span class="muted">Title, description, plan and definition of done</span></div></form><section class="attachments"><div class="description-heading"><h3>${icon('attachment')} Attachments</h3>${btn(`attachment:${c.id}`,'New link',undefined,'subtle')}</div>${c.attachments.length?'':'<p class="muted">No attachments yet.</p>'}${c.attachments.map(a=>`<div class="attachment"><span class="attachment-icon">${icon('attachment')}</span><div><a href="${attr(a.url)}" target="_blank" rel="noopener noreferrer">${esc(a.name)}</a><p class="muted">${esc(new URL(a.url).hostname)}</p></div>${ib(`remove-attachment:${a.id}`,'Remove attachment','close')}</div>`).join('')}</section><div class="description-heading"><h3>${icon('checklist')} Checklists</h3>${btn(`checklist:${c.id}`,'New checklist',undefined,'subtle')}</div>${c.checklists.length?'':'<p class="muted">No checklist yet.</p>'}${c.checklists.map(check=>{const complete=check.items.filter(i=>i.complete).length;return `<section class="checklist" data-checklist="${check.id}"><header class="row"><h3>${icon('checklist')}${esc(check.title)}</h3><div class="spacer"></div>${ib(`delete-checklist:${check.id}`,'Remove checklist','close')}</header><div class="progress-row"><span>${check.items.length?Math.round(complete/check.items.length*100):0}%</span><progress value="${complete}" max="${check.items.length||1}" aria-label="${attr(check.title)} progress"></progress></div>${check.items.map((item,i)=>`<div class="checklist-row"><label><input type="checkbox" data-checklist-id="${check.id}" data-item-id="${item.id}" ${item.complete?'checked':''}><span class="${item.complete?'struck':''}">${esc(item.text)}</span></label>${ib(`item-up:${item.id}`,'Move item up','arrow','item-up',i===0?'disabled':'')}${ib(`edit-item:${item.id}`,'Edit item','more')}${ib(`delete-item:${item.id}`,'Remove item','close')}</div>`).join('')}<form data-form="checklist-item" data-checklist-id="${check.id}" class="row item-composer"><input name="text" aria-label="New checklist item" placeholder="Add an item…" maxlength="1000" required><button type="submit">Add</button></form></section>`;}).join('')}${c.location?`<p>${icon('location')} ${esc(c.location)}</p>`:''}</section><aside class="activity-pane"><section class="side-labels" aria-label="Card fields"><header class="row"><h3>Fields</h3></header>${([['priority','Priority',c.priority],['epic','Epic',c.epic],['sprint','Sprint',c.sprint],['dates','Dates',c.due?`${c.start?`${dateLabel(c.start)} – `:''}${dateLabel(c.due)}`:''],['members','Members',c.members.join(', ')]] as const).map(([kind,name,value])=>`<div class="row"><span class="muted">${name}</span><div class="spacer"></div><button type="button" class="side-chip" data-action="${kind}:${c.id}" aria-label="${name}: ${attr(value||'none')}, change">${kind==='priority'&&c.priority?`<i class="chip-dot color-${({P0:'red',P1:'orange',P2:'yellow',P3:'gray'} as const)[c.priority]}"></i>`:''}${kind==='dates'&&c.due&&!c.completed&&c.due<localDate()?'<i class="chip-dot color-red"></i>':''}${kind==='members'?(c.members.length?c.members.map(avatar).join(''):'<span>None</span>'):`<span>${esc(value||'None')}</span>`}</button></div>`).join('')}</section><section class="side-labels" aria-label="Card blockers"><header class="row"><h3>Blockers</h3>${btn(`blockers:${c.id}`,'Edit',undefined,'subtle')}</header><div class="side-chips">${c.blockerIds.map(id=>{const b=current(id);return `<button type="button" class="side-chip" data-action="open:${id}" aria-label="Blocker: ${attr(b?.title??'Unknown ticket')}, ${b?.completed?'done':'open'}"><i class="chip-dot color-${b?.completed?'green':'red'}"></i><span>${esc(b?.title??'Unknown ticket')}</span></button>`;}).join('')||'<span class="muted">None</span>'}</div>${state!.cards.some(t=>t.blockerIds.includes(c.id))?`<p class="muted">Blocking</p><div class="side-chips">${state!.cards.filter(t=>t.blockerIds.includes(c.id)).map(t=>`<button type="button" class="side-chip" data-action="open:${t.id}"><i class="chip-dot color-gray"></i><span>${esc(t.title)}</span></button>`).join('')}</div>`:''}</section><section class="side-labels" aria-label="Card labels"><header class="row"><h3>Labels</h3>${btn(`labels:${c.id}`,'Edit',undefined,'subtle')}</header><div class="side-chips">${boardLabels().filter(l=>c.labelIds.includes(l.id)).map(l=>`<button type="button" class="side-chip" data-action="labels:${c.id}"><i class="chip-dot color-${l.color}"></i><span>${esc(l.name||l.color)}</span></button>`).join('')}<button type="button" class="side-chip side-chip-add" data-action="labels:${c.id}">${icon('plus')}Add label</button></div></section><header class="row"><h3>Comments and activity</h3>${btn('toggle-activity',showActivity?'Hide details':'Show details',undefined,'subtle')}</header><form data-form="comment"><textarea name="body" aria-label="Write a comment" placeholder="Write a comment…" rows="3" required></textarea><button class="primary" type="submit">Comment</button></form><div class="discussion">${[...detail.comments.map(v=>({...v,kind:'comment'})),...(showActivity?detail.activity.map(v=>({...v,kind:'activity'})):[])].sort((a,b)=>b.createdAt.localeCompare(a.createdAt)||b.id.localeCompare(a.id)).map(v=>`<article class="discussion-item ${v.kind}">${avatar(v.authorId)}<div><strong>${esc(v.authorId)}</strong><time>${esc(new Date(v.createdAt).toLocaleString())}</time>${v.kind==='comment'?`<div class="comment-body markdown">${renderMarkdown(v.body)}</div>`:`<p>${esc(v.body)}</p>`}</div></article>`).join('')}</div>${detail.nextCommentsOffset!==null?btn('more-comments','Load more comments'):''}${showActivity&&detail.nextActivityOffset!==null?btn('more-activity','Load more activity'):''}</aside></div>`;
    wireForms(dialog);
    if(!open)dialog.showModal();
  }
  function cardPopup(kind:string,id:string) {
    const c=current(id)??selectedCard();if(!c)return;
    menu=kind;menuId=c.id;
    const selected=(value:string)=>c.labelIds.includes(value);
    if(kind==='labels') popup('Labels',`<form data-form="labels" data-card-id="${c.id}">${boardLabels().map(l=>`<label class="check-row"><input type="checkbox" name="label" value="${l.id}" ${selected(l.id)?'checked':''}><span class="label-chip color-${l.color}">${esc(l.name||l.color)}</span></label>`).join('')||'<p>No labels yet.</p>'}<button type="submit" class="primary">Apply labels</button></form>${btn('manage-labels','Create or edit labels','plus')}`);
    if(kind==='members')popup('Members',`<form data-form="members" data-card-id="${c.id}">${(board()?.members??[]).map(m=>`<label class="check-row"><input type="checkbox" name="member" aria-label="${attr(m)}" value="${attr(m)}" ${c.members.includes(m)?'checked':''}>${avatar(m)}${esc(m)}</label>`).join('')||'<p>Add people to the board assignment roster first.</p>'}<button type="submit" class="primary">Save members</button></form>${btn('roster','Edit assignment roster','member')}`);
    if(kind==='dates')popup('Dates',`<form data-form="dates" data-card-id="${c.id}">${field('Start date','start',c.start??'','date')}${field('Due date','due',c.due??'','date')}<div class="row"><button type="submit" class="primary">Save dates</button>${btn(`clear-dates:${c.id}`,'Remove dates')}</div></form>`);
    if(kind==='cover')popup('Cover',`<div class="color-grid">${colors.map(color=>`<button type="button" data-action="set-cover:${color}" class="color-swatch color-${color}" aria-label="${color} cover" title="${color}"></button>`).join('')}</div>${btn('clear-cover','Remove cover')}`);
    if(kind==='checklist')popup('Add checklist',`<form data-form="checklist">${field('Title','title','Checklist','text','required maxlength="200"')}<button class="primary" type="submit">Add checklist</button></form>`);
    if(kind==='attachment')popup('Attach a link',`<form data-form="attachment">${field('Link','url','','url','placeholder="https://…" required maxlength="2000"')}${field('Display name','name','','text','required maxlength="200"')}<button class="primary" type="submit">Attach</button></form>`);
    if(kind==='move')popup('Move card',`<form data-form="move" data-card-id="${c.id}"><label class="field"><span>List</span><select name="listId">${activeLists().map(l=>option(l.id,l.name,l.id===c.listId)).join('')}</select></label><label class="field"><span>Position</span><select name="beforeId">${option('','Bottom of list')}${state!.cards.filter(t=>t.listId===c.listId&&t.id!==c.id&&!t.archived).map(t=>option(t.id,`Before ${t.title}`)).join('')}</select></label><button class="primary" type="submit">Move</button></form>`);
    if(kind==='copy')popup(c.template?'Create from template':'Copy card',`<form data-form="copy" data-card-id="${c.id}">${field('Title','title',c.template?c.title:`${c.title} (copy)`,'text','required maxlength="1000"')}<label class="field"><span>Destination list</span><select name="listId">${activeLists().map(l=>option(l.id,l.name,l.id===c.listId)).join('')}</select></label><button class="primary" type="submit">${c.template?'Create card':'Copy card'}</button></form>`);
    if(kind==='card-menu'||kind==='quick')popup('Card actions',`${btn(`quick-title:${c.id}`,'Edit title','text')}${btn(`move:${c.id}`,'Move','arrow')}${btn(`copy:${c.id}`,'Copy','copy')}${btn(`labels:${c.id}`,'Edit labels','label')}${btn(`dates:${c.id}`,'Edit dates','calendar')}${btn(`cover:${c.id}`,'Change cover','board')}${btn(`template:${c.id}`,c.template?'Remove template status':'Make template','copy')}${btn(`location:${c.id}`,'Set location','location')}${btn(`copy-link:${c.id}`,'Copy card reference','copy')}${btn(`archive:${c.id}`,c.archived?'Send to board':'Archive','archive')}`);
    if(kind==='quick-title')popup('Edit title',`<form data-form="quick-title" data-card-id="${c.id}">${field('Title','title',c.title,'text','required maxlength="1000"')}<button class="primary" type="submit">Save title</button></form>`);
    if(kind==='priority')popup('Priority',`<form data-form="priority" data-card-id="${c.id}"><label class="field"><span>Priority</span><select name="priority">${option('','None',!c.priority)}${priorities.map(p=>option(p,p,p===c.priority)).join('')}</select></label><button type="submit" class="primary">Save priority</button></form>`);
    if(kind==='blockers'){const others=state!.cards.filter(t=>t.id!==c.id&&(!t.archived||c.blockerIds.includes(t.id)));popup('Blockers',`<form data-form="blockers" data-card-id="${c.id}"><p class="muted">Tickets that must be done before this one can start or finish. Only done tickets resolve a blocker.</p><div class="blocker-list">${others.map(t=>`<label class="check-row"><input type="checkbox" name="blocker" value="${t.id}" ${c.blockerIds.includes(t.id)?'checked':''}><span>${esc(t.title)}${t.completed?' (done)':''}</span></label>`).join('')||'<p>No other tickets on this board.</p>'}</div><button type="submit" class="primary">Save blockers</button></form>`);}
    if(kind==='epic'||kind==='sprint'){const name=kind==='epic'?'Epic':'Sprint';const used=[...new Set(state!.cards.map(t=>t[kind]).filter(Boolean))].sort();popup(name,`<form data-form="${kind}" data-card-id="${c.id}">${field(name,kind,c[kind],'text',`maxlength="200" list="${kind}-options" autocomplete="off"`)}<datalist id="${kind}-options">${used.map(v=>`<option value="${attr(v)}"></option>`).join('')}</datalist><p class="muted">Leave empty to clear.</p><button class="primary" type="submit">Save ${kind}</button></form>`);}
    if(kind==='location')popup('Card location',`<form data-form="location" data-card-id="${c.id}">${field('Location','location',c.location,'text','maxlength="300"')}<button class="primary" type="submit">Save location</button></form>`);
    if(kind==='task-status')popup('Task status',`<form data-form="task-status" data-card-id="${c.id}"><label class="field"><span>Status</span><select name="status">${['todo','in_progress','done','canceled'].map(s=>option(s,s.replace('_',' '),s===c.status)).join('')}</select></label>${field('Cancellation reason (required to cancel)','reason',c.cancellationReason??'','text','maxlength="2000"')}<button class="primary" type="submit">Save status</button></form><p class="muted">Task status does not change list placement. Cancellation decisions are preserved in history.</p>`);
    menu=kind;menuId=c.id;
  }
  function listMenu(id:string) {
    const l=listOf(id);if(!l)return;menuId=id;
    popup('List actions',`${btn(`add-card:${id}`,'Add card','plus')}${btn(`rename-list:${id}`,'Rename list','text')}${btn(`move-list:${id}`,'Move list','arrow')}${btn(`list-copy:${id}`,'Copy list','copy')}${btn(`list-sort:${id}`,'Sort by title','text')}${btn(`list-sort-due:${id}`,'Sort by due date','calendar')}${btn(`list-move-cards:${id}`,'Move all cards','arrow')}${btn(`list-archive-cards:${id}`,'Archive all cards','archive')}${btn(`archive-list:${id}`,l.archived?'Restore list':'Archive list','archive')}<h3>List color</h3><div class="color-grid">${colors.map(color=>`<button type="button" data-action="list-color:${id}:${color}" class="color-swatch color-${color}" aria-label="${color} list color"></button>`).join('')}${btn(`list-color:${id}:none`,'None')}</div>`);
  }
  function archiveMenu() {
    popup('Archived items',`<h3>Lists</h3>${state!.lists.filter(l=>l.archived).map(l=>`<div class="archive-item"><span>${esc(l.name)}</span>${btn(`archive-list:${l.id}`,'Restore list','archive')}</div>`).join('')||'<p class="muted">No archived lists.</p>'}<h3>Cards</h3>${state!.cards.filter(c=>c.archived).map(c=>`<div class="archive-item">${btn(`open:${c.id}`,c.title)}${btn(`archive:${c.id}`,'Restore card','archive')}</div>`).join('')||'<p class="muted">No archived cards.</p>'}`);
  }
  function labelManager() {
    popup('Board labels',`${boardLabels().map(l=>`<form data-form="edit-label" data-label-id="${l.id}" class="label-editor"><input aria-label="Label name" name="name" value="${attr(l.name)}" maxlength="80"><select aria-label="Label color" name="color">${colors.map(c=>option(c,c,c===l.color)).join('')}</select><button type="submit">Save</button>${ib(`delete-label:${l.id}`,'Delete label','close')}</form>`).join('')}<h3>Create label</h3><form data-form="new-label">${field('Label name','name','','text','maxlength="80"')}<label class="field"><span>Color</span><select name="color">${colors.map(c=>option(c,c)).join('')}</select></label><button class="primary" type="submit">Create label</button></form>`);
  }
  function automationMenu() {
    popup('Automation',`${board()!.rules.map(rule=>`<div class="rule-row"><div><strong>${esc(rule.name)}</strong><p class="muted">When moved to ${esc(listOf(rule.listId)?.name)}, ${esc(rule.action)}${rule.enabled?'':' (disabled)'}</p></div>${btn(`toggle-rule:${rule.id}`,rule.enabled?'Disable':'Enable')}${ib(`delete-rule:${rule.id}`,'Remove rule','close')}</div>`).join('')}<h3>Create rule</h3><form data-form="new-rule">${field('Rule name','name','','text','required maxlength="100"')}<label class="field"><span>When a card is moved into</span><select name="listId">${activeLists().map(l=>option(l.id,l.name)).join('')}</select></label><label class="field"><span>Then</span><select name="action">${option('complete','Mark it complete')}${option('archive','Archive it')}${option('addLabel','Add a label')}</select></label><label class="field"><span>Label (for add label)</span><select name="labelId">${option('','Select label')}${boardLabels().map(l=>option(l.id,l.name||l.color)).join('')}</select></label><button type="submit" class="primary">Create rule</button></form><p class="muted">Rules run transactionally on a list change. Runs appear in card activity.</p>`);
  }
  function boardMenu() {
    popup('Board menu',`<p class="muted">${esc(board()?.description||'A shared space for your project.')}</p>${btn('board-settings','About this board','text')}${btn('background','Change background','board')}${btn('copy-board','Copy board','copy')}${btn('manage-labels','Labels','label')}${btn('roster','Assignment roster','member')}${btn('archived','Archived items','archive')}${btn('board-activity','Board activity','comment')}${btn('automations','Automation','timeline')}${btn('archive-board',board()?.archived?'Reopen board':'Archive board','archive')}${isDefault()?btn('clear-default-board','Stop opening this board first','star'):board()?.archived?'':btn('set-default-board','Make default board','star')}${btn('delete-board','Delete board','trash','danger')}`);
  }
  function isDefault() { return !!board() && board()!.id === state?.defaultBoardId; }
  function setFilters() {
    const panel = root.querySelector('.filter-panel');
    if(!panel)return;
    search=panel.querySelector<HTMLInputElement>('[name=search]')?.value??search;
    labelFilter=panel.querySelector<HTMLSelectElement>('[name=labelFilter]')?.value??'';
    memberFilter=panel.querySelector<HTMLSelectElement>('[name=memberFilter]')?.value??'';
    completionFilter=panel.querySelector<HTMLSelectElement>('[name=completionFilter]')?.value??'';
    dueFilter=panel.querySelector<HTMLSelectElement>('[name=dueFilter]')?.value??'';
    exactMatch=panel.querySelector<HTMLInputElement>('[name=exactMatch]')?.checked??false;render();
  }
  async function clickHandler(event: Event) {
    const target=event.target as HTMLElement;
    const rangeHandle=target.closest<HTMLElement>('[data-range-edge]');if(rangeHandle){if((event as MouseEvent).detail===0)cardPopup('dates',rangeHandle.dataset.rangeCard!);return;}
    const submitButton=target.closest<HTMLButtonElement>('button[data-submit]');
    if(submitButton){const form=submitButton.closest('form')!;if(form.reportValidity())await submitHandler({target:form,preventDefault(){}} as unknown as Event);return;}
    const actionEl=target.closest<HTMLElement>('[data-action]');
    if(!actionEl){const card=target.closest<HTMLElement>('[data-card-id][draggable]');if(card&&!dragging){
      const id=card.dataset.cardId!;const mouse=event as MouseEvent;
      if(mouse.metaKey||mouse.ctrlKey||mouse.shiftKey){
        if(mouse.shiftKey&&selectionAnchor&&current(selectionAnchor)?.listId===current(id)?.listId){const ids=visibleCards().filter(c=>c.listId===current(id)?.listId).map(c=>c.id);const a=ids.indexOf(selectionAnchor),b=ids.indexOf(id);for(const key of ids.slice(Math.min(a,b),Math.max(a,b)+1))selected.add(key);}else selected.has(id)?selected.delete(id):selected.add(id);
        if(selected.size>20){selected=new Set([...selected].slice(0,20));toast('Select up to 20 cards at a time.',true);}selectionAnchor=id;render();return;
      }
      await openCard(id);
    }return;}
    const [action,id,arg]=actionEl.dataset.action!.split(':');
    if(busy)return;
    // Explicit save/discard prevents metadata actions from erasing an open content draft.
    if(dialog?.querySelector('form[data-form="card-content"][data-dirty="true"]')&&!['close-card','discard-card','close-popover','refresh','discard-refresh','help','edit-description','edit-field','format-description','preview-description'].includes(action)) {
      toast('Save your card edits before making another change.',true);return;
    }
    const c=current(id)??selectedCard();
    if(action==='discard-composer-action'){const next=menuId;const draft=root.querySelector<HTMLTextAreaElement | HTMLInputElement>('.composer textarea,.list-composer input');if(draft)draft.value='';composer='';closePopover();const button=document.createElement('button');button.dataset.action=next;await clickHandler({target:button} as unknown as Event);return;}
    const draft=root.querySelector<HTMLTextAreaElement | HTMLInputElement>('.composer textarea,.list-composer input');
    if(draft?.value.trim()&&['set-view','switch-board','create-board'].includes(action)){
      const next=actionEl.dataset.action!;popup('Unsaved card or list',`<p>You have an unfinished title. Finish adding it, or discard it before leaving.</p>${btn('discard-composer-action','Discard draft and continue',undefined,'danger')}${btn('close-popover','Keep editing')}`);menuId=next;return;
    }
    if(action==='clear-selection'){selected.clear();render();return;}
    if(action==='bulk-move'||action==='bulk-copy'){menu=action;popup(action==='bulk-copy'?'Copy selected cards':'Move selected cards',`<form data-form="bulk-cards"><input type="hidden" name="operation" value="${action==='bulk-copy'?'copy':'move'}"><label class="field"><span>Destination list</span><select name="listId">${activeLists().map(l=>option(l.id,l.name)).join('')}</select></label><button class="primary" type="submit">${action==='bulk-copy'?'Copy':'Move'} ${selected.size} cards</button></form>`);return;}
    if(action==='bulk-archive'){await execute('tracker.bulkCards',{cards:[...selected].map(id=>({id,expectedRevision:current(id)!.revision})),operation:'archive'},'Selected cards archived',()=>{selected.clear();});return;}
    if(action==='edit-description'){
      const editor=dialog?.querySelector<HTMLElement>('.description-editor'),preview=dialog?.querySelector<HTMLElement>('.description-preview');if(editor)editor.hidden=false;if(preview)preview.hidden=true;dialog?.querySelector<HTMLTextAreaElement>('[name=description]')?.focus();return;
    }
    if(action==='edit-field'){
      const textarea=dialog!.querySelector<HTMLTextAreaElement>(`textarea[name=${id}]`)!;dialog!.querySelector<HTMLElement>(`[data-preview=${id}]`)!.hidden=true;textarea.hidden=false;textarea.focus();return;
    }
    if(action==='preview-description'){
      const preview=dialog!.querySelector<HTMLElement>('.description-preview')!;preview.innerHTML=renderMarkdown(dialog!.querySelector<HTMLTextAreaElement>('[name=description]')!.value);preview.hidden=false;dialog!.querySelector<HTMLElement>('.description-editor')!.hidden=true;return;
    }
    if(action==='format-description'){
      const textarea=dialog!.querySelector<HTMLTextAreaElement>('[name=description]')!;const text=textarea.value.slice(textarea.selectionStart,textarea.selectionEnd)||'text';const replacement=id==='bold'?`**${text}**`:id==='italic'?`*${text}*`:`- ${text}`;textarea.setRangeText(replacement,textarea.selectionStart,textarea.selectionEnd,'select');textarea.dispatchEvent(new Event('input',{bubbles:true}));textarea.focus();return;
    }
    if(action==='close-popover'){closePopover();return;}
    if(action==='close-card'){closeCard();return;}
    if(action==='discard-card'){closePopover();dialog?.querySelector('form')?.removeAttribute('data-dirty');closeCard();return;}
    if(action==='open'){await openCard(id);return;}
    if(action==='complete'){await updateCard({completed:!c!.completed},c,c!.completed?'Card marked incomplete':'Card completed');return;}
    if(['labels','members','dates','cover','checklist','attachment','move','copy','card-menu','quick','quick-title','location','task-status','priority','epic','sprint','blockers'].includes(action)){cardPopup(action,id);return;}
    if(action==='copy-link'){
      popup('Card reference',`<p>Use this stable card ID with Embody tools.</p>${field('Card ID','reference',c!.id,'text','readonly')}<p class="muted">The embedded host does not expose a shareable card URL.</p>`);return;
    }
    if(action==='label-text'){labelText=!labelText;render();return;}
    if(action==='set-cover'||action==='clear-cover'){await updateCard({cover:action==='clear-cover'?null:id},current(menuId), 'Cover saved')&&closePopover();return;}
    if(action==='clear-dates'){await updateCard({start:null,due:null},c,'Dates removed')&&closePopover();return;}
    if(action==='template'){await updateCard({template:!c!.template},c,'Template updated')&&closePopover();return;}
    if(action==='archive'){
      await updateCard({archived:!c!.archived},c,c!.archived?'Card restored':'Card archived');closePopover();return;
    }
    if(action==='add-card'){closePopover();composer=id;render();return;}
    if(action==='add-list'){composer='list';render();return;}
    if(action==='composer-close'){composer='';render();return;}
    if(action==='collapse'){collapsed.has(id)?collapsed.delete(id):collapsed.add(id);render();return;}
    if(action==='list-menu'){listMenu(id);return;}
    if(action==='rename-list'){const l=listOf(id)!;menuId=id;popup('Rename list',`<form data-form="rename-list" data-list-id="${id}">${field('List name','name',l.name,'text','required maxlength="200"')}<button class="primary" type="submit">Save name</button></form>`);return;}
    if(action==='move-list'){menuId=id;popup('Move list',`<form data-form="move-list" data-list-id="${id}"><label class="field"><span>Position</span><select name="beforeId">${option('','End of board')}${activeLists().filter(l=>l.id!==id).map(l=>option(l.id,`Before ${l.name}`)).join('')}</select></label><button class="primary" type="submit">Move list</button></form>`);return;}
    if(action==='archive-list'||action==='list-color'){
      const l=listOf(id)!;await execute('tracker.updateList',{id,expectedRevision:l.revision,patch:action==='archive-list'?{archived:!l.archived}:{color:arg==='none'?null:arg}},action==='archive-list'?(l.archived?'List restored':'List archived'):'List color saved')&&closePopover();return;
    }
    if(['list-copy','list-sort','list-sort-due','list-archive-cards','list-move-cards'].includes(action)){
      const l=listOf(id)!;
      if(action==='list-move-cards'){popup('Move all cards',`<form data-form="move-all" data-list-id="${id}"><label class="field"><span>Destination list</span><select name="destinationListId">${activeLists().filter(t=>t.id!==id).map(t=>option(t.id,t.name)).join('')}</select></label><button class="primary" type="submit">Move all cards</button></form>`);return;}
      if(action==='list-archive-cards'){popup('Archive all cards?',`<p>All active cards in ${esc(l.name)} will be archived. Restore them from Archived items.</p>${btn(`confirm-archive-cards:${id}`,'Archive all cards','archive','danger')}`);return;}
      await execute('tracker.bulkList',{id,expectedRevision:l.revision,operation:action==='list-copy'?'copy':action==='list-sort'?'sortTitle':'sortDue'},'List updated')&&closePopover();return;
    }
    if(action==='confirm-archive-cards'){const l=listOf(id)!;await execute('tracker.bulkList',{id,expectedRevision:l.revision,operation:'archiveCards'},'Cards archived')&&closePopover();return;}
    if(action==='templates'){popup('Card templates',`${state!.cards.filter(c=>c.template&&!isArchived(c)).map(c=>btn(`copy:${c.id}`,c.title,'copy')).join('')||'<p>Make a card a template from its actions menu.</p>'}`);return;}
    if(action==='filter'){filterOpen=!filterOpen;render();root.querySelector<HTMLElement>('[name=search]')?.focus();return;}
    if(action==='clear-filters'){search='';labelFilter='';memberFilter='';completionFilter='';dueFilter='';render();return;}
    if(action==='views'){popup('Views',`<div class="view-options">${Object.entries(viewNames).map(([key,label])=>btn(`set-view:${key}`,label,key,view===key?'selected':'')).join('')}</div>`);return;}
    if(action==='set-view'){view=id as View;closePopover();composer='';render();return;}
    if(action==='boards'){popup('Your boards',`${state!.boards.map(b=>`<button type="button" data-action="switch-board:${b.id}" class="board-option ${b.id===board()?.id?'selected':''}"><span class="board-thumbnail background-${b.background}"></span>${esc(b.name)}${b.archived?' (archived)':''}${b.id===state!.defaultBoardId?'<span class="badge complete default-badge">Default</span>':''}</button>`).join('')}${state!.boardsTruncated?'<p>More boards exist. Open one by project ID through the agent.</p>':''}${btn('create-board','Create a new board','plus')}`);return;}
    if(action==='switch-board'){
      remember();busy=true;try{await load(id,true);selected.clear();restore(id);closePopover();render();toast('Board opened');}catch(error){toast((error as Error).message,true);}finally{busy=false;}return;
    }
    if(action==='create-board'){popup('Create board',`<form data-form="create-board">${field('Board title','name','','text','required maxlength="200" placeholder="e.g. Product launch"')}<button class="primary" type="submit">Create board</button></form>`);return;}
    if(action==='star'){const key=board()?.id;if(key){starred.has(key)?starred.delete(key):starred.add(key);render();}return;}
    if(action==='board-menu'){boardMenu();return;}
    if(action==='board-settings'){popup('About this board',`<form data-form="board-settings">${field('Board title','name',board()?.name,'text','required maxlength="200"')}<label class="field"><span>Description</span><textarea name="description" rows="5" maxlength="10000">${esc(board()?.description)}</textarea></label><button class="primary" type="submit">Save board</button></form>`);return;}
    if(action==='copy-board'){popup('Copy board',`<form data-form="copy-board">${field('Board title','name',`${board()!.name} (copy)`,'text','required maxlength="200"')}<p class="muted">Copies active lists and card content into a fresh board without discussion, assignments or completion.</p><button type="submit" class="primary">Copy board</button></form>`);return;}
    if(action==='background'){popup('Change background',`<div class="background-grid">${['purple','blue','green','orange','slate'].map(bg=>`<button type="button" data-action="set-background:${bg}" class="background-swatch background-${bg}" aria-label="${bg} background"></button>`).join('')}</div>`);return;}
    if(action==='set-background'){await execute('tracker.updateBoard',{id:board()!.id,patch:{background:id}},'Background saved')&&closePopover();return;}
    if(action==='archive-board'||action==='reopen-board'){await execute('tracker.updateBoard',{id:board()!.id,patch:{archived:!board()!.archived}},board()!.archived?'Board reopened':'Board archived')&&closePopover();return;}
    if(action==='archived'){archiveMenu();return;}
    if(action==='set-default-board'||action==='clear-default-board'){await execute('tracker.setDefaultBoard',{projectId:action==='set-default-board'?board()!.id:null},action==='set-default-board'?'This board now opens first':'Default board cleared')&&closePopover();return;}
    if(action==='delete-board'){const b=board()!;const cards=state!.cards.length,lists=state!.lists.length;popup('Delete board?',`<form data-form="delete-board"><p>Permanently delete <strong>${esc(b.name)}</strong> with its ${lists} ${lists===1?'list':'lists'}, ${cards} ${cards===1?'card':'cards'}, comments and activity. This cannot be undone.${isDefault()?' It is the default board, so the workspace will open another board first.':''}</p><p class="muted">To keep its history, archive the board instead.</p>${field('Type the board name to confirm','confirm','','text',`required autocomplete="off" aria-describedby="delete-board-hint"`)}<p id="delete-board-hint" class="muted">${esc(b.name)}</p><div class="row"><button type="submit" class="danger">Delete board</button>${btn('close-popover','Cancel')}</div></form>`);return;}
    if(action==='manage-labels'){labelManager();return;}
    if(action==='roster'){popup('Assignment roster',`<p class="muted">Names or actor IDs available for card assignment. This roster does not grant access or send invitations.</p><form data-form="roster"><label class="field"><span>One person per line</span><textarea name="members" rows="6" maxlength="5000">${esc(board()?.members.join('\n'))}</textarea></label><button class="primary" type="submit">Save roster</button></form>`);return;}
    if(action==='delete-label'){
      const used=state!.cards.some(c=>c.labelIds.includes(id));if(used){toast('Remove this label from its cards before deleting it.',true);return;}
      await execute('tracker.updateBoard',{id:board()!.id,patch:{labels:boardLabels().filter(l=>l.id!==id)}},'Label deleted')&&labelManager();return;
    }
    if(action==='board-activity'){
      const events=await call('tracker.getBoardActivity',{projectId:board()!.id}) as {items:{taskId:string;body:string;authorId:string;createdAt:string}[];nextOffset:number|null};
      popup('Board activity',events.items.map(item=>`<article class="discussion-item">${avatar(item.authorId)}<div><strong>${esc(item.authorId)}</strong><time>${esc(new Date(item.createdAt).toLocaleString())}</time><p>${esc(item.body)}</p>${btn(`open:${item.taskId}`,current(item.taskId)?.title??'Open card')}</div></article>`).join('')||'<p>No activity yet.</p>');return;
    }
    if(action==='automations'){automationMenu();return;}
    if(action==='toggle-rule'||action==='delete-rule'){
      const rules=board()!.rules.filter(r=>action!=='delete-rule'||r.id!==id).map(r=>r.id===id?{...r,enabled:!r.enabled}:r);
      await execute('tracker.updateBoard',{id:board()!.id,patch:{rules}},'Automation saved')&&automationMenu();return;
    }
    if(action==='toggle-activity'){showActivity=!showActivity;renderDetail();return;}
    if(action==='more-comments'||action==='more-activity'){
      const stream=action==='more-comments'?'comments':'activity';const offset=stream==='comments'?detail!.nextCommentsOffset:detail!.nextActivityOffset;
      if(offset!==null){const page=await call('tracker.getCard',{id:detail!.card.id,[`${stream}Offset`]:offset}) as Detail;detail![stream].push(...page[stream]);if(stream==='comments')detail!.nextCommentsOffset=page.nextCommentsOffset;else detail!.nextActivityOffset=page.nextActivityOffset;renderDetail();}return;
    }
    if(action==='delete-checklist'){const card=selectedCard()!;popup('Remove checklist?',`<p>This will remove its items and progress.</p>${btn(`confirm-delete-checklist:${id}`,'Remove checklist',undefined,'danger')}`);return;}
    if(action==='confirm-delete-checklist'){await updateCard({checklists:selectedCard()!.checklists.filter(c=>c.id!==id)})&&closePopover();return;}
    if(action==='remove-attachment'){await updateCard({attachments:selectedCard()!.attachments.filter(a=>a.id!==id)});return;}
    if(action==='delete-item'||action==='item-up'||action==='edit-item'){
      const card=selectedCard()!,check=card.checklists.find(c=>c.items.some(i=>i.id===id))!;
      if(action==='edit-item'){popup('Edit checklist item',`<form data-form="edit-item" data-item-id="${id}">${field('Item','text',check.items.find(i=>i.id===id)!.text,'text','required maxlength="1000"')}<button class="primary" type="submit">Save item</button></form>`);return;}
      const updated=structuredClone(card.checklists);const list=updated.find(c=>c.id===check.id)!;const i=list.items.findIndex(t=>t.id===id);
      if(action==='delete-item')list.items.splice(i,1);else if(i>0)[list.items[i-1],list.items[i]]=[list.items[i],list.items[i-1]];
      await updateCard({checklists:updated});return;
    }
    if(action.startsWith('month-')){if(action==='month-today')month=new Date();else if(view==='timeline'&&timelineScale==='week')month=new Date(month.getFullYear(),month.getMonth(),month.getDate()+(action==='month-next'?7:-7));else month=new Date(month.getFullYear(),month.getMonth()+(action==='month-next'?1:-1)*(view==='timeline'&&timelineScale==='quarter'?3:1),1);render();return;}
    if(action==='refresh'||action==='discard-refresh'){
      if(action==='refresh'&&dialog?.querySelector('[data-dirty="true"]')){popup('Refresh board?',`<p>Refreshing will discard your unsaved edits.</p>${btn('discard-refresh','Discard edits and refresh',undefined,'danger')}${btn('close-popover','Keep editing')}`);return;}
      try{await load(board()?.id,true);await refreshCard();uncertain=false;closePopover();render();if(detail)renderDetail();toast('Board refreshed');}catch(error){toast((error as Error).message,true);}return;
    }
    if(action==='help')popup('Keyboard shortcuts',`<dl class="shortcuts"><dt>Enter</dt><dd>Open focused card</dd><dt>Esc</dt><dd>Close menu or card; cancel drag</dd><dt>F</dt><dd>Open filters</dd><dt>X</dt><dd>Clear filters</dd><dt>Q</dt><dd>Filter cards assigned to you</dd><dt>E</dt><dd>Quick edit the hovered card</dd><dt>N</dt><dd>Add a card to the first list</dd><dt>?</dt><dd>Show this help</dd></dl>`);
  }
  async function submitHandler(event:Event) {
    const form=event.target as HTMLFormElement;if(!form.matches('form[data-form]'))return;event.preventDefault();if(busy)return;
    const values=new FormData(form);const value=(name:string)=>String(values.get(name)??'');const kind=form.dataset.form;
    const id=form.dataset.cardId??menuId;const card=current(id)??selectedCard();const l=listOf(form.dataset.listId??'');
    if(kind!=='card-content'&&dialog?.querySelector('form[data-form="card-content"][data-dirty="true"]')){toast('Save your card edits before making another change.',true);return;}
    if(kind==='bulk-cards'){const list=listOf(value('listId'))!;await execute('tracker.bulkCards',{cards:[...selected].map(id=>({id,expectedRevision:current(id)!.revision})),operation:value('operation'),listId:list.id,expectedListRevision:list.revision,beforeId:null},'Selected cards updated',()=>{selected.clear();closePopover();});return;}
    if(kind==='new-card'){
      const titles=value('title').split('\n').map(s=>s.trim()).filter(Boolean);
      if(titles.length>1){popup('Create multiple cards?',`<p>Paste contains ${titles.length} lines.</p><form data-form="paste-cards" data-list-id="${form.dataset.listId}"><input type="hidden" name="titles" value="${attr(JSON.stringify(titles))}"><button class="primary" type="submit">Create ${titles.length} cards</button></form>${btn('close-popover','Keep as one card')}`);return;}
      await execute('tracker.createCard',{listId:form.dataset.listId,title:value('title').trim()},'Card added',()=>{form.reset();});return;
    }
    if(kind==='paste-cards'){
      // One atomic action avoids a partial paste or blind mutation retries.
      await execute('tracker.createCards',{listId:form.dataset.listId,titles:JSON.parse(value('titles'))},'Cards added',()=>{const draft=root.querySelector<HTMLTextAreaElement>('.composer textarea');if(draft)draft.value='';})&&closePopover();return;
    }
    if(kind==='new-list'){await execute('tracker.createList',{projectId:board()!.id,name:value('name')},'List added',()=>{composer='';});return;}
    if(kind==='delete-board'){
      const b=board()!;if(value('confirm').trim()!==b.name.trim()){toast('Type the board name exactly to delete it.',true);return;}
      await execute('tracker.deleteBoard',{id:b.id,expectedRevision:b.revision},`Deleted ${b.name}`,()=>{if(board())restore(board()!.id);closePopover();});return;
    }
    if(kind==='copy-board'){await execute('tracker.copyBoard',{id:board()!.id,name:value('name')},'Board copied',async r=>{remember();await load(r.id);restore(r.id);closePopover();});return;}
    if(kind==='create-board'){
      await execute('tracker.createBoard',{name:value('name')},'Board created',async r=>{remember();await call('tracker.prepareBoard',{projectId:r.id});await load(r.id);restore(r.id);closePopover();});return;
    }
    if(kind==='rename-list'){await execute('tracker.updateList',{id:l!.id,expectedRevision:l!.revision,patch:{name:value('name')}},'List renamed')&&closePopover();return;}
    if(kind==='move-list'){await execute('tracker.moveList',{id:l!.id,expectedRevision:l!.revision,beforeId:value('beforeId')||null},'List moved')&&closePopover();return;}
    if(kind==='move-all'){await execute('tracker.bulkList',{id:l!.id,expectedRevision:l!.revision,operation:'moveCards',destinationListId:value('destinationListId')},'Cards moved')&&closePopover();return;}
    if(kind==='card-content'){await updateCard({title:value('title'),description:value('description'),plan:value('plan'),definitionOfDone:value('definitionOfDone')},selectedCard());return;}
    if(kind==='blockers'){await updateCard({blockerIds:values.getAll('blocker')},card,'Blockers saved')&&closePopover();return;}
    if(kind==='epic'||kind==='sprint'){await updateCard({[kind]:value(kind)},card)&&closePopover();return;}
    if(kind==='comment'){await execute('tracker.addComment',{taskId:detail!.card.id,body:value('body')},'Comment added');return;}
    if(kind==='priority'){await updateCard({priority:value('priority')||null},card)&&closePopover();return;}
    if(kind==='quick-title'||kind==='location'){await updateCard({[kind==='quick-title'?'title':'location']:value(kind==='quick-title'?'title':'location')},card)&&closePopover();return;}
    if(kind==='labels'){await updateCard({labelIds:values.getAll('label')},card,'Labels saved')&&closePopover();return;}
    if(kind==='members'){await updateCard({members:values.getAll('member')},card,'Members saved')&&closePopover();return;}
    if(kind==='dates'){await updateCard({start:value('start')||null,due:value('due')||null},card,'Dates saved')&&closePopover();return;}
    if(kind==='move'){const dest=listOf(value('listId'))!;await execute('tracker.moveCard',{id:card!.id,expectedRevision:card!.revision,listId:dest.id,expectedListRevision:dest.revision,beforeId:value('beforeId')||null},'Card moved')&&closePopover();return;}
    if(kind==='copy'){await execute('tracker.copyCard',{id:card!.id,listId:value('listId'),title:value('title')},'Card copied')&&closePopover();return;}
    if(kind==='checklist'){await updateCard({checklists:[...selectedCard()!.checklists,{id:uid(),title:value('title'),items:[]}]})&&closePopover();return;}
    if(kind==='checklist-item'){
      const checks=structuredClone(selectedCard()!.checklists);checks.find(c=>c.id===form.dataset.checklistId)!.items.push({id:uid(),text:value('text'),complete:false});await updateCard({checklists:checks});return;
    }
    if(kind==='edit-item'){const checks=structuredClone(selectedCard()!.checklists);checks.flatMap(c=>c.items).find(i=>i.id===form.dataset.itemId)!.text=value('text');await updateCard({checklists:checks})&&closePopover();return;}
    if(kind==='attachment'){await updateCard({attachments:[...selectedCard()!.attachments,{id:uid(),name:value('name'),url:value('url')}]})&&closePopover();return;}
    if(kind==='new-rule'){const rules=[...board()!.rules,{id:uid(),name:value('name'),listId:value('listId'),action:value('action'),labelId:value('labelId')||null,enabled:true}];await execute('tracker.updateBoard',{id:board()!.id,patch:{rules}},'Automation created')&&automationMenu();return;}
    if(kind==='board-settings'){await execute('tracker.updateBoard',{id:board()!.id,patch:{name:value('name'),description:value('description')}},'Board saved')&&closePopover();return;}
    if(kind==='roster'){await execute('tracker.updateBoard',{id:board()!.id,patch:{members:[...new Set(value('members').split('\n').map(s=>s.trim()).filter(Boolean))]}},'Assignment roster saved')&&closePopover();return;}
    if(kind==='new-label'||kind==='edit-label'){
      const label={id:kind==='new-label'?uid():form.dataset.labelId!,name:value('name'),color:value('color')};
      const labels=kind==='new-label'?[...boardLabels(),label]:boardLabels().map(l=>l.id===label.id?label:l);
      await execute('tracker.updateBoard',{id:board()!.id,patch:{labels}},'Labels saved')&&labelManager();return;
    }
    if(kind==='task-status'){await execute('tracker.moveTask',{id:card!.id,status:value('status'),expectedStatus:card!.status,cancellationReason:value('reason')},'Task status saved')&&closePopover();return;}
  }
  async function changeHandler(event:Event) {
    const target=event.target as HTMLInputElement;
    if(target.name==='timelineScale'){timelineScale=target.value as typeof timelineScale;render();return;}
    if(target.closest('.filter-panel')){if(target.name!=='search')setFilters();return;}
    if(target.matches('input[data-item-id]')){
      if(dialog?.querySelector('form[data-form="card-content"][data-dirty="true"]')){target.checked=!target.checked;toast('Save your card edits before changing the checklist.',true);return;}
      const checks=structuredClone(selectedCard()!.checklists);checks.flatMap(c=>c.items).find(i=>i.id===target.dataset.itemId)!.complete=target.checked;await updateCard({checklists:checks});return;
    }
    if(target.matches('[data-form=move] select[name=listId]')){
      const form=target.closest('form')!;const select=form.querySelector<HTMLSelectElement>('[name=beforeId]')!;
      select.innerHTML=option('','Bottom of list')+state!.cards.filter(t=>t.listId===target.value&&t.id!==form.dataset.cardId&&!t.archived).map(t=>option(t.id,`Before ${t.title}`)).join('');
    }
  }
  async function placeCard(card:WorkspaceCard,listId:string,beforeId:string|null) {
    const destination=listOf(listId)!;const snapshot=structuredClone(state!);
    const ids=selected.has(card.id)?[...selected]:[card.id];
    if(ids.includes(beforeId??''))return;
    const input=ids.length===1?{id:card.id,expectedRevision:card.revision,listId,expectedListRevision:destination.revision,beforeId}:{cards:ids.map(id=>({id,expectedRevision:current(id)!.revision})),operation:'move',listId,expectedListRevision:destination.revision,beforeId};
    const rows=state!.cards.filter(c=>c.listId===listId&&!ids.includes(c.id));const index=beforeId?rows.findIndex(c=>c.id===beforeId):rows.length;
    rows.splice(index<0?rows.length:index,0,...ids.map(id=>current(id)!));rows.forEach((c,i)=>{c.listId=listId;c.position=(i+1)*1024;});state!.cards.sort((a,b)=>a.position-b.position||a.id.localeCompare(b.id));render();
    const saved=await execute(ids.length===1?'tracker.moveCard':'tracker.bulkCards',input,'Card moved',()=>{selected.clear();});
    if(!saved){state=snapshot;render();}
  }
  function clearDrag() {
    dragging=undefined;dragBefore=null;dropList='';cancelAnimationFrame(scrollFrame);scrollFrame=0;
    root.querySelectorAll('.dragging,.drop-target,.drop-before').forEach(el=>el.classList.remove('dragging','drop-target','drop-before'));
  }
  let edgeX=0,edgeY=0,edgeList:HTMLElement|null=null;
  function autoScroll() { const canvas=root.querySelector<HTMLElement>('.board-canvas');if(!dragging)return;if(canvas)canvas.scrollLeft+=edgeX;if(edgeList)edgeList.scrollTop+=edgeY;scrollFrame=requestAnimationFrame(autoScroll); }
  root.addEventListener('dragstart',event=>{
    if(busy||board()?.archived||uncertain){event.preventDefault();return;}
    if(root.querySelector<HTMLTextAreaElement>('.composer textarea')?.value.trim()){event.preventDefault();toast('Finish adding your card before dragging.',true);return;}
    const target=event.target as HTMLElement;const timeline=target.closest<HTMLElement>('[data-timeline-card]');if(target.closest('.timeline-resize')){event.preventDefault();return;}const card=target.closest<HTMLElement>('[data-board-card]');const list=target.closest<HTMLElement>('[data-list-drag]');
    if(card)dragging={kind:'card',id:card.dataset.boardCard!};else if(timeline)dragging={kind:'card',id:timeline.dataset.timelineCard!};else if(list)dragging={kind:'list',id:list.dataset.listDrag!};else{event.preventDefault();return;}
    if(filtersActive()&&dragging.kind==='list'){toast('Clear filters before reordering lists.',true);event.preventDefault();clearDrag();return;}
    event.dataTransfer?.setData('text/plain',dragging.id);if(event.dataTransfer)event.dataTransfer.effectAllowed='move';
    (card??list??timeline)!.classList.add('dragging');toast(`Moving ${dragging.kind}. Press Escape to cancel.`);
  });
  root.addEventListener('dragover',event=>{
    if(!dragging)return;event.preventDefault();const target=event.target as HTMLElement;
    root.querySelectorAll('.drop-target,.drop-before').forEach(el=>el.classList.remove('drop-target','drop-before'));
    const canvas=root.querySelector('.board-canvas');if(canvas){const r=canvas.getBoundingClientRect();edgeX=event.clientX<r.left+45?-12:event.clientX>r.right-45?12:0;}
    edgeList=target.closest<HTMLElement>('.list-cards');if(edgeList){const r=edgeList.getBoundingClientRect();edgeY=event.clientY<r.top+45?-10:event.clientY>r.bottom-45?10:0;}else edgeY=0;
    if(!scrollFrame)scrollFrame=requestAnimationFrame(autoScroll);
    const track=target.closest<HTMLElement>('.timeline-track');if(track){track.classList.add('drop-target');return;}
    const date=target.closest<HTMLElement>('[data-drop-date]');if(date){date.classList.add('drop-target');return;}
    const list=target.closest<HTMLElement>('.list');if(!list)return;
    if(dragging.kind==='list'){
      const r=list.getBoundingClientRect();const next=list.nextElementSibling as HTMLElement|null;
      dragBefore=event.clientX>r.left+r.width/2?next?.dataset.listId??null:list.dataset.listId!;list.classList.add('drop-target');return;
    }
    dropList=list.dataset.listId!;list.classList.add('drop-target');
    const card=target.closest<HTMLElement>('[data-board-card]');dragBefore=null;
    if(card&&card.dataset.boardCard!==dragging.id){const r=card.getBoundingClientRect();const next=card.nextElementSibling as HTMLElement|null;dragBefore=event.clientY>r.top+r.height/2?next?.dataset.boardCard??null:card.dataset.boardCard!;}
    if(dragBefore)root.querySelector(`[data-board-card="${dragBefore}"]`)?.classList.add('drop-before');
  });
  root.addEventListener('drop',event=>{
    if(!dragging)return;event.preventDefault();const drag=dragging,before=dragBefore,listId=dropList;
    const track=(event.target as HTMLElement).closest<HTMLElement>('.timeline-track');
    const date=(event.target as HTMLElement).closest<HTMLElement>('[data-drop-date]')?.dataset.dropDate;clearDrag();
    if(track&&drag.kind==='card'){
      const c=current(drag.id)!;if(!c.due)return;
      const rect=track.getBoundingClientRect(),offset=Math.max(0,Math.min(Number(track.dataset.rangeDays)-1,Math.floor((event.clientX-rect.left)/rect.width*Number(track.dataset.rangeDays))));
      const start=Date.parse(`${track.dataset.rangeStart}T12:00Z`)+offset*86400000;
      const duration=Date.parse(`${c.due}T12:00Z`)-Date.parse(`${c.start??c.due}T12:00Z`);
      void updateCard({start:new Date(start).toISOString().slice(0,10),due:new Date(start+duration).toISOString().slice(0,10)},c,'Date range moved');return;
    }
    if(date&&drag.kind==='card'){const c=current(drag.id)!;void updateCard({due:date,...(c.start&&c.start>date?{start:date}:{})},c,'Due date updated');return;}
    if(drag.kind==='list'){const l=listOf(drag.id)!;void execute('tracker.moveList',{id:l.id,expectedRevision:l.revision,beforeId:before},'List moved');return;}
    if(!listId)return;
    const c=current(drag.id)!,dest=listOf(listId)!;
    // Keep the drop preview until the authoritative read confirms placement.
    void placeCard(c,listId,before);
  });
  root.addEventListener('pointerdown',event=>{
    const handle=(event.target as HTMLElement).closest<HTMLButtonElement>('[data-range-edge]');if(!handle||busy||uncertain)return;
    event.preventDefault();const c=current(handle.dataset.rangeCard!)!,track=handle.closest<HTMLElement>('.timeline-track')!,bar=handle.closest<HTMLElement>('.timeline-bar')!;
    const rect=track.getBoundingClientRect(),days=Number(track.dataset.rangeDays),origin=Date.parse(`${track.dataset.rangeStart}T12:00Z`);
    let start=c.start??c.due!,due=c.due!;handle.setPointerCapture(event.pointerId);
    const move=(e:PointerEvent)=>{
      const offset=Math.round((e.clientX-rect.left)/rect.width*days),value=new Date(origin+offset*86400000).toISOString().slice(0,10);
      if(handle.dataset.rangeEdge==='start')start=value>due?due:value;else due=value<start?start:value;
      const from=(Date.parse(`${start}T12:00Z`)-origin)/86400000,to=(Date.parse(`${due}T12:00Z`)-origin)/86400000;
      bar.style.left=`${from/days*100}%`;bar.style.width=`${Math.max(1,to-from+1)/days*100}%`;handle.title=`${start} – ${due}`;
    };
    const cleanup=()=>{handle.removeEventListener('pointermove',move);handle.removeEventListener('pointerup',up);handle.removeEventListener('pointercancel',cancel);};
    const up=()=>{cleanup();void updateCard({start,due},c,'Date range updated');};
    const cancel=()=>{cleanup();render();};
    handle.addEventListener('pointermove',move);handle.addEventListener('pointerup',up,{once:true});handle.addEventListener('pointercancel',cancel,{once:true});
  });
  root.addEventListener('dragend',clearDrag);
  root.addEventListener('dragleave',event=>{if(!root.contains(event.relatedTarget as Node)){edgeX=edgeY=0;}});
  root.addEventListener('mouseover',e=>{lastHover=(e.target as HTMLElement).closest<HTMLElement>('[data-board-card]')?.dataset.boardCard??'';});
  root.addEventListener('click',event=>{void clickHandler(event).catch(error=>toast((error as Error).message,true));});
  root.addEventListener('submit',event=>{void submitHandler(event).catch(error=>toast((error as Error).message,true));});
  root.addEventListener('change',event=>{void changeHandler(event).catch(error=>toast((error as Error).message,true));});
  let searchTimer: ReturnType<typeof setTimeout>;
  root.addEventListener('input',event=>{
    const input=event.target as HTMLInputElement;if(!['search','globalSearch'].includes(input.name))return;
    search=input.value;clearTimeout(searchTimer);searchTimer=setTimeout(()=>{const name=input.name;const cursor=input.selectionStart;render();const next=root.querySelector<HTMLInputElement>(`[name="${name}"]`);next?.focus();if(cursor!==null&&next?.type!=='search')next?.setSelectionRange(cursor,cursor);},250);
  });
  document.addEventListener('keydown',event=>{
    const target=event.target as HTMLElement;
    if(event.key==='Escape'&&dragging){event.preventDefault();clearDrag();toast('Move canceled');return;}
    const form=target.closest<HTMLFormElement>('form[data-form]');
    if(event.key==='Enter'&&!event.shiftKey&&form&&(target.matches('input:not([type=checkbox])')||form.dataset.form==='new-card')){
      event.preventDefault();if(form.reportValidity())void submitHandler({target:form,preventDefault(){}} as unknown as Event);return;
    }
    if(target.matches('input,textarea,select,[contenteditable=true]')||event.metaKey||event.ctrlKey||event.altKey)return;
    if(event.key==='Enter'&&target.matches('[data-board-card]')){event.preventDefault();void openCard(target.dataset.boardCard!);return;}
    if(event.key==='Escape'&&selected.size&&!dialog&&!popover){selected.clear();render();return;}
    if(dialog||popover||busy)return;
    const action=event.key==='f'?'filter':event.key==='x'?'clear-filters':event.key==='?'?'help':event.key==='e'&&lastHover?`quick:${lastHover}`:event.key==='n'&&activeLists().length?`add-card:${activeLists()[0].id}`:'';
    if(event.key==='q'){memberFilter=memberFilter?'':state?.actorId??'';filterOpen=true;render();event.preventDefault();return;}
    if(action){event.preventDefault();const button=document.createElement('button');button.dataset.action=action;void clickHandler({target:button} as unknown as Event);}
  });
  app.ontoolresult=result=>{
    if(initialized){toast('New result available. Refresh the board to load it.');return;}initialized=true;
    const text=result.content?.find(c=>c.type==='text');let props: any;
    try{props=result.structuredContent??(text?.type==='text'?JSON.parse(text.text ?? '{}'):{});}catch{props={};}
    busy=true;void load(props?.projectId??props?.board?.id,true).then(()=>{busy=false;if(board())restore(board()!.id);render();toast('Board connected');}).catch(error=>toast((error as Error).message,true)).finally(()=>{busy=false;});
  };
  app.onhostcontextchanged=context=>{if(context.theme)root.dataset.hostTheme=context.theme;};
  app.onteardown=()=>{disposed=true;clearDrag();clearTimeout(searchTimer);clearTimeout(preferenceTimer);dialog?.remove();popover?.remove();return Promise.resolve({});};
  try{await app.connect();}catch{toast('Host unavailable. Reopen the board from the Kanban tool.',true);}
  return {dispose:()=>{disposed=true;clearDrag();void app.close();}};
}
