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
keeps its previous file; `lastUpdateStatus.at` says when its schedule was last read.

When DTEK gives no schedule:

- **An emergency.** DTEK takes the schedule off the page and leaves a notice. The file keeps the previous
  schedule and its stamps, and gets a fresh `page` (`at`, `form`, `popup`).
- **A page that cannot be read.** The schedule comes from [outage-data-ua](https://github.com/uapowerguardkit/outage-data-ua)
  or [its copy](https://github.com/osinniy/outage-data-ua-clean) when theirs is newer than ours, stamped with
  their time; `meta.source` names where it came from. For Київщина
  [Світлобот's timetables](https://github.com/Svitlobot-official/timetables) are asked too: data © Світлобот
  (https://svitlobot.in.ua), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), converted here to DTEK's
  format. They say nothing about emergencies: hours can be there while DTEK says the schedules are not in force.
- **DTEK's firewall.** The log quotes its reason. "Error 15 … country address that is blocked" is DTEK refusing
  foreign addresses, GitHub's runners included: nothing here gets round that, and the runs carry on until it is lifted.
