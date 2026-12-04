// Single source of truth for board types. boards.json is read by the Worker
// (FETCHERS in index.ts must have exactly these keys) and by
// tools/import-companies.mjs, so re-imports never deactivate a live board.
import boards from "./boards.json";

export const FETCHABLE_BOARD_TYPES: readonly string[] = boards.fetchable;
export const NON_FETCHABLE_BOARD_TYPES: readonly string[] = boards.nonFetchable;
