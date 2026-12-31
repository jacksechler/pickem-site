// Calendar inputs are league time, even on a phone set to a different time zone.
(() => {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', hourCycle:'h23'
  });
  function eastern(value) {
    if (!value) return '';
    const p = Object.fromEntries(format.formatToParts(new Date(value)).map(x => [x.type,x.value]));
    return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute;
  }
  function instant(value) {
    const wall = Date.parse(value+'Z');
    if (Number.isFinite(wall)) {
      for (const hours of [4,5]) {
        const candidate = new Date(wall+hours*3600000);
        if (eastern(candidate)===value) return candidate.toISOString();
      }
    }
    throw Error('Choose a valid Eastern date and time.');
  }
  function fields(c, tie) {
    return '<div class="ps-plan-fields" data-round="'+c.round_number+'">'+
      '<label>Week name<input name="title" required value="'+esc(c.label)+'"></label>'+
      '<label>Pick deadline (ET)<input type="datetime-local" name="lock" required value="'+eastern(c.suggested_lock_at)+'"></label>'+
      '<label>First game date<input type="date" name="starts_on" required value="'+esc(c.starts_on)+'"></label>'+
      '<label>Last game date<input type="date" name="ends_on" required value="'+esc(c.ends_on)+'"></label>'+
      (tie===undefined?'':'<label class="ps-wide">Tiebreaker question<input name="tie" required value="'+esc(tie)+'"></label>')+
      '</div>';
  }
  function read(host) {
    const panel=host.querySelector('.ps-plan-fields');
    const value=name=>panel.querySelector('[name="'+name+'"]')?.value.trim();
    const name=value('title'), starts_on=value('starts_on'), ends_on=value('ends_on');
    const tiebreaker_prompt=value('tie'), lock_at=instant(value('lock'));
    if (!name || tiebreaker_prompt==='') throw Error('Enter a week name and a tiebreaker question.');
    if (!starts_on || !ends_on || ends_on<starts_on) throw Error('Check the first and last game dates.');
    if (Date.parse(lock_at)<=Date.now()) throw Error('Choose a future deadline.');
    return {name,starts_on,ends_on,tiebreaker_prompt,lock_at,round_number:Number(panel.dataset.round)};
  }

  const sports=['NFL','CFB','CBB','Bowls','CFP','NBA','MLB','Other'];
  function row(q={}) {
    return '<fieldset class="ps-draft-row"><legend>Question</legend>'+
      '<label>Sport<select name="sport">'+sports.map(s=>'<option'+(s===q.sport?' selected':'')+'>'+s+'</option>').join('')+'</select></label>'+
      '<label>Question<input name="prompt" required placeholder="Who wins?" value="'+esc(q.prompt||'')+'"></label>'+
      '<label class="ps-wide">Choices, one per line<textarea name="choices" rows="2" required placeholder="Team A&#10;Team B">'+
        esc((q.answer_options||[]).join('\n'))+'</textarea></label>'+
      '<button type="button" class="btn secondary" data-remove>Remove</button></fieldset>';
  }
  function questions(form) {
    const items=Array.from(form.querySelectorAll('.ps-draft-row'), (item,i)=>{
      const prompt=item.querySelector('[name=prompt]').value.trim();
      const sport=item.querySelector('select').value;
      const answer_options=item.querySelector('textarea').value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
      if (!prompt || answer_options.length<2 || new Set(answer_options.map(s=>s.toLowerCase())).size!==answer_options.length)
        throw Error('Finish question '+(i+1)+' with at least two different choices.');
      return {sport,prompt,answer_options};
    });
    if (!items.length) throw Error('Add questions to schedule the opener.');
    return items;
  }

  // Only a commissioner RPC can populate this editor. No draft data in local storage.
  async function prepare(host, data, act, stamp) {
    const opens=data.settings.opener_release_at;
    const c=data.calendar.find(x=>x.round_number===1);
    if (!opens || !c || !host) return;
    let draft;
    try { draft=await act('opener_draft'); }
    catch(e) { host.textContent='Couldn’t load the private playoff questions. Reopen Commissioner to retry.'; return; }
    if (!host.isConnected || profile?.role!=='commissioner') return;
    const upcoming=Date.parse(opens)>Date.now();
    host.innerHTML='<details class="ps-draft"><summary>Prepare Playoff Week 1 <span class="ps-badge"></span></summary>'+
      '<p class="ps-note">Opens <b>'+stamp(opens)+'</b> · Locks <b>'+stamp(c.suggested_lock_at)+'</b> or when all eight submit.</p>'+
      '<p class="ps-note">'+(upcoming?'Save the questions here before release. This keeps your current week active. Publish Week 20 and resolve any tied seeds first. At release, the site will freeze the final standings and open the saved questions automatically.':
        'The scheduled time has passed. Check Week 20 and any tied seeds under Review starting standings. Starting the round brings in your saved questions.')+'</p>'+
      '<form><label>Tiebreaker question<input name="breaker" required placeholder="Total points in the featured game?" value="'+esc(draft.tiebreaker_prompt||'')+'"></label>'+
      '<div data-rows>'+(draft.questions||[]).map(row).join('')+'</div>'+
      '<div class="ps-actions"><button class="btn secondary" type="button" data-add>Add question</button>'+
      '<button class="btn secondary" type="button" data-bulk>Bulk add</button></div>'+
      '<div data-import hidden><label>One row per question<textarea rows="4" class="batch-input" placeholder="NFL | Who wins? | Team A | Team B"></textarea></label>'+
      '<p class="ps-note">Paste pipe-separated rows, CSV or TSV with sport, question and choices.</p>'+
      '<button type="button" class="btn secondary" data-parse>Import rows</button></div>'+
      '<div class="ps-actions"><button class="btn" type="submit">Save for automatic release</button>'+
      '<button class="btn secondary" type="button" data-clear>Clear saved draft</button></div>'+
      '<p class="ps-note" role="status"></p></form></details>';
    const $=q=>host.querySelector(q), list=$('[data-rows]'), form=$('form'), status=$('[role=status]');
    const note=(message,error=false)=>{ status.textContent=message; status.classList.toggle('batch-errors',error); };
    const saved=()=>{
      const count=draft.questions?.length||0;
      host.dataset.tie=draft.tiebreaker_prompt||'';
      const previewTie=document.querySelector('#postseasonStartPreview [name=tie]');
      if (previewTie && draft.tiebreaker_prompt) previewTie.value=draft.tiebreaker_prompt;
      $('.ps-badge').textContent=count?count+' saved':'No questions saved';
      $('[data-clear]').hidden=!count;
      note(count?'Saved privately · '+stamp(draft.saved_at):'No questions saved yet.');
      host.dataset.dirty='false';
    };
    function changed() {
      host.dataset.dirty='true';
      $('.ps-badge').textContent='Unsaved changes';
      note('Save changes to update the scheduled questions.');
    }
    saved();
    if (!upcoming) {
      form.querySelectorAll('input,textarea,select,button').forEach(el=>el.disabled=true);
      return;
    }
    form.addEventListener('input',changed);
    form.addEventListener('click',async event=>{
      const b=event.target.closest('button[type=button]');
      if (!b) return;
      try {
        if (b.hasAttribute('data-add')) {
          list.insertAdjacentHTML('beforeend',row());
          changed();
          list.lastElementChild.querySelector('input').focus();
        } else if (b.hasAttribute('data-remove')) {
          b.closest('fieldset').remove();
          changed();
        } else if (b.hasAttribute('data-bulk')) {
          $('[data-import]').hidden=!$('[data-import]').hidden;
        } else if (b.hasAttribute('data-parse')) {
          const input=$('[data-import] textarea'), parsed=window.QuestionBatchModel.parse(input.value);
          if (parsed.errors.length) throw Error(parsed.errors.join(' '));
          list.insertAdjacentHTML('beforeend',parsed.questions.map(row).join(''));
          input.value='';
          $('[data-import]').hidden=true;
          changed();
        } else if (b.hasAttribute('data-clear') && confirm('Clear the saved playoff draft and discard any edits?')) {
          b.disabled=true;
          await act('clear_opener',{saved_at:draft.saved_at});
          draft={};
          list.innerHTML='';
          form.elements.breaker.value='';
          $('[data-import] textarea').value='';
          saved();
        }
      } catch(e) { note(e.message,true); }
      finally { b.disabled=false; }
    });
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      const submit=$('button[type=submit]');
      if (submit.disabled) return;
      try {
        if ($('[data-import] textarea').value.trim()) throw Error('Import the pasted rows before saving.');
        const payload={saved_at:draft.saved_at||null,lock_at:c.suggested_lock_at,
          tiebreaker_prompt:form.elements.breaker.value.trim(),questions:questions(form)};
        form.querySelectorAll('input,textarea,select,button').forEach(el=>el.disabled=true);
        note('Saving…');
        draft=await act('save_opener',payload);
        saved();
      } catch(e) { note(e.message,true); }
      finally { form.querySelectorAll('input,textarea,select,button').forEach(el=>el.disabled=false); }
    });
  }
  window.PlayoffSchedule={fields,read,prepare,eastern,instant};
})();
