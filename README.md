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
keeps its previous file. Two stamps: `lastUpdated` is when the schedule was last taken from DTEK, and
`lastUpdateStatus.at` when this job last looked and could have learnt of a change. A job or a source that
has stopped stops the second; hours that simply did not change do not.

When DTEK gives no schedule:

- **An emergency.** DTEK takes the schedule off the page and leaves a notice. The file keeps the previous
  schedule and its stamps, and gets a fresh `page` (`at`, `form`, `popup`).
- **A page that cannot be read.** Each day from today on is taken from the best source that has it, with that
  source's stamp. `meta.days` names the source of each day, `meta.source` that of the newest.
  1. The newest of these, which copy DTEK's data by machine: what is published here already,
     [outage-data-ua](https://github.com/uapowerguardkit/outage-data-ua),
     [its copy](https://github.com/osinniy/outage-data-ua-clean) and, for Київщина,
     [Світлобот's timetables](https://github.com/Svitlobot-official/timetables): data © Світлобот
     (https://svitlobot.in.ua), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), converted here to DTEK's format.
  2. For Київщина, the Telegram channel [єСвітло Київська область](https://t.me/s/esvitlo_kyiv_oblast), unofficial and
     typed by people: only for a day nobody above has, or when its post is over 30 minutes newer.

  Measured against DTEK's page, 2-29.12: the hours still ahead were right 91% of the time in Світлобот and 66% in
  єСвітло, which skips about half of DTEK's changes; but a schedule that has stopped moving is less right than a post
  made after it. Hours can be published while DTEK says the schedules are not in force: only `page.popup` tells of an emergency.
- **Whether it still looks.** With DTEK's page shut, `lastUpdateStatus.at` moves on every run that reads a backup
  which has published hours in the last 8: Світлобот for any of its regions, the channel for Київщина. The two
  mirrors do not count, since they need DTEK's page as we do, and nor does DTEK's page without a schedule, which an
  emergency and a changed markup leave alike.
- **DTEK's firewall.** The log quotes its reason. "Error 15 … country address that is blocked" is DTEK refusing
  foreign addresses, GitHub's runners included: nothing here gets round that, and the runs carry on until it is lifted.
