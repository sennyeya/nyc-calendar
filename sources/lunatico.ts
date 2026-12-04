import { load } from 'cheerio';
import { DateTime } from 'luxon';
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const source = 'https://www.barlunatico.com/music/';
const zone = 'America/New_York';
const response = await fetch(source, {signal: AbortSignal.timeout(30000)});
if (!response.ok) throw new Error('HTTP ' + response.status);
const $ = load(await response.text());
const escape = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
const stamp = (d: DateTime) => d.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'");
const events = new Map<string,string[]>();
const now = DateTime.now();
$('article.eventlist-event, .eventlist-event').each((_, el) => {
  const item = $(el);
  const link = item.find('.eventlist-title a, a.eventlist-title-link').first();
  const title = link.text().trim();
  const href = link.attr('href');
  if (!title || !href) return;
  const url = new URL(href, source).href;
  const date = item.find('.event-date, .eventlist-meta-date time').first();
  const startEl = item.find('.event-time-localized-start, .event-time-12hr-start').first();
  const endEl = item.find('.event-time-localized-end, .event-time-12hr-end').first();
  const rawDate = date.attr('datetime') || date.text().trim();
  let day = DateTime.fromISO(rawDate, {zone});
  if (!day.isValid) day = DateTime.fromFormat(rawDate, 'MMMM d, yyyy', {zone, locale:'en-US'});
  const parseTime = (s:string) => DateTime.fromFormat(s.replace(/\s+/g,' ').trim().replace(/(\d)(AM|PM)/i,'$1 $2').toUpperCase(),'h:mm a',{zone,locale:'en-US'});
  const combine = (node: typeof startEl) => {
    const iso = DateTime.fromISO(node.attr('datetime') || '', {zone});
    if (iso.isValid && /T/.test(node.attr('datetime') || '')) return iso;
    const t = parseTime(node.text());
    return day.set({hour:t.hour,minute:t.minute,second:0,millisecond:0});
  };
  if (!day.isValid) throw new Error('Unrecognized date: '+title);
  const start = combine(startEl);
  let end = combine(endEl);
  if (!start.isValid || !end.isValid) throw new Error('Unrecognized time: '+title);
  if (end <= start) end = end.plus({days:1});
  if (end < now) return;
  const uid = createHash('sha256').update(url).digest('hex')+'@nyc-calendar';
  const notes = item.find('.eventlist-description').text().match(/(?:TWO SETS|SUGGESTED DONATION)[^\n*]*/gi)?.join('\n') || '';
  events.set(uid,['BEGIN:VEVENT','UID:'+uid,'DTSTAMP:'+stamp(now),'DTSTART:'+stamp(start),'DTEND:'+stamp(end),'SUMMARY:'+escape(title),'LOCATION:'+escape('LunÀtico, 486 Halsey St, Brooklyn, NY'),'DESCRIPTION:'+escape([notes,url].filter(Boolean).join('\n')),'URL:'+url,'TRANSP:TRANSPARENT','END:VEVENT']);
});
if (!events.size) throw new Error('No upcoming events parsed; refusing to publish an empty calendar');
function fold(line:string) {
  let result='', count=0;
  for (const ch of line) { const n=Buffer.byteLength(ch); if(count+n>75){result+='\r\n ';count=1;} result+=ch;count+=n; }
  return result;
}
await mkdir('public/calendars',{recursive:true});
await writeFile('public/calendars/lunatico.ics',['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//NYC Calendar//Lunatico//EN','CALSCALE:GREGORIAN','X-WR-CALNAME:LunÀtico',...Array.from(events.values()).flat(),'END:VCALENDAR'].map(fold).join('\r\n')+'\r\n');
console.log('Published '+events.size+' events');
