import { it, expect } from 'vitest';
import { chromium } from 'playwright';
import { startDragFixture } from './fixture.mjs';

async function setup(width=1200) {
  const fixture=await startDragFixture();
  const browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'})});
  const page=await browser.newPage({viewport:{width,height:950}});page.setDefaultTimeout(7000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(fixture.url);const frame=page.frameLocator('iframe');
  await expect.poll(()=>frame.locator('[data-board-card]').count()).toBe(2);
  const ready=()=>expect.poll(()=>frame.locator('main').getAttribute('aria-busy')).toBeNull();
  await ready();
  return {fixture,browser,page,frame,errors,ready,close:async()=>{await browser.close();await fixture.close();}};
}
const stateCard=async(fixture,title)=>(await fixture.state()).workspace.cards.find(c=>c.title===title);
const fullCard=async(fixture,title)=>fixture.call('tracker.getCard',{id:(await stateCard(fixture,title)).id}).then(r=>r.card);

it('creates and reorders cards and lists, opens detail, saves content, and separates completion from placement',async()=>{
  const t=await setup();const {frame,fixture,ready}=t;
  try {
    const todo=frame.locator('.list').filter({has:frame.getByRole('button',{name:'To do',exact:true})});
    await todo.getByRole('button',{name:'Add a card',exact:true}).click();
    await todo.getByRole('textbox',{name:'Card title',exact:true}).fill('New launch task');
    await todo.getByRole('button',{name:'Add card',exact:true}).click();
    await expect.poll(async()=>!!await stateCard(fixture,'New launch task')).toBe(true);await ready();
    await frame.getByRole('button',{name:'Cancel adding card'}).click();
    await frame.getByRole('button',{name:'Add another list',exact:true}).click();
    await frame.getByLabel('List name',{exact:true}).fill('Review');
    await frame.getByRole('button',{name:'Add list',exact:true}).click();
    await expect.poll(async()=>(await fixture.state()).workspace.lists.some(l=>l.name==='Review')).toBe(true);await ready();
    const card=()=>frame.locator('[data-board-card]').filter({has:frame.getByRole('heading',{name:'New launch task',exact:true})});
    await card().getByRole('button',{name:'Quick edit: New launch task',exact:true}).click();
    await frame.getByRole('button',{name:'Move',exact:true}).click();
    const list=(await fixture.state()).workspace.lists.find(l=>l.name==='In progress');
    await frame.getByRole('dialog',{name:'Move card',exact:true}).getByLabel('List',{exact:true}).selectOption(list.id);
    await frame.getByRole('dialog',{name:'Move card',exact:true}).getByRole('button',{name:'Move',exact:true}).click();
    await expect.poll(async()=>(await stateCard(fixture,'New launch task')).listId).toBe(list.id);await ready();
    await card().click();
    const dialog=frame.getByRole('dialog',{name:'Card details',exact:true});
    await dialog.getByRole('button',{name:'Edit description',exact:true}).click();
    await dialog.getByRole('textbox',{name:'Description',exact:true}).fill('All the details belong here.');
    await dialog.getByRole('button',{name:'Save card',exact:true}).click();
    await expect.poll(async()=>(await stateCard(fixture,'New launch task')).description).toBe('All the details belong here.');await ready();
    await dialog.getByRole('button',{name:'Mark card complete',exact:true}).click();
    await expect.poll(async()=>(await stateCard(fixture,'New launch task')).completed).toBe(true);await ready();
    expect((await stateCard(fixture,'New launch task')).listId).toBe(list.id);
    await dialog.getByRole('button',{name:'Close card',exact:true}).click();
    const done=frame.locator('[data-board-status=done]');
    await card().dragTo(done,{targetPosition:{x:80,y:70}});
    await expect.poll(async()=>(await stateCard(fixture,'New launch task')).listId).toBe((await fixture.state()).workspace.lists.find(l=>l.legacyStatus==='done').id);await ready();
    expect((await stateCard(fixture,'New launch task')).completed).toBe(true);
    expect(t.errors).toEqual([]);
  }catch(error){console.error(JSON.stringify({state:await fixture.state(),errors:t.errors,body:await frame.locator('body').innerText()},null,2));throw error;}finally{await t.close();}
});

it('saves checklists, dates, labels, comments and archive/restore and preserves rejected drafts',async()=>{
  const t=await setup();const {frame,fixture,ready}=t;
  try{
    const card=title=>frame.locator('[data-board-card]').filter({has:frame.getByRole('heading',{name:title,exact:true})});
    await card('Draggable fixture').click();let dialog=frame.getByRole('dialog',{name:'Card details',exact:true});
    await dialog.getByRole('button',{name:'Checklist',exact:true}).click();
    await frame.getByRole('dialog',{name:'Add checklist',exact:true}).getByLabel('Title',{exact:true}).fill('Release checks');
    await frame.getByRole('button',{name:'Add checklist',exact:true}).click();
    await expect.poll(async()=>(await fullCard(fixture,'Draggable fixture')).checklists.length).toBe(1);await ready();
    await dialog.getByRole('textbox',{name:'New checklist item',exact:true}).fill('Verify the release');
    await dialog.getByRole('button',{name:'Add',exact:true}).click();
    await expect.poll(async()=>(await fullCard(fixture,'Draggable fixture')).checklists[0].items.length).toBe(1);await ready();
    await dialog.getByRole('checkbox',{name:'Verify the release',exact:true}).check();
    await expect.poll(async()=>(await fullCard(fixture,'Draggable fixture')).checklists[0].items[0].complete).toBe(true);await ready();
    await dialog.getByRole('button',{name:'Dates',exact:true}).click();
    await frame.getByLabel('Start date',{exact:true}).fill('2026-10-01');await frame.getByLabel('Due date',{exact:true}).fill('2026-10-30');
    await frame.getByRole('button',{name:'Save dates',exact:true}).click();
    await expect.poll(async()=>(await stateCard(fixture,'Draggable fixture')).due).toBe('2026-10-30');await ready();
    await dialog.getByRole('textbox',{name:'Write a comment',exact:true}).fill('Ready for review.');
    await dialog.getByRole('button',{name:'Comment',exact:true}).click();
    await expect.poll(async()=>(await fixture.state()).comments.some(c=>c.data.body==='Ready for review.')).toBe(true);await ready();
    await dialog.getByRole('button',{name:'Card actions',exact:true}).click();await frame.getByRole('button',{name:'Archive',exact:true}).click();
    await expect.poll(async()=>(await stateCard(fixture,'Draggable fixture')).archived).toBe(true);await ready();
    await dialog.getByRole('button',{name:'Close card',exact:true}).click();
    await frame.getByRole('button',{name:'Board menu',exact:true}).click();await frame.getByRole('button',{name:'Archived items',exact:true}).click();await frame.getByRole('button',{name:'Restore card',exact:true}).click();
    await expect.poll(async()=>(await stateCard(fixture,'Draggable fixture')).archived).toBe(false);await ready();
    await card('Protected fixture').click();dialog=frame.getByRole('dialog',{name:'Card details',exact:true});
    await dialog.getByRole('button',{name:'Mark card complete',exact:true}).click();
    await expect.poll(()=>frame.locator('#connection').innerText()).toContain('Protected fixture cannot be completed');
    expect((await stateCard(fixture,'Protected fixture')).completed).toBe(false);
    await dialog.getByRole('button',{name:'Edit description',exact:true}).click();
    await dialog.getByRole('textbox',{name:'Description',exact:true}).fill('Keep this unsaved draft');
    await dialog.getByRole('button',{name:'Close card',exact:true}).click();
    await frame.getByRole('button',{name:'Keep editing',exact:true}).click();
    expect(await dialog.getByRole('textbox',{name:'Description',exact:true}).inputValue()).toBe('Keep this unsaved draft');
    expect(t.errors).toEqual([]);
  }catch(error){console.error(JSON.stringify({state:await fixture.state(),errors:t.errors,body:await frame.locator('body').innerText()},null,2));throw error;}finally{await t.close();}
});

it('keeps filters across working views and fits narrow screens with a keyboard move alternative',async()=>{
  const t=await setup(680);const {frame,page,ready}=t;
  try{
    await frame.getByRole('button',{name:'Filters',exact:true}).click();await frame.getByLabel('Keyword',{exact:true}).fill('Draggable');
    await expect.poll(()=>frame.locator('[data-board-card]').count()).toBe(1);
    await frame.getByRole('button',{name:'Filters',exact:true}).click();
    await frame.getByRole('button',{name:'Table',exact:true}).click();
    await expect.poll(()=>frame.locator('tbody tr').count()).toBe(1);
    await frame.getByRole('button',{name:'Board',exact:true}).click();
    await expect.poll(()=>frame.locator('[data-board-card]').count()).toBe(1);
    await frame.getByRole('button',{name:'Clear filters',exact:true}).click();
    const first=frame.locator('[data-board-card]').filter({has:frame.getByRole('heading',{name:'Draggable fixture',exact:true})});
    await first.focus();await first.press('Enter');await expect.poll(()=>frame.getByRole('dialog',{name:'Card details',exact:true}).isVisible()).toBe(true);
    await frame.getByRole('button',{name:'Close card',exact:true}).press('Enter');
    for(const width of [360,680,1200]){
      await page.setViewportSize({width,height:950});await ready();
      expect(await frame.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
      if(width===1200&&process.env.KANBAN_QA_SCREENSHOT)await page.screenshot({path:process.env.KANBAN_QA_SCREENSHOT});
    }
    expect(t.errors).toEqual([]);
  }finally{await t.close();}
});
it('reorders cards and lists by dragging and moves a multi-card selection atomically',async()=>{
  const t=await setup();const {frame,fixture,ready}=t;
  try{
    const select=title=>frame.locator('[data-board-card]').filter({has:frame.getByRole('heading',{name:title,exact:true})});
    const initial=(await fixture.state()).workspace;const first=initial.cards[0],second=initial.cards[1];
    await select(second.title).dragTo(select(first.title),{targetPosition:{x:90,y:4}});
    await expect.poll(async()=>(await fixture.state()).workspace.cards[0].id).toBe(second.id);await ready();
    const done=frame.locator('[data-board-status=done]');const todo=frame.locator('[data-board-status=todo]');
    await done.locator('.list-header').dragTo(todo.locator('.list-header'),{targetPosition:{x:10,y:20}});
    await expect.poll(async()=>(await fixture.state()).workspace.lists[0].legacyStatus).toBe('done');await ready();
    await select(first.title).click({modifiers:['Meta']});await select(second.title).click({modifiers:['Meta']});
    await expect.poll(()=>frame.locator('.card-selected').count()).toBe(2);
    await frame.getByRole('button',{name:'Move selected',exact:true}).click();
    const destination=(await fixture.state()).workspace.lists.find(l=>l.legacyStatus==='in_progress');
    await frame.getByLabel('Destination list',{exact:true}).selectOption(destination.id);
    await frame.getByRole('button',{name:'Move 2 cards',exact:true}).click();
    await expect.poll(async()=>(await fixture.state()).workspace.cards.filter(c=>c.listId===destination.id).length).toBe(2);await ready();
    expect(t.errors).toEqual([]);
  }finally{await t.close();}
});
it('edits labels and roster, applies a rule, and reflects dates in Calendar and Timeline',async()=>{
  const t=await setup();const {frame,fixture,ready}=t;
  try{
    await frame.getByRole('button',{name:'Board menu',exact:true}).click();await frame.getByRole('button',{name:'Labels',exact:true}).click();
    await frame.getByLabel('Label name',{exact:true}).fill('Priority');await frame.getByRole('button',{name:'Create label',exact:true}).click();
    await expect.poll(async()=>(await fixture.state()).workspace.board.labels.length).toBe(1);await ready();await frame.getByRole('button',{name:'Close menu',exact:true}).click();
    await frame.getByRole('button',{name:'Board menu',exact:true}).click();await frame.getByRole('button',{name:'Assignment roster',exact:true}).click();
    await frame.getByLabel('One person per line',{exact:true}).fill('browser-test\nalice');await frame.getByRole('button',{name:'Save roster',exact:true}).click();await ready();
    await frame.getByRole('button',{name:'Board menu',exact:true}).click();await frame.getByRole('button',{name:'Automation',exact:true}).click();
    await frame.getByLabel('Rule name',{exact:true}).fill('Finish');const done=(await fixture.state()).workspace.lists.find(l=>l.legacyStatus==='done');
    await frame.getByLabel('When a card is moved into',{exact:true}).selectOption(done.id);await frame.getByRole('button',{name:'Create rule',exact:true}).click();
    await expect.poll(async()=>(await fixture.state()).workspace.board.rules.length).toBe(1);await ready();await frame.getByRole('button',{name:'Close menu',exact:true}).click();
    const card=frame.locator('[data-board-card]').filter({has:frame.getByRole('heading',{name:'Draggable fixture',exact:true})});
    await card.dragTo(frame.locator('[data-board-status=done]'),{targetPosition:{x:90,y:70}});
    await expect.poll(async()=>(await stateCard(fixture,'Draggable fixture')).completed).toBe(true);await ready();
    await card.click();const detail=frame.getByRole('dialog',{name:'Card details',exact:true});
    await detail.getByRole('button',{name:'Labels',exact:true}).click();await frame.getByRole('checkbox',{name:'Priority',exact:true}).check();await frame.getByRole('button',{name:'Apply labels',exact:true}).click();await ready();
    await detail.getByRole('button',{name:'Members',exact:true}).click();await frame.getByRole('checkbox',{name:'alice',exact:true}).check();await frame.getByRole('button',{name:'Save members',exact:true}).click();await ready();
    await detail.getByRole('button',{name:'Dates',exact:true}).click();
    const today=new Date();const date=`${today.getFullYear()}-${String(today.getMonth()+1).padStart(2,'0')}-${String(today.getDate()).padStart(2,'0')}`;
    await frame.getByLabel('Due date',{exact:true}).fill(date);await frame.getByRole('button',{name:'Save dates',exact:true}).click();await ready();
    for(const [name,value] of [['Epic','Billing'],['Sprint','Sprint 12']]){
      await detail.getByRole('button',{name:`${name}: none, change`,exact:true}).click();await frame.getByRole('combobox',{name,exact:true}).fill(value);await frame.getByRole('button',{name:`Save ${name.toLowerCase()}`,exact:true}).click();await ready();
    }
    await detail.getByLabel('Plan',{exact:true}).fill('1. Build it');await detail.getByRole('button',{name:'Edit definition of done',exact:true}).click();await detail.getByLabel('Definition of done',{exact:true}).fill('Shipped');await detail.getByRole('button',{name:'Save card',exact:true}).click();await ready();
    await expect.poll(async()=>fixture.call('tracker.getCard',{id:(await stateCard(fixture,'Draggable fixture')).id}).then(r=>r.card)).toMatchObject({epic:'Billing',sprint:'Sprint 12',plan:'1. Build it',definitionOfDone:'Shipped'});
    await detail.getByRole('button',{name:'Edit',exact:true}).first().click();
    await frame.locator('.blocker-list input[type=checkbox]').first().check();await frame.getByRole('button',{name:'Save blockers',exact:true}).click();await ready();
    await expect.poll(async()=>(await stateCard(fixture,'Draggable fixture')).blockerIds.length).toBe(1);
    await expect.poll(()=>detail.getByRole('button',{name:/^Blocker: /}).count()).toBe(1);
    await detail.getByRole('button',{name:'Close card',exact:true}).click();await frame.getByRole('button',{name:'Calendar',exact:true}).click();
    await expect.poll(()=>frame.locator(`.calendar-day[data-drop-date="${date}"] [data-board-card]`).count()).toBe(1);
    await frame.locator('.view-picker').click();await frame.getByRole('button',{name:'Timeline',exact:true}).click();
    await expect.poll(()=>frame.locator('.timeline-bar').count()).toBe(1);
    expect(t.errors).toEqual([]);
  }catch(error){console.error(JSON.stringify({body:await frame.locator('body').innerText(),errors:t.errors}));throw error;}finally{await t.close();}
});
it('moves and resizes date ranges in Timeline and retains display preferences after reload',async()=>{
  const t=await setup();const {frame,page,fixture,ready}=t;
  try{
    let state=(await fixture.state()).workspace;const card=state.cards.find(c=>c.title==='Draggable fixture');
    const now=new Date();const year=now.getFullYear(),month=String(now.getMonth()+1).padStart(2,'0');
    await fixture.call('tracker.updateCard',{id:card.id,expectedRevision:card.revision,patch:{start:`${year}-${month}-10`,due:`${year}-${month}-12`}});
    await frame.getByRole('button',{name:'Refresh board',exact:true}).click();
    await frame.locator('.view-picker').click();await frame.getByRole('button',{name:'Timeline',exact:true}).click();
    await expect.poll(()=>frame.locator('.timeline-bar').count()).toBe(1);
    const track=frame.locator('.timeline-track').filter({has:frame.locator(`[data-timeline-card="${card.id}"]`)});
    const bounds=await track.boundingBox();const days=Number(await track.getAttribute('data-range-days'));
    const handle=frame.getByRole('button',{name:'Change due date for Draggable fixture',exact:true});const h=await handle.boundingBox();
    await page.mouse.move(h.x+h.width/2,h.y+h.height/2);await page.mouse.down();await page.mouse.move(h.x+h.width/2+bounds.width/days*3,h.y+h.height/2,{steps:8});await page.mouse.up();
    await expect.poll(async()=>(await stateCard(fixture,'Draggable fixture')).due).not.toBe(`${year}-${month}-12`);await ready();
    await frame.getByLabel('Timeline zoom',{exact:true}).selectOption('week');
    expect(await frame.getByLabel('Timeline zoom',{exact:true}).inputValue()).toBe('week');
    await frame.getByRole('button',{name:'Star board',exact:true}).click();
    await frame.getByRole('button',{name:'Table',exact:true}).click();
    await expect.poll(async()=>(await fixture.state()).workspace.preferences?.view).toBe('table');
    await expect.poll(async()=>(await fixture.state()).workspace.preferences?.starred).toBe(true);
    await page.reload();await expect.poll(()=>frame.locator('.view-picker').innerText()).toBe('Table');
    expect(await frame.getByRole('button',{name:'Unstar board',exact:true}).isVisible()).toBe(true);
    expect(t.errors).toEqual([]);
  }catch(error){console.error(JSON.stringify({body:await frame.locator('body').innerText(),errors:t.errors}));throw error;}finally{await t.close();}
});

it('marks and changes the default board, and confirms before deleting a board',async()=>{
  const t=await setup();const {frame,fixture,ready,errors}=t;
  try {
    const projectId=(await fixture.state()).workspace.board.id;
    await frame.getByRole('button',{name:'Board menu',exact:true}).click();
    await frame.getByRole('button',{name:'Make default board',exact:true}).click();
    await expect.poll(async()=>(await fixture.state()).workspace.defaultBoardId).toBe(projectId);await ready();
    await expect.poll(()=>frame.locator('.board-toolbar .default-badge').count()).toBe(1);
    await frame.getByRole('button',{name:'Board menu',exact:true}).click();
    await frame.getByRole('button',{name:'Stop opening this board first',exact:true}).click();
    await expect.poll(async()=>(await fixture.state()).workspace.defaultBoardId).toBeNull();await ready();
    await expect.poll(()=>frame.locator('.board-toolbar .default-badge').count()).toBe(0);

    await frame.getByRole('button',{name:'Board menu',exact:true}).click();
    await frame.getByRole('button',{name:'Delete board',exact:true}).click();
    const confirm=frame.getByRole('dialog',{name:'Delete board?',exact:true});
    await expect.poll(()=>confirm.textContent()).toContain('cannot be undone');
    await confirm.getByLabel('Type the board name to confirm').fill('wrong name');
    await confirm.getByRole('button',{name:'Delete board',exact:true}).click();
    await expect.poll(()=>frame.locator('#connection').textContent()).toContain('Type the board name');
    // The fixture acts as an agent, so the server refuses the destructive action and the board stays.
    const name=(await fixture.state()).workspace.board.name;
    await confirm.getByLabel('Type the board name to confirm').fill(name);
    await confirm.getByRole('button',{name:'Delete board',exact:true}).click();
    await expect.poll(()=>frame.locator('#connection').textContent()).toContain('human owner');
    expect((await fixture.state()).workspace.board.id).toBe(projectId);
    expect(errors).toEqual([]);
  } finally { await t.close(); }
});
