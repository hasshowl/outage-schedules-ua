# Changelog

## 2026-12-30

### Fixed
- `lastUpdateStatus.at` now says when the job last looked, not when the hours last changed: with DTEK's page shut it moves on every run that reads a backup still publishing hours (within 8 h), and stands still when none is. Readers that take 45 minutes without a move for a stopped job raised a false alarm on every quiet stretch. `lastUpdated`, `meta` and the schedule are untouched by such a run, and the run no longer ends as failed.
- A day Світлобот has no outages for reads as "no hours", not as a failed read.
- In an emergency DTEK takes the schedule off its page (29.12, Київ and Київщина from about 10:00Z), and the read was dropped whole, notice included. The notice is now published in `page` beside the previous schedule, whose stamps do not move.

### Added
- When DTEK cannot be read, a schedule newer than ours is taken from outage-data-ua or its copy, with their stamp and `meta.source`.
- Київщина has one more backup, Світлобот's open timetables (CC BY 4.0), which kept getting DTEK's hours after the firewall shut the others out. A day it lists with no outages in any queue is left out: that is also how it writes a day not yet published.
- Київщина's last backup is the Telegram channel «єСвітло Київська область»: used for a day no other backup has, or when its post is over 30 minutes newer than theirs. A post counts only with all twelve queues, clear hours and a date that fits; the hours before it stay as they were.
- `meta.days` in a file made from backups: each day's source, its stamp and «оновлено».

### Changed
- Backups are chosen day by day, from today on, not a whole file at a time: tomorrow can come from one source and today stay with another.
- The log quotes DTEK's firewall when it refuses the page, instead of "no DisconSchedule.fact"; a refusal by country is not retried. All three regions have failed at once since 29.12 18:05Z.

## 2026-12-10

### Fixed
- The next run's dispatch is retried, 8 times over about 5 minutes, when GitHub's API refuses it: one HTTP 500 at 15:49Z stopped the chain for 74 minutes. The job's timeout is 20 minutes, the dispatch step's 11.

## 2026-12-08

### Fixed
- Every run starts the next, a failed, cancelled or timed-out one included; the Playwright install has a 4-minute and the scrape a 5-minute step timeout. A hung install had reached the job's timeout and ended the chain.

## 2026-12-04

### Added
- `page` in each file: when DTEK's page was read, whether it was the real page (`form`), and its popup (`#modal-attention`) as HTML or null.

### Fixed
- The schedule is `*/5 * * * *`; `2-59/5` never fired.
- Each run starts the next one five minutes after it began (`workflow_dispatch` with the run's own token): GitHub's schedule did not fire in either form. The schedule stays as a restart; cancelling a run ends the chain.

### Added (first version)
- DTEK schedules for Київщина, Київ and Дніпро, read every 5 minutes, published as JSON on branch `data`.
