// v3.6, группа F: схема наблюдаемых признаков. visible — то, что видно; hidden — то, чего не видит никто из NPC и рассказчик.
import {arr, id, num, obj, oneOf, str} from '../schema.js';

export const FEATURE_KINDS = Object.freeze(['clothes', 'condition', 'mark', 'build', 'injury', 'item', 'manner']);
const feature = obj({id, kind: oneOf(FEATURE_KINDS), label: str(200, 1), salience: num(0, 1), themes: arr(str(60, 1), 10)}, ['id', 'kind', 'label', 'salience']);
export const appearanceSchema = obj({visible: arr(feature, 30), hidden: arr(obj({id, label: str(300, 1)}, ['id', 'label']), 30)}, ['visible']);
export const appearanceChangeSchema = obj({kind: oneOf(['add', 'update', 'remove', 'reveal', 'hide']), feature, feature_id: id}, ['kind']);

