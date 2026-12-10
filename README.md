# outage-schedules-ua

DTEK's published power-outage schedules for three regions, read from DTEK's own shutdowns pages every
5 minutes by a GitHub Actions job and written as JSON (each run dispatches the next one five minutes
after it began, whatever happened to it, and retries the dispatch when GitHub's API refuses it; GitHub's
schedule is only the restart, and `gh workflow disable scrape.yml` stops the chain):

| File (branch `data`) | Region | Page |
| --- | --- | --- |
| `kyiv-region.json` | Київщина (ДТЕК КРЕМ) | https://www.dtek-krem.com.ua/ua/shutdowns |
| `kyiv.json` | Київ (ДТЕК КЕМ) | https://www.dtek-kem.com.ua/ua/shutdowns |
| `dnipro.json` | Дніпро (ДТЕК ДнЕМ) | https://www.dtek-dnem.com.ua/ua/shutdowns |

Raw URL: `https://raw.githubusercontent.com/hasshowl/outage-schedules-ua/data/<file>`.

The format is that of [outage-data-ua](https://github.com/uapowerguardkit/outage-data-ua) (schema 1.x:
`fact`, `preset`, `lastUpdateStatus`, `meta`), JSON only, no images. The `data` branch holds one
commit, replaced on every run, so the repository stays small. A region whose page cannot be read
keeps its previous file; `lastUpdateStatus.at` says when it was last read.
