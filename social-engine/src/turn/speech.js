// Детерминированное извлечение прямой речи игрока из исходного текста.
// Мастер не может «забыть» реплику: сегменты извлекает сервер, а не модель.

const PAIRS = [['«', '»'], ['“', '”'], ['„', '“'], ['"', '"']];

function quotedSpans(text) {
  const out = [];
  for (const [open, close] of PAIRS) {
    let depth = 0, start = -1;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (open === close) {
        if (ch === open) {
          if (start < 0) start = i + 1;
          else { out.push({start, end: i}); start = -1; }
        }
        continue;
      }
      if (ch === open) { if (depth === 0) start = i + 1; depth++; }
      else if (ch === close && depth > 0) { depth--; if (depth === 0) out.push({start, end: i}); }
    }
  }
  return out;
}

function dialogueSpans(text) {
  const out = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    const m = line.match(/^(\s*[—–-]\s+)/);
    if (m) {
      // «— Реплика, — сказал я. — Продолжение.» : чётные части — речь, нечётные — авторский текст.
      const body = line.slice(m[1].length);
      const parts = body.split(/(\s[—–]\s)/);
      let pos = offset + m[1].length, idx = 0;
      for (const part of parts) {
        if (/^\s[—–]\s$/.test(part)) { pos += part.length; continue; }
        if (idx % 2 === 0 && part.trim()) out.push({start: pos, end: pos + part.length});
        idx++; pos += part.length;
      }
    }
    offset += line.length + 1;
  }
  return out;
}

export function extractSpeech(text) {
  const spans = [...quotedSpans(text), ...dialogueSpans(text)].sort((a, b) => a.start - b.start);
  const kept = [];
  for (const s of spans) {
    if (kept.some(k => s.start >= k.start && s.end <= k.end)) continue; // вложенная цитата уже покрыта
    kept.push(s);
  }
  return kept.map(s => text.slice(s.start, s.end).trim().replace(/[,;:]+$/, '').trim()).filter(t => t.length > 0);
}
