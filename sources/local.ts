import { DateTime } from 'luxon';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const zone = 'America/New_York';
const base = 'https://headliner.guide/api/feeds/v1/headliner-new-york/events.json';
// Public neighborhood reference point, not a residential address.
const center = [40.685, -73.932];
const radiusKm = 3.218688;
const norm = (v: unknown) => String(v ?? '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const text = (s: unknown) => String(s ?? '').replace(/\\/g,'\\\\').replace(/\r?\n/g,'\\n').replace(/,/g,'\\,').replace(/;/g,'\\;');
const stamp = (d: DateTime) => d.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'");
const underground = /\b(?:hardcore|post hardcore|emo|screamo|emoviolence|skramz|metalcore)\b/;
const culture = /\b(?:poetry|poet|reading|book launch|book talk|literary|lecture|panel discussion|artist talk|exhibition|gallery|screening|film|museum|history|philosophy|science|linguistics|spoken word|author|art opening)\b/;
const nearbyNames = /\b(?:bed stuy|bedford stuyvesant|stuyvesant heights|bushwick|crown heights|clinton hill|fort greene|east williamsburg)\b/;
const nearbyVenues = /\b(?:lunatico|ornithology|sistas place|brownstonejazz|brownstone jazz|hart bar|the broadway|our wicked lady|bushwick public house|rubulad|market hotel|alphaville|trans pecos|the sultan room|sleepwalk|brooklyn made|caffeine underground)\b/;
const uid = (id:string) => createHash('sha256').update(id).digest('hex')+'@nyc-calendar';
function distance(lat:number,lon:number) {
  const r = Math.PI/180, a = Math.sin((lat-center[0])*r/2)**2 + Math.cos(center[0]*r)*Math.cos(lat*r)*Math.sin((lon-center[1])*r/2)**2;
  return 6371*2*Math.asin(Math.sqrt(a));
}
function labels(x:any):string {
  if (Array.isArray(x)) return x.map(labels).join(' ');
  if (x && typeof x==='object') return String(x.name ?? x.label ?? x.slug ?? '');
  return String(x ?? '');
}
function local(v:any) {
  const p = v?.position ?? v?.coordinates ?? v?.location ?? v?.geo ?? v?.map_position ?? {};
  const geo = p?.coordinates ?? (Array.isArray(p) ? p : []);
  const lat = Number(v?.latitude ?? v?.lat ?? p?.latitude ?? p?.lat ?? geo[1] ?? NaN);
  const lon = Number(v?.longitude ?? v?.lng ?? v?.lon ?? p?.longitude ?? p?.lng ?? p?.lon ?? geo[0] ?? NaN);
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat)>1 && Math.abs(lon)>1) return distance(lat,lon)<=radiusKm;
  return nearbyNames.test(norm([v?.neighborhood,v?.region,v?.address,v?.name].map(labels).join(' '))) || nearbyVenues.test(norm(v?.name));
}
function eligible(e:any) {
  const kinds=norm(labels(e.types)), genre=norm(labels(e.genre));
  const title=norm(e.title ?? e.headline);
  if (/\b(cancelled|canceled|postponed)\b/.test(norm(e.status))) return false;
  const music=/\bmusic\b/.test(kinds) || !!genre;
  if (music && underground.test(genre+' '+title)) return true;
  return local(e.venue) && (music || /\barts culture\b/.test(kinds) || culture.test(title));
}
type Event = {key:string, venue:string, title:string, start:DateTime, end:DateTime|null, lines:string[]};
function dateOf(s:any) {
  // A calendar date alone is not a time (Luxon would turn it into midnight).
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return null;
  const d=DateTime.fromISO(s,{zone});
  return d.isValid?d:null;
}
function eventEnd(e:any,start:DateTime) {
  // ends_on is a date of a run, not evidence of a timed finish.
  let end=dateOf(e.end);
  if (!end && typeof e.end_time==='string' && /^\d{2}:\d{2}(?::\d{2})?$/.test(e.end_time)) {
    const day=e.ends_on ?? start.setZone(zone).toISODate();
    end=dateOf(day+'T'+e.end_time);
    if (end && !e.ends_on && end<start) end=end.plus({days:1});
  }
  // Reject inverted, zero-length or implausibly long single-show ranges.
  if (end && end>start && end.diff(start,'hours').hours<=24) return {end,estimated:false};
  // Headliner v1 documents start, starts_on and ends_on but no timed end.
  // Explicitly mark a planning estimate rather than letting clients invent a duration.
  const music=/\bmusic\b/.test(norm(labels(e.types))) || !!norm(labels(e.genre));
  return {end:start.plus({hours:music?2:1.5}),estimated:true};
}
function fromHeadliner(e:any,now:DateTime):Event|null {
  if(!eligible(e) || !e.id || !e.url) return null;
  const title=String(e.title ?? e.headline ?? '').trim(), v=e.venue ?? {};
  const venue=String(v.name ?? '').trim();
  const start=dateOf(e.start) ?? (e.start_time ? dateOf(e.starts_on+'T'+e.start_time) : null);
  if (!title || !venue || !start || start<now || start>now.plus({days:60})) return null;
  const {end,estimated}=eventEnd(e,start);
  const address=typeof v.address==='string'?v.address:[v.address?.street ?? v.address?.street_address,v.address?.city,v.address?.state].filter(Boolean).join(', ');
  const url=new URL(e.url,'https://headliner.guide').href;
  const notes=[estimated?'End time is estimated; the source does not publish a reliable finish time. Check the venue for actual timing.':'', labels(e.genre), e.price_text, 'Events provided by Headliner.guide: https://headliner.guide/new-york',url].filter(Boolean).join('\n');
  return {key:'headliner:'+e.id,venue,title,start,end,lines:['BEGIN:VEVENT','UID:'+uid('headliner:'+e.id),'DTSTAMP:'+stamp(now),'DTSTART:'+stamp(start),'DTEND:'+stamp(end),'SUMMARY:'+text(title+(estimated?' (end est.)':'')),'LOCATION:'+text([venue,address].filter(Boolean).join(', ')),'DESCRIPTION:'+text(notes),'URL:'+url,'TRANSP:TRANSPARENT','END:VEVENT']};
}
function fromLunatico(ics:string):Event[] {
  const unfolded=ics.replace(/\r?\n[ \t]/g,'');
  return [...unfolded.matchAll(/BEGIN:VEVENT\r?\n([\s\S]*?)\r?\nEND:VEVENT/g)].map(m=>{
    const lines=m[0].split(/\r?\n/);
    const get=(key:string)=>lines.find(l=>l.startsWith(key+':'))?.slice(key.length+1) ?? '';
    const parse=(s:string)=>DateTime.fromFormat(s,"yyyyMMdd'T'HHmmss'Z'",{zone:'UTC'});
    return {key:get('UID'),venue:'Lunatico',title:get('SUMMARY'),start:parse(get('DTSTART')),end:parse(get('DTEND')),lines};
  }).filter(e=>e.start.isValid);
}
function merge(events:Event[]) {
  const out:Event[]=[];
  const venueKey=(s:string)=>norm(s).replace(/^(bar|the) /,'').replace(/ (bar|jazz club)$/,'');
  for(const e of events) {
    if(out.some(x=>x.key===e.key || (venueKey(x.venue)===venueKey(e.venue) && x.start.setZone(zone).toISODate()===e.start.setZone(zone).toISODate() && (norm(x.title)===norm(e.title) || (venueKey(e.venue)==='lunatico' && Math.abs(x.start.diff(e.start,'minutes').minutes)<=120))))) continue;
    out.push(e);
  }
  return out.sort((a,b)=>a.start.toMillis()-b.start.toMillis());
}
async function headliner(now:DateTime) {
  const first=new URL(base); first.searchParams.set('limit','200');first.searchParams.set('from',now.setZone(zone).toISODate()!);first.searchParams.set('to',now.plus({days:60}).setZone(zone).toISODate()!);first.searchParams.set('type','Music,Arts & Culture');
  const seen=new Set<string>(); const events:Event[]=[];let next:URL|null=first;
  while(next) {
    if(next.origin!==first.origin || seen.has(next.href) || seen.size>=100) throw new Error('Invalid Headliner pagination');
    seen.add(next.href);
    const res=await fetch(next,{signal:AbortSignal.timeout(30000),headers:{Accept:'application/json'}});
    if(!res.ok) throw new Error('Headliner HTTP '+res.status);
    const data=await res.json();
    const rows=data.events ?? data.results ?? data.data;
    if(!Array.isArray(rows)) throw new Error('Unexpected Headliner response schema');
    for(const row of rows){const event=fromHeadliner(row,now);if(event)events.push(event);}
    const link=data.next ?? data.pagination?.next;
    next=typeof link==='string' && link?new URL(link,next):null;
  }
  if(!events.length) throw new Error('No matching Headliner events; refusing partial publication');
  return events;
}
function fold(line:string) {
  let result='', count=0;
  for(const ch of line){const n=Buffer.byteLength(ch);if(count+n>75){result+='\r\n ';count=1;}result+=ch;count+=n;}
  return result;
}
async function main() {
  const now=DateTime.now();
  const result=spawnSync(process.execPath,['--import','tsx','sources/lunatico.ts'],{stdio:'inherit'});
  if(result.status!==0) throw new Error('Lunatico source failed; retaining last deployed calendar');
  const direct=fromLunatico(await readFile('public/calendars/lunatico.ics','utf8'));
  const others=await headliner(now);
  const events=merge([...direct,...others]);
  await mkdir('public/calendars',{recursive:true});
  const calendar=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//NYC Calendar//Local Events//EN','CALSCALE:GREGORIAN','X-WR-CALNAME:NYC - Local Events','X-WR-CALDESC:Nearby music and culture. Events provided by Headliner.guide and Lunatico.','REFRESH-INTERVAL;VALUE=DURATION:P1D',...events.flatMap(e=>e.lines),'END:VCALENDAR'];
  await writeFile('public/calendars/local.ics',calendar.map(fold).join('\r\n')+'\r\n');
  console.log('Local events: '+events.length+' ('+direct.length+' direct, '+others.length+' Headliner before deduplication)');
}
if(process.argv.includes('--test')){
  const now=DateTime.fromISO('2026-12-12T12:00:00',{zone});
  const row={id:'1',title:'Jazz night',url:'https://headliner.guide/show/1',start:'2026-12-13T20:00:00-05:00',types:['Music'],genre:'jazz',venue:{name:'Local',latitude:40.685,longitude:-73.932}};
  assert.ok(fromHeadliner(row,now));
  assert.equal(fromHeadliner({...row,venue:{name:'Remote',lat:40.78,lng:-73.98}},now),null);
  assert.ok(fromHeadliner({...row,genre:'post-hardcore',venue:{name:'Remote',lat:40.78,lng:-73.98}},now));
  assert.equal(fromHeadliner({...row,status:'cancelled'},now),null);
  assert.ok(fromHeadliner({...row,genre:null,types:['Arts & Culture'],title:'Poetry reading'},now));
  assert.equal(merge([fromHeadliner(row,now)!,fromHeadliner(row,now)!]).length,1);
  const sample=fromHeadliner(row,now)!;
  assert.equal(sample.end!.diff(sample.start,'hours').hours,2);
  assert.ok(sample.lines.some(l=>l.startsWith('DTEND:')));
  assert.ok(sample.lines.some(l=>l.includes('end est.')));
  const exact=fromHeadliner({...row,end:'2026-12-13T23:30:00-05:00'},now)!;
  assert.equal(exact.end!.diff(exact.start,'hours').hours,3.5);
  assert.ok(!exact.lines.some(l=>l.includes('end est.')));
  const dateOnly=fromHeadliner({...row,end:'2026-12-15',ends_on:'2026-12-15'},now)!;
  assert.equal(dateOnly.end!.diff(dateOnly.start,'hours').hours,2);
  const overnight=fromHeadliner({...row,start:'2026-12-13T22:00:00-05:00',end_time:'01:30'},now)!;
  assert.equal(overnight.end!.diff(overnight.start,'hours').hours,3.5);
  const utc=fromHeadliner({...row,end:'2026-12-14T04:00:00Z'},now)!;
  assert.equal(utc.end!.diff(utc.start,'hours').hours,3);
  assert.equal(fromHeadliner({...row,start:'2026-12-13'},now),null);
  console.log('Local calendar regression tests passed');
}else await main();
