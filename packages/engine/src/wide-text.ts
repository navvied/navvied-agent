export const wideText = (text: string): Uint16Array => { const out = new Uint16Array(text.length + 1); for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i); return out; };
