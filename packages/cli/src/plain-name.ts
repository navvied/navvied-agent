import { MOST_DEVICE_NAME_CHARS } from "@navvied/protocol";

const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]+/g;

export const plainName = (name: string): string => name.replace(UNPRINTABLE, " ").replace(/\s+/g, " ").trim().slice(0, MOST_DEVICE_NAME_CHARS);
