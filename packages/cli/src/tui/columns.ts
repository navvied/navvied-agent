const COLUMNS_WHEN_NOT_REPORTED = 80;

export const columnsOf = (terminal: { columns?: number }): number => (terminal.columns && terminal.columns > 0 ? terminal.columns : COLUMNS_WHEN_NOT_REPORTED);
