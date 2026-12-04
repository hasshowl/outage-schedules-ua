# Changelog

## 2026-12-04

### Added
- `page` in each file: when DTEK's page was read, whether it was the real page (`form`), and its popup (`#modal-attention`) as HTML or null.

### Fixed
- The schedule is `*/5 * * * *`; `2-59/5` never fired.
- Each run starts the next one five minutes after it began (`workflow_dispatch` with the run's own token): GitHub's schedule did not fire in either form. The schedule stays as a restart; cancelling a run ends the chain.

### Added (first version)
- DTEK schedules for Київщина, Київ and Дніпро, read every 5 minutes, published as JSON on branch `data`.
