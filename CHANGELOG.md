# Changelog

## 2026-12-04

### Added
- `page` in each file: when DTEK's page was read, whether it was the real page (`form`), and its popup (`#modal-attention`) as HTML or null.

### Fixed
- The schedule is `*/5 * * * *`; `2-59/5` never fired.

### Added (first version)
- DTEK schedules for Київщина, Київ and Дніпро, read every 5 minutes, published as JSON on branch `data`.
