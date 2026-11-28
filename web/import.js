import {importJSON, readLegacy} from './model.js';

const decoder = new TextDecoder('utf-8',{fatal:true});
const LIMIT = 1_600_000;

async function extract(entry, view, data) {
  const {offset,end,method,expected} = entry;
  if (offset + 30 > end || view.getUint32(offset,true) !== 0x04034b50) throw Error('Повреждён заголовок файла внутри ZIP.');
  const start = offset + 30 + view.getUint16(offset+26,true) + view.getUint16(offset+28,true);
  if (start + entry.compressed > end) throw Error('Повреждены данные файла внутри ZIP.');
  const body = data.slice(start,start+entry.compressed);
  if (method === 0) {
    if (body.length !== expected) throw Error('Размер файла в ZIP не совпадает с оглавлением.');
    return decoder.decode(body);
  }
  let stream;
  try { stream = new DecompressionStream('deflate-raw'); }
  catch { throw Error('Этот браузер не распаковывает ZIP. Откройте архив в «Файлах» и загрузите «Актуальный канон» в TXT.'); }
  const reader = new Blob([body]).stream().pipeThrough(stream).getReader();
  const output = new Uint8Array(expected);
  let written = 0;
  try {
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      if (written+value.length > expected) throw Error('Размер распакованного файла превышает заявленный в ZIP.');
      output.set(value,written);
      written += value.length;
    }
  } catch(error) { await reader.cancel().catch(()=>{}); throw error; }
  if (written !== expected) throw Error('Файл внутри архива неполный.');
  return decoder.decode(output);
}

export async function unzipText(buffer) {
  const view = new DataView(buffer);
  const data = new Uint8Array(buffer);
  const u32 = i=>view.getUint32(i,true);
  const u16 = i=>view.getUint16(i,true);
  let tail = data.length-22;
  const stop = Math.max(0,tail-65535);
  while (tail >= stop && (u32(tail) !== 0x06054b50 || tail+22+u16(tail+20) !== data.length)) tail--;
  if (tail < stop || u16(tail+4) || u16(tail+6)) throw Error('Не удалось прочитать ZIP. Нужен обычный архив без пароля.');
  const count = u16(tail+10), end = u32(tail+16);
  if (count > 120 || end > tail || u32(tail+12) > tail-end) throw Error('ZIP слишком большой или повреждён.');
  let at = end, total = 0;
  const entries = [];
  for (let i=0;i<count;i++) {
    if (at+46 > tail || u32(at) !== 0x02014b50) throw Error('Оглавление ZIP повреждено.');
    const nameBytes = u16(at+28), next = at+46+nameBytes+u16(at+30)+u16(at+32);
    if (next > tail) throw Error('Оглавление ZIP повреждено.');
    const name = decoder.decode(data.slice(at+46,at+46+nameBytes)).split('/').at(-1);
    if (name && !name.startsWith('.') && /\.(txt|md|json)$/i.test(name)) {
      const method = u16(at+10), expected = u32(at+24);
      total += expected;
      if (total > LIMIT || (u16(at+8)&1) || ![0,8].includes(method)) throw Error('Для импорта нужен ZIP до 1,6 МБ в распакованном виде, без пароля.');
      entries.push({name,offset:u32(at+42),end,method,expected,compressed:u32(at+20)});
    }
    at = next;
  }
  return Promise.all(entries.map(async entry=>({name:entry.name,text:await extract(entry,view,data)})));
}

export async function importSave(file) {
  if (file.size > LIMIT) throw Error('Для импорта нужен файл до 1,6 МБ.');
  const prefix = new Uint8Array(await file.slice(0,4).arrayBuffer());
  const zip = prefix[0] === 0x50 && prefix[1] === 0x4b;
  if (/\.zip$/i.test(file.name) || zip) {
    const files = await unzipText(await file.arrayBuffer());
    const full = files.find(f=>/\.json$/i.test(f.name) && /"format"\s*:\s*"zhivoy-mir"/.test(f.text.slice(0,1000)));
    return full ? importJSON(full.text) : readLegacy(files.filter(f=>/\.(txt|md)$/i.test(f.name)));
  }
  const text = await file.text();
  if (/\.json$/i.test(file.name) || text.trimStart().startsWith('{')) return importJSON(text);
  if (/\.(txt|md)$/i.test(file.name) || /АКТУАЛЬНЫЙ КАНОН/i.test(text.slice(0,1300))) return readLegacy([{name:file.name,text}]);
  throw Error('Выберите сохранение в формате JSON, ZIP или TXT.');
}
