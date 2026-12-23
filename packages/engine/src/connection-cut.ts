export const CUT_NOTE = "The connection dropped while you were answering. Go on from exactly where you stopped, without repeating what you already said.";

export const cutNotice = (model: string): string => `The connection to ${model} was cut while it answered. Going on from where it stopped.`;

export const cutWords = (model: string): string => `The connection to ${model} was cut while it answered, and it did not come back. Send again to go on.`;
