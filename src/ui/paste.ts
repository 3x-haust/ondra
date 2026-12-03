export const longPaste = (text: string) => text.length >= 1500 || text.split("\n").length >= 25;

export const isPastedText = (p: string) => /\/attachments\/paste-\d+\.txt$/.test(p);
