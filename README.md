# NYC Calendar

Subscribe to **NYC - Local Events**: https://sennyeya.github.io/nyc-calendar/calendars/local.ics

Daily public event feed combining the official [Lunatico schedule](https://www.barlunatico.com/music/) with events provided by [Headliner.guide](https://headliner.guide/new-york). Headliner listings retain their event links and attribution. Includes nearby music and arts/culture, plus citywide hardcore, emo, screamo and related genres when tagged or named. Geographic filtering uses a two-mile radius from a public Stuyvesant Heights neighborhood reference point; when coordinates are missing, known neighborhoods/venues are used as an approximation. Covers up to 60 days; source coverage varies. Listings without a reliable start time are omitted. Events are marked free/busy transparent, with no alarms. Toggle calendar visibility in your calendar client.

The original Lunatico-only feed remains available for existing subscribers at `/calendars/lunatico.ics`. You only need the combined feed.

## Development

Node 22: `npm install`, `npm test`, `npm run update`. GitHub Actions builds and publishes the feeds daily using GitHub Pages. If a source fails, the build fails rather than replacing the previously deployed feed with incomplete results.
