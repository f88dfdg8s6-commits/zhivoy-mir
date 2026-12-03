// Сборка docs/CONSTITUTION.md из авторского текста и реестра исполнения (единственные источники).
// Запуск: node constitution/render-doc.mjs > docs/CONSTITUTION.md ; тест сверяет файл с результатом.
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {parseConstitution} from '../src/constitution/text.js';
import {BUNDLED_TEXT_PATH, LEVELS, enforcementRegistry} from '../src/constitution/store.js';
import {hashOf} from '../src/util.js';

export function renderConstitutionDoc() {
  const c = parseConstitution(readFileSync(BUNDLED_TEXT_PATH, 'utf8'));
  const reg = enforcementRegistry();
  const count = k => c.articles.filter(a => reg.articles[a.id].level === k).length;
  const out = [`# Конституция «Живой мир»: текст и честный уровень исполнения`, '',
    'Файл собирается командой `node constitution/render-doc.mjs` из `constitution/living-world.txt` (авторский текст, не изменяется) и `constitution/enforcement.json` (реестр исполнения). Не редактируйте его вручную.', '',
    `Хеш текста: \`${c.text_hash}\`. Статей: ${c.articles.length}.`, '',
    '## Уровни исполнения', '', '| Уровень | Значение | Статей |', '|---|---|---|',
    ...Object.entries(LEVELS).map(([k, v]) => `| \`${k}\` | ${v} | ${count(k)} |`), '',
    'Ни одна статья не обеспечена кодом целиком. В обычном ChatGPT (без строгого шлюза) пункты уровня «контролёр» не проверяются никем, а код проверяет только текст, переданный в `submit_narration`: модель может показать игроку другой. Конституция не служит обходу ограничений подключённой языковой модели.', '',
    '| Статья | Уровень | Исполнитель |', '|---|---|---|',
    ...c.articles.map(a => `| ${a.number}. ${a.title} | \`${reg.articles[a.id].level}\` | ${reg.articles[a.id].components.join(', ')} |`), ''];
  for (const a of c.articles) {
    const e = reg.articles[a.id];
    const fresh = e.text_hash === hashOf(a.text);
    out.push(`## ${a.number}. ${a.title}`, '', '<details><summary>Полный текст статьи</summary>', '', '```text', a.text.trim(), '```', '', '</details>', '',
      `- **Уровень:** \`${e.level}\` — ${e.status}${fresh ? '' : ' (запись устарела: статья изменена)'}`,
      `- **Исполняющий компонент:** ${e.components.join(', ')}`,
      `- **Что обеспечивает код:** ${e.code || 'ничего'}`,
      `- **Что проверяет контролёр (строгий режим):** ${e.controller || 'не проверяется'}`,
      `- **Что должен делать рассказчик:** ${e.narrator}`,
      `- **Тесты:** ${e.tests.length ? e.tests.map(t => `\`${t.file}\` «${t.title}…»`).join('; ') : 'нет'}`,
      `- **Мутанты:** ${e.mutants.length ? e.mutants.map(m => `«${m}»`).join('; ') : 'нет'}`,
      `- **Ограничения:** ${e.limits}`, '');
  }
  out.push('## Главный принцип', '', '```text', c.principle.text.trim(), '```', '');
  return out.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.stdout.write(renderConstitutionDoc());
