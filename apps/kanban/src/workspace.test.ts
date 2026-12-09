import { afterEach, beforeEach, expect, it } from 'vitest';
import { createTestHarness, type TestHarness } from '@embody/testing';
import config from '../embody.config.js';
import { workspaceSchema, type Workspace } from './workspace-schema.js';
let h: TestHarness;
beforeEach(async()=>{h=await createTestHarness({plugins:config.plugins});});
afterEach(async()=>{await h.close();});
const call=async(target:string,input:any={})=>{if(target==='updateBoard'&&input.expectedRevision===undefined)input={...input,expectedRevision:(await h.call('tracker.project.get',{id:input.id}) as any).data.revision??0};return h.call(`tracker.${target}`,input) as Promise<any>;};
const board=async(name='Launch')=>{const p=await call('createBoard',{name});await call('prepareBoard',{projectId:p.id});return p.id as string;};
const read=async(projectId:string)=>workspaceSchema.parse(await call('getWorkspace',{projectId}));
const create=async(listId:string,title='A card')=>call('createCard',{listId,title});
const card=(w:Workspace,id:string)=>w.cards.find(t=>t.id===id)!;
const move=async(projectId:string,id:string,listId:string,beforeId:string|null=null)=>{const w=await read(projectId);return call('moveCard',{id,listId,beforeId,expectedRevision:card(w,id).revision,expectedListRevision:w.lists.find(l=>l.id===listId)!.revision});};
it('prepares legacy tasks idempotently without changing status, IDs, dependencies or cancellation history',async()=>{
  const project=await call('project.create',{data:{name:'Existing'}});
  const parent=await call('task.create',{data:{projectId:project.id,title:'Parent',definitionOfDone:'Keep'}});
  const child=await call('task.create',{data:{projectId:project.id,title:'Canceled',definitionOfDone:'Keep',status:'canceled',cancellationReason:'Hold',parentTaskId:parent.id,blockerIds:[parent.id]}});
  const comments=await call('comment.list',{filter:{taskId:child.id}});
  expect((await read(project.id)).needsPreparation).toBe(true);
  await call('prepareBoard',{projectId:project.id});const first=await read(project.id);
  await call('prepareBoard',{projectId:project.id});expect(await read(project.id)).toEqual(first);
  expect(first.lists).toHaveLength(4);expect(first.needsPreparation).toBe(false);
  expect(card(first,child.id)).toMatchObject({status:'canceled',cancellationReason:'Hold',parentTaskId:parent.id,blockerIds:[parent.id],completed:false});
  expect(await call('comment.list',{filter:{taskId:child.id}})).toEqual(comments);
});
it('keeps list placement, completion and archive independent while persisting same-list order',async()=>{
  const id=await board();let w=await read(id);const [todo,doing,done]=w.lists;
  const a=await create(todo.id,'A');const b=await create(todo.id,'B');
  await move(id,b.id,todo.id,a.id);w=await read(id);expect(w.cards.filter(t=>t.listId===todo.id).map(t=>t.title)).toEqual(['B','A']);
  await move(id,a.id,done.id);w=await read(id);expect(card(w,a.id)).toMatchObject({completed:false,status:'todo',listId:done.id});
  await call('updateCard',{id:a.id,expectedRevision:card(w,a.id).revision,patch:{completed:true}});w=await read(id);
  await move(id,a.id,doing.id);w=await read(id);expect(card(w,a.id)).toMatchObject({completed:true,status:'done',listId:doing.id});
  await call('updateCard',{id:a.id,expectedRevision:card(w,a.id).revision,patch:{archived:true}});w=await read(id);
  expect(card(w,a.id)).toMatchObject({completed:true,archived:true,listId:doing.id});
  await expect(move(id,a.id,todo.id)).rejects.toThrow('Restore archived');
  await call('updateCard',{id:a.id,expectedRevision:card(w,a.id).revision,patch:{archived:false}});expect(card(await read(id),a.id).completed).toBe(true);
});
it('rejects stale edits, invalid anchors, archived and foreign destinations without partial changes',async()=>{
  const id=await board(),other=await board('Other');let w=await read(id);const foreign=await read(other);const a=await create(w.lists[0].id);w=await read(id);
  const original=card(w,a.id);await call('updateCard',{id:a.id,expectedRevision:original.revision,patch:{title:'Changed'}});
  await expect(call('updateCard',{id:a.id,expectedRevision:original.revision,patch:{title:'Stale'}})).rejects.toThrow('changed');
  await expect(call('moveCard',{id:a.id,listId:foreign.lists[0].id,beforeId:null,expectedRevision:card(await read(id),a.id).revision,expectedListRevision:foreign.lists[0].revision})).rejects.toThrow('same board');
  await expect(move(id,a.id,w.lists[1].id,foreign.lists[0].id)).rejects.toThrow('target position changed');
  await call('updateList',{id:w.lists[1].id,expectedRevision:w.lists[1].revision,patch:{archived:true}});
  await expect(move(id,a.id,w.lists[1].id)).rejects.toThrow('Restore');
  expect(card(await read(id),a.id)).toMatchObject({title:'Changed',listId:w.lists[0].id});
  const otherActor=h.as({...h.principal,orgId:'foreign'});await expect(otherActor.call('tracker.getWorkspace',{projectId:id})).rejects.toThrow('not found');
  await expect(otherActor.call('tracker.updateCard',{id:a.id,expectedRevision:original.revision+1,patch:{title:'No'}})).rejects.toThrow('not found');
  await expect(h.as({...h.principal,scopes:[]}).call('tracker.moveCard',{id:a.id,listId:w.lists[0].id,expectedRevision:1,expectedListRevision:0,beforeId:null})).rejects.toThrow();
});
it('validates metadata on generated CRUD paths, increments revisions and prevents spoofed activity',async()=>{
  const id=await board();let w=await read(id);const a=await create(w.lists[0].id);const label={id:crypto.randomUUID(),name:'Priority',color:'red'};
  await call('updateBoard',{id,patch:{labels:[label],members:['alice']}});w=await read(id);
  await call('updateCard',{id:a.id,expectedRevision:card(w,a.id).revision,patch:{labelIds:[label.id],members:['alice'],start:'2026-10-01',due:'2026-10-04',checklists:[{id:crypto.randomUUID(),title:'Ship',items:[{id:crypto.randomUUID(),text:'Test',complete:true}]}]}});
  const before=card(await read(id),a.id);
  for(const patch of [{due:'2026-09-01'},{labelIds:[crypto.randomUUID()]},{members:['unknown']},{labelIds:[label.id,label.id]}])await expect(call('task.update',{id:a.id,data:patch})).rejects.toThrow();
  await expect(call('updateBoard',{id,patch:{labels:[]}})).rejects.toThrow('Remove labels');
  await expect(call('updateBoard',{id,patch:{members:[]}})).rejects.toThrow('Unassign');
  await expect(call('task.update',{id:a.id,data:{title:'Spoof',revision:9999}})).rejects.toThrow('server owned');
  await call('task.update',{id:a.id,data:{title:'Direct edit'}});expect(card(await read(id),a.id).revision).toBe(before.revision+1);
  const actor=h.asAgent('real-agent');await actor.call('tracker.activity.create',{data:{taskId:a.id,body:'A note',authorId:'forged',authorType:'human',sequence:999}});
  const events=await call('activity.list',{filter:{taskId:a.id}});expect(events.at(-1).data).toMatchObject({authorId:'real-agent',authorType:'agent',sequence:events.length});
  await expect(call('activity.update',{id:events[0].id,data:{body:'rewrite'}})).rejects.toThrow('append-only');
});
it('copies and bulk moves content atomically without inherited discussion or completing copied cards',async()=>{
  const id=await board();let w=await read(id);const a=await create(w.lists[0].id,'Zebra');const b=await create(w.lists[0].id,'Apple');
  await call('addComment',{taskId:a.id,body:'Original only'});w=await read(id);
  await call('updateCard',{id:a.id,expectedRevision:card(w,a.id).revision,patch:{completed:true,description:'Keep description'}});w=await read(id);
  const copy=await call('copyCard',{id:a.id,listId:w.lists[1].id,title:'Copy'});w=await read(id);
  expect(card(w,copy.id)).toMatchObject({description:'Keep description',completed:false,status:'todo'});expect((await call('getCard',{id:copy.id})).comments).toEqual([]);
  const source=w.lists[0];await call('bulkList',{id:source.id,expectedRevision:source.revision,operation:'sortTitle'});w=await read(id);
  expect(w.cards.filter(c=>c.listId===source.id).map(c=>c.title)).toEqual(['Apple','Zebra']);
  const original=w;await expect(call('bulkList',{id:source.id,expectedRevision:w.lists[0].revision,operation:'moveCards',destinationListId:crypto.randomUUID()})).rejects.toThrow();expect(await read(id)).toEqual(original);
  await call('bulkList',{id:source.id,expectedRevision:w.lists[0].revision,operation:'moveCards',destinationListId:w.lists[1].id});w=await read(id);
  expect(card(w,a.id).listId).toBe(w.lists[1].id);expect(card(w,b.id).listId).toBe(w.lists[1].id);
});
it('loads a complete board beyond the old page size and archives lists without losing cards',async()=>{
  const id=await board();let w=await read(id);await call('createCards',{listId:w.lists[0].id,titles:Array.from({length:50},(_,i)=>`Card ${i}`)});await create(w.lists[0].id,'Card 51');w=await read(id);expect(w.cards).toHaveLength(51);
  await call('updateList',{id:w.lists[0].id,expectedRevision:w.lists[0].revision,patch:{archived:true}});w=await read(id);expect(w.cards).toHaveLength(51);expect(w.cards.every(c=>!c.archived)).toBe(true);
  await expect(create(w.lists[0].id)).rejects.toThrow('Restore');
  await call('updateBoard',{id,patch:{archived:true}});await expect(call('task.update',{id:w.cards[0].id,data:{title:'No'}})).rejects.toThrow('Reopen');
  await call('updateBoard',{id,patch:{archived:false}});expect((await read(id)).cards).toHaveLength(51);
});
it('runs explicit list rules once per transition and records executions transactionally',async()=>{
  const id=await board();let w=await read(id);const t=await create(w.lists[0].id);const rule={id:crypto.randomUUID(),name:'Finish on delivery',listId:w.lists[2].id,enabled:true,action:'complete',labelId:null};
  await call('updateBoard',{id,patch:{rules:[rule]}});await move(id,t.id,rule.listId);w=await read(id);
  expect(card(w,t.id)).toMatchObject({completed:true,listId:rule.listId});
  const activity=await call('getBoardActivity',{projectId:id});expect(activity.items.some((e:any)=>e.body.includes('Finish on delivery'))).toBe(true);
  const count=activity.items.filter((e:any)=>e.body.includes('Automation')).length;
  await move(id,t.id,rule.listId);expect((await call('getBoardActivity',{projectId:id})).items.filter((e:any)=>e.body.includes('Automation'))).toHaveLength(count);
  await expect(call('updateBoard',{id,patch:{rules:[{...rule,listId:crypto.randomUUID()}]}})).rejects.toThrow('must belong');
});
it('bulk selection preserves order and rolls back the entire selection on a stale card',async()=>{
  const id=await board();let w=await read(id);const a=await create(w.lists[0].id,'First'),b=await create(w.lists[0].id,'Second');w=await read(id);
  const selection=[a,b].map(c=>({id:c.id,expectedRevision:card(w,c.id).revision}));
  await call('updateCard',{id:b.id,expectedRevision:card(w,b.id).revision,patch:{description:'Changed'}});const before=await read(id);
  await expect(call('bulkCards',{cards:selection,operation:'move',listId:w.lists[1].id,expectedListRevision:w.lists[1].revision})).rejects.toThrow('changed');expect(await read(id)).toEqual(before);
  w=await read(id);await call('bulkCards',{cards:[a,b].map(c=>({id:c.id,expectedRevision:card(w,c.id).revision})),operation:'move',listId:w.lists[1].id,expectedListRevision:w.lists[1].revision});w=await read(id);
  expect(w.cards.filter(c=>c.listId===w.lists[1].id).map(c=>c.title)).toEqual(['First','Second']);
});
it('rejects competing placement requests without losing or duplicating cards',async()=>{
  const id=await board();let w=await read(id);const a=await create(w.lists[0].id);w=await read(id);
  const moves=w.lists.slice(1,3).map(l=>call('moveCard',{id:a.id,listId:l.id,expectedRevision:card(w,a.id).revision,expectedListRevision:l.revision,beforeId:null}));
  const result=await Promise.allSettled(moves);expect(result.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  w=await read(id);expect(w.cards).toHaveLength(1);expect(w.lists.some(l=>l.id===w.cards[0].listId)).toBe(true);
});
it('copies boards with new IDs and remapped internal relationships, excluding discussion and archived work',async()=>{
  const id=await board();let w=await read(id);const a=await create(w.lists[0].id,'Parent'),b=await create(w.lists[1].id,'Child');
  await call('task.update',{id:b.id,data:{parentTaskId:a.id,blockerIds:[a.id]}});await call('addComment',{taskId:a.id,body:'Private to original work'});w=await read(id);
  expect(card(w,a.id).commentCount).toBe(1);
  await call('updateCard',{id:a.id,expectedRevision:card(w,a.id).revision,patch:{completed:true}});
  const copy=await call('copyBoard',{id,name:'Copy'});const copied=await read(copy.id);
  const parent=copied.cards.find(c=>c.title==='Parent')!,child=copied.cards.find(c=>c.title==='Child')!;
  expect(parent.id).not.toBe(a.id);expect(parent).toMatchObject({completed:false,commentCount:0});
  expect(child).toMatchObject({parentTaskId:parent.id,blockerIds:[parent.id]});expect((await call('getCard',{id:parent.id})).comments).toEqual([]);
});
it('persists per-actor display preferences and denies edits to another actor’s preferences',async()=>{
  const id=await board();const settings={view:'table',starred:true,collapsed:[],labelText:true,search:'Launch',labelFilter:'',memberFilter:'',completionFilter:'',dueFilter:'',exactMatch:false};
  const pref=await call('savePreferences',{projectId:id,settings});expect((await read(id)).preferences).toMatchObject(settings);
  const other=h.asHuman('other');expect((await other.call('tracker.getWorkspace',{projectId:id}) as any).preferences).toBeNull();
  await expect(other.call('tracker.preference.update',{id:pref.id,data:{settings:{...settings,starred:false}}})).rejects.toThrow('owning actor');
});
it('protects board settings against stale updates and revision spoofing',async()=>{
  const id=await board();const initial=(await read(id)).board!;
  await call('updateBoard',{id,expectedRevision:initial.revision,patch:{background:'blue'}});
  await expect(call('updateBoard',{id,expectedRevision:initial.revision,patch:{background:'green'}})).rejects.toThrow('changed');
  await expect(call('project.update',{id,data:{revision:999}})).rejects.toThrow('server owned');
  expect((await read(id)).board!.background).toBe('blue');
});
it('keeps a large board under the 64 KiB response limit by trimming card text, and getCard returns it in full',async()=>{
  const id=await board();let w=await read(id);const ids:string[]=[];
  for(let i=0;i<40;i++){const c=await create(w.lists[0].id,`Card ${i}`);ids.push(c.id);w=await read(id);
    await call('updateCard',{id:c.id,expectedRevision:card(w,c.id).revision,patch:{description:'d'.repeat(6000),plan:'p'.repeat(6000),definitionOfDone:'x'.repeat(3000),epic:'Billing',sprint:'S1'}});}
  const raw=await call('getWorkspace',{projectId:id});
  expect(Buffer.byteLength(JSON.stringify(raw))).toBeLessThan(65536);
  w=workspaceSchema.parse(raw);const first=card(w,ids[0]!);
  expect(w.cardTextTrimmed).toBe(true);
  expect(first).toMatchObject({description:'d'.repeat(300),plan:'',definitionOfDone:'',epic:'Billing',sprint:'S1'});
  expect(first).toMatchObject({checklists:[],checklistTotal:0,checklistDone:0});
  const full=(await call('getCard',{id:ids[0]})).card;
  expect(full).toMatchObject({description:'d'.repeat(6000),plan:'p'.repeat(6000),definitionOfDone:'x'.repeat(3000)});
});

it('sets blockers from the board, and rejects cycles and unknown cards',async()=>{
  const id=await board();let w=await read(id);const a=await create(w.lists[0].id,'A');const b=await create(w.lists[0].id,'B');w=await read(id);
  await call('updateCard',{id:b.id,expectedRevision:card(w,b.id).revision,patch:{blockerIds:[a.id]}});w=await read(id);
  expect(card(w,b.id).blockerIds).toEqual([a.id]);
  await expect(call('updateCard',{id:a.id,expectedRevision:card(w,a.id).revision,patch:{blockerIds:[b.id]}})).rejects.toThrow('cycle');
  await expect(call('updateCard',{id:b.id,expectedRevision:card(w,b.id).revision,patch:{blockerIds:[crypto.randomUUID()]}})).rejects.toThrow();
  await call('updateCard',{id:b.id,expectedRevision:card(w,b.id).revision,patch:{blockerIds:[]}});
  expect(card(await read(id),b.id).blockerIds).toEqual([]);
});

it('reports checklist progress as counts on the board and returns the items from getCard',async()=>{
  const id=await board();let w=await read(id);const a=await create(w.lists[0].id,'A');w=await read(id);
  const items=[{id:crypto.randomUUID(),text:'One',complete:true},{id:crypto.randomUUID(),text:'Two',complete:false}];
  await call('updateCard',{id:a.id,expectedRevision:card(w,a.id).revision,patch:{checklists:[{id:crypto.randomUUID(),title:'Steps',items}]}});
  expect(card(await read(id),a.id)).toMatchObject({checklists:[],checklistTotal:2,checklistDone:1});
  expect((await call('getCard',{id:a.id})).card.checklists[0].items).toHaveLength(2);
});
