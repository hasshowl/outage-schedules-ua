# Changelog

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
