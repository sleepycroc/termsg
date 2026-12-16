const ATTRIBUTION_END = [/\bwrote:\s*$/i, /님이 작성:\s*$/, /작성:\s*$/];
const ATTRIBUTION_START = [/^On\s/i, /^\d{4}년\s/, /^\d{4}[-./]\d{1,2}[-./]\d{1,2}/];
const SEPARATORS = [
  /^-{2,}\s*(original message|forwarded message|원본 메시지|전달된 메시지)/i,
  /^_{10,}\s*$/,
];

function endsAttribution(line: string): boolean {
  return ATTRIBUTION_END.some((pattern) => pattern.test(line));
}

function startsAttribution(line: string): boolean {
  return ATTRIBUTION_START.some((pattern) => pattern.test(line));
}

function quoteStart(lines: readonly string[]): number {
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line.startsWith(">")) return index;
    if (SEPARATORS.some((pattern) => pattern.test(line))) return index;
    if (startsAttribution(line) && endsAttribution(line)) return index;
    const next = lines[index + 1]?.trim();
    if (next !== undefined && startsAttribution(line) && endsAttribution(next)) return index;
  }
  return lines.length;
}

export function trimQuotedReply(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  return lines.slice(0, quoteStart(lines)).join("\n").trim();
}
