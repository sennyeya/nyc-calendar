import { load } from 'cheerio';
import { DateTime } from 'luxon';
import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const source = 'https://www.barlunatico.com/music/';
const zone = 'America/New_York';
const escape = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
const stamp = (d: DateTime) => d.toUTC().toFormat("yyyyMMdd'T'HHmmss'Z'");

function eventLinks(html: string, now: DateTime) {
  const $ = load(html);
  const links = new Map<string, string>();
  $('a[href]').each((_, el) => {
    const a = $(el);
    let url: URL;
    try { url = new URL(a.attr('href')!, source); } catch { return; }
    if (url.origin !== new URL(source).origin) return;
    const match = url.pathname.match(/^\/calendar\/(\d{4})\/(\d{1,2})\/(\d{1,2})\/[^/]+\/?$/);
    if (!match) return;
    const day = DateTime.fromObject({year:+match[1], month:+match[2], day:+match[3]}, {zone});
    // Squarespace can reuse an old date in the URL for a new performance.
    // Filter on the real event timestamp from its Google Calendar link in main().
    if (!day.isValid) return;
    url.search = ''; url.hash = ''; url.pathname = url.pathname.replace(/\/$/, '');
    const title = a.text().trim();
    if (!links.has(url.href)) links.set(url.href, '');
    if (title && !/^(?:read more\b.*|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}|previous|next)$/i.test(title))
      links.set(url.href, title);
  });
  return links;
}

function calendarDetails(html: string, listingTitle: string) {
  const $ = load(html);
  for (const el of $('a[href]').toArray()) {
    let url: URL;
    try { url = new URL($(el).attr('href')!, source); } catch { continue; }
    if (!/(^|\.)google\.com$/.test(url.hostname) || !url.pathname.includes('/calendar/')) continue;
    const dates = url.searchParams.get('dates')?.split('/');
    if (!dates || dates.length !== 2) continue;
    const parse = (s: string) => DateTime.fromFormat(s, "yyyyMMdd'T'HHmmss'Z'", {zone:'UTC'});
    const start = parse(dates[0]), end = parse(dates[1]);
    if (!start.isValid || !end.isValid || end <= start) continue;
    const title = listingTitle || load(url.searchParams.get('text') || '', {}, false).text().trim();
    if (!title) continue;
    const notes = $('body').text().match(/(?:TWO SETS|SUGGESTED DONATION)[^\n*]*/gi)?.join('\n') || '';
    return {title, start, end, notes};
  }
  throw new Error('No valid Google Calendar event link');
}

async function fetchPage(url: string) {
  let failure: unknown;
  for (let attempt=1; attempt<=3; attempt++) {
    try {
      const response = await fetch(url, {signal:AbortSignal.timeout(30000), headers:{'User-Agent':'Mozilla/5.0 (compatible; nyc-calendar/1.0)', Accept:'text/html'}});
      if (!response.ok) throw new Error('HTTP '+response.status);
      return await response.text();
    } catch (err) {
      failure = err;
      if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 1000*attempt));
    }
  }
  throw new Error('Could not fetch '+url, {cause:failure});
}

function fold(line: string) {
  let result='', count=0;
  for (const ch of line) { const n=Buffer.byteLength(ch); if(count+n>75){result+='\r\n ';count=1;} result+=ch;count+=n; }
  return result;
}

async function main() {
  const now = DateTime.now();
  const links = eventLinks(await fetchPage(source), now);
  console.log('Found '+links.size+' dated event links');
  if (!links.size) throw new Error('No upcoming event links found; refusing to publish an empty calendar');
  const events: string[][] = [];
  for (const [url, listingTitle] of links) {
    let details;
    try { details = calendarDetails(await fetchPage(url), listingTitle); }
    catch (err) { throw new Error('Unable to parse '+url+'; keeping previous calendar', {cause:err}); }
    const {title,start,end,notes} = details;
    if (end < now) continue;
    const uid = createHash('sha256').update(url).digest('hex')+'@nyc-calendar';
    events.push(['BEGIN:VEVENT','UID:'+uid,'DTSTAMP:'+stamp(now),'DTSTART:'+stamp(start),'DTEND:'+stamp(end),'SUMMARY:'+escape(title),'LOCATION:'+escape('LunÀtico, 486 Halsey St, Brooklyn, NY'),'DESCRIPTION:'+escape([notes,url].filter(Boolean).join('\n')),'URL:'+url,'TRANSP:TRANSPARENT','END:VEVENT']);
    console.log(stamp(start)+' '+title);
  }
  if (!events.length) throw new Error('No upcoming events parsed; refusing to publish an empty calendar');
  await mkdir('public/calendars',{recursive:true});
  await writeFile('public/calendars/lunatico.ics',['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//NYC Calendar//Lunatico//EN','CALSCALE:GREGORIAN','X-WR-CALNAME:LunÀtico',...events.flat(),'END:VCALENDAR'].map(fold).join('\r\n')+'\r\n');
  console.log('Published '+events.length+' events');
}

if (process.argv.includes('--test')) {
  const now = DateTime.fromISO('2026-12-06T17:00:00',{zone});
  const path = '/calendar/2026/12/6/eddie-barbash-amp-joe-saylor';
  const links = eventLinks('<a href="'+path+'">Dec 6</a><a href="'+path+'">Eddie Barbash &amp; Joe Saylor</a><a href="'+path+'">Read more →</a><a href="/calendar/2026/11/1/past">Past</a>',now);
  assert.equal(links.size,2); // A stale URL date does not establish the actual event date.
  assert.equal([...links.values()][0],'Eddie Barbash & Joe Saylor');
  const details = calendarDetails('<a href="https://www.google.com/calendar/event?action=TEMPLATE&amp;dates=20261207T020000Z%2F20261207T043000Z&amp;text=Eddie+Barbash+%26amp%3B+Joe+Saylor">gCal</a>','');
  assert.equal(details.title,'Eddie Barbash & Joe Saylor');
  assert.equal(stamp(details.start),'20261207T020000Z');
  assert.equal(stamp(details.end),'20261207T043000Z');
  assert.equal(details.start.setZone(zone).hour,21);
  assert.equal(details.end.setZone(zone).toFormat('HH:mm'),'23:30');
  const reused = eventLinks('<a href="/calendar/2024/9/16/malaya-sol">Malaya Sol</a>',now);
  assert.equal(reused.size,1);
  const overnight = calendarDetails('<a href="https://www.google.com/calendar/event?dates=20261207T030000Z%2F20261207T063000Z">gCal</a>','Late show');
  assert.equal(overnight.end.setZone(zone).toFormat('yyyy-MM-dd HH:mm'),'2026-12-07 01:30');
  assert.throws(()=>calendarDetails('<p>no calendar link</p>','Bad event'));
  assert.equal(eventLinks('<p>no events</p>',now).size,0);
  console.log('Parser regression tests passed');
} else {
  await main();
}
