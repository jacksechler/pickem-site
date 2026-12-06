// Display-only league member names and team colors.
// Usernames and authentication records stay unchanged.
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports) module.exports=api;
  else root.MemberNames=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  const roster={
    jacksechler:     {name:'Jack Sechler',     color:'#F2C45C'},
    cadechristy:     {name:'Cade Christy',     color:'#73ACFF'},
    brodyravenstahl: {name:'Brody Ravenstahl', color:'#FFA05E'},
    chasecarulli:    {name:'Chase Carulli',    color:'#65D7C8'},
    evanlewis:       {name:'Evan Lewis',       color:'#A4D66F', fallbackColor:'#B59AFF'},
    jacksongraham:   {name:'Jackson Graham',   color:'#4D84FF', fallbackColor:'#FF82AC'},
    klayfunovits:    {name:'Klay Funovits',    color:'#B59AFF', fallbackColor:'#A4D66F'},
    lincolnconstant: {name:'Lincoln Constant', color:'#000000', fallbackColor:'#CFDAE8'}
  };
  const players=Object.entries(roster);
  const fullNames=Object.fromEntries(players.map(([username,p])=>[username,p.name]));
  const firstNames=new Map(players.map(([username,p])=>[p.name.split(' ')[0].toLowerCase(),username]));
  const byId=new Map();
  const key=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g,'');
  function identity(person){
    const id=person?.user_id??person?.id;
    const username=key(person?.username);
    const name=key(typeof person==='string'?person:person?.display_name||person?.name);
    const known=Object.hasOwn(roster,username)?username:byId.get(id)||
      (Object.hasOwn(roster,name)?name:firstNames.get(name));
    if(id&&known)byId.set(id,known);
    return known;
  }
  function color(person){
    const known=identity(person);
    if(known)return roster[known].color;
    // Unlisted accounts get a deterministic accent even when viewed in isolation.
    const value=String(person?.user_id??person?.id??(typeof person==='string'?person:person?.username??person?.name??person?.display_name??''));
    if(!value)return '#AEBAC6';
    let hash=0;
    for(const c of value)hash=(Math.imul(hash,31)+c.charCodeAt(0))>>>0;
    const fallback=players[hash%players.length][1];
    return fallback.fallbackColor||fallback.color;
  }
  function teamStyle(person){
    const tone=color(person);
    const contrast=tone==='#000000'?';--member-edge:var(--black-team-edge);--member-ink:var(--black-team-ink);--member-chip:#000000':'';
    return '--member-color:'+tone+contrast;
  }
  function marker(person){
    return '<i class="member-team-dot" aria-hidden="true" style="'+teamStyle(person)+'"></i>';
  }
  // Keep the black stroke visible on dark charts, including flat lines.
  function chartLine(tone,width,geometry,coordinates,opacity=1){
    const shape=geometry==='points'?'polyline points':'path d';
    const line='<'+shape+'="'+coordinates+'" fill="none" stroke-linejoin="round" stroke-linecap="round"';
    const outline=tone==='#000000'?line+' aria-hidden="true" pointer-events="none" stroke="var(--black-team-edge)" stroke-width="'+(width+2)+'"/>':'';
    return outline+line+' stroke="'+tone+'" stroke-width="'+width+'" opacity="'+opacity+'"/>';
  }
  const trim=value=>String(value||'').trim().replace(/\s+/g,' ');
  function full(input){
    const person=input&&typeof input==='object'?input:null;
    if(person)identity(person);
    const display=trim(person?.display_name||person?.name||'');
    const username=trim(person?.username||'');
    const exactDisplay=fullNames[key(display)],exactUser=fullNames[key(username)];
    if(exactDisplay)return exactDisplay;
    if(display.includes(' '))return display;
    if(exactUser)return exactUser;
    // Avoid inventing a split for unknown concatenated usernames.
    return display||fullNames[key(username)]||username||'Member';
  }
  return {full,first:full,color,teamStyle,marker,chartLine,knownNames:Object.freeze({...fullNames})};
});