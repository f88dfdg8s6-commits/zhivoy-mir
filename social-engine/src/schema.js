// Минимальный валидатор JSON-схем для входа MCP и внутренних команд.
// Неизвестные поля всегда отклоняются: так модель не может «протащить» изменения состояния
// через лишние параметры.
import {fail} from './util.js';

export const str = (maxLength = 2000, minLength = 0) => ({type: 'string', maxLength, minLength});
export const id = {type: 'string', minLength: 1, maxLength: 100, pattern: '^[A-Za-z0-9_.:-]+$'};
export const int = (minimum, maximum) => ({type: 'integer', minimum, maximum});
export const num = (minimum, maximum) => ({type: 'number', minimum, maximum});
export const bool = {type: 'boolean'};
export const arr = (items, maxItems = 100, minItems = 0) => ({type: 'array', items, maxItems, minItems});
export const obj = (properties, required = [], extra = false) => ({type: 'object', properties, required, additionalProperties: extra});
export const map = (values, maxProperties = 200) => ({type: 'object', properties: {}, required: [], additionalProperties: values, maxProperties});
export const oneOf = values => ({type: 'string', enum: values});

export function check(value, schema, path = 'input') {
  const bad = message => fail('INVALID_INPUT', `${path}: ${message}`);
  if (schema.enum) {
    if (!schema.enum.includes(value)) bad(`допустимы только ${schema.enum.join(', ')}`);
    return;
  }
  switch (schema.type) {
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) bad('ожидается объект');
      for (const key of schema.required ?? []) if (!Object.hasOwn(value, key)) bad(`нет обязательного поля ${key}`);
      const keys = Object.keys(value);
      if (schema.maxProperties && keys.length > schema.maxProperties) bad('слишком много полей');
      for (const key of keys) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') bad(`запрещённое поле ${key}`);
        if (schema.properties && Object.hasOwn(schema.properties, key)) check(value[key], schema.properties[key], `${path}.${key}`);
        else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') check(value[key], schema.additionalProperties, `${path}.${key}`);
        else if (!schema.additionalProperties) bad(`неизвестное поле ${key}`);
      }
      return;
    }
    case 'array':
      if (!Array.isArray(value)) bad('ожидается массив');
      if (value.length > (schema.maxItems ?? Infinity)) bad(`не более ${schema.maxItems} элементов`);
      if (value.length < (schema.minItems ?? 0)) bad(`не менее ${schema.minItems} элементов`);
      value.forEach((item, i) => check(item, schema.items, `${path}[${i}]`));
      return;
    case 'string':
      if (typeof value !== 'string') bad('ожидается строка');
      if (value.length > schema.maxLength) bad(`не длиннее ${schema.maxLength} символов`);
      if (value.length < (schema.minLength ?? 0)) bad('слишком короткая строка');
      if (value.includes('\u0000')) bad('недопустимый нулевой символ');
      if (schema.pattern && !new RegExp(schema.pattern).test(value)) bad('недопустимые символы');
      return;
    case 'integer':
      if (!Number.isSafeInteger(value) || value < schema.minimum || value > schema.maximum) bad(`целое ${schema.minimum}..${schema.maximum}`);
      return;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value) || value < schema.minimum || value > schema.maximum) bad(`число ${schema.minimum}..${schema.maximum}`);
      return;
    case 'boolean':
      if (typeof value !== 'boolean') bad('ожидается логическое значение');
      return;
    default:
      return;
  }
}
