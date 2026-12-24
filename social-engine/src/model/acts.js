// Словарь социальных актов. Это интерпретация действия игрока (или NPC),
// а не сам текст: каждый акт обязан ссылаться на дословный фрагмент исходного текста.

// severity — базовая тяжесть 0..5; physical — физический контакт;
// effects — направление изменения измерений отношения у адресата (до учёта личности).
export const ACTS = Object.freeze({
  greet: {severity: 0, effects: {sympathy: 1}},
  small_talk: {severity: 0, effects: {sympathy: 1}},
  request: {severity: 0, effects: {}, needsConsent: true},
  ask_personal: {severity: 1, effects: {irritation: 2}},
  compliment: {severity: 0, effects: {sympathy: 3, attraction: 1}},
  praise_public: {severity: 0, effects: {respect: 2, sympathy: 2}},
  joke: {severity: 0, effects: {sympathy: 2}},
  flirt: {severity: 1, effects: {attraction: 2}},
  tease: {severity: 1, effects: {irritation: 4}},
  mock: {severity: 2, effects: {irritation: 8, respect: -4, resentment: 4, dislike: 4}},
  provoke: {severity: 2, effects: {irritation: 10, resentment: 3, dislike: 4, respect: -3}},
  insult: {severity: 3, effects: {irritation: 12, resentment: 8, dislike: 8, respect: -8, sympathy: -6}},
  challenge: {severity: 2, effects: {irritation: 6, respect: -2}},
  threaten: {severity: 3, effects: {fear: 6, safety: -10, resentment: 6, trust: -8, dislike: 6}},
  invade_space: {severity: 2, physical: true, effects: {irritation: 8, safety: -6, dislike: 3}},
  touch_unwanted: {severity: 3, physical: true, effects: {irritation: 12, safety: -10, resentment: 8, dislike: 8, trust: -8}},
  block_path: {severity: 2, physical: true, effects: {irritation: 8, safety: -6}},
  shove: {severity: 4, physical: true, effects: {irritation: 15, safety: -15, resentment: 12, dislike: 10, trust: -10, fear: 4}},
  strike: {severity: 5, physical: true, effects: {irritation: 20, safety: -25, resentment: 20, dislike: 15, trust: -20, fear: 8}},
  spit: {severity: 4, physical: true, effects: {irritation: 18, resentment: 15, dislike: 15, respect: -10}},
  break_promise: {severity: 2, effects: {trust: -15, resentment: 6, cooperation: -8}},
  betray: {severity: 4, effects: {trust: -35, resentment: 20, dislike: 10, cooperation: -25, safety: -10}},
  lie_exposed: {severity: 3, effects: {trust: -20, resentment: 8, respect: -6}},
  reveal_secret: {severity: 3, effects: {trust: -25, resentment: 12, safety: -8}},
  // Позитивные и восстановительные акты.
  help: {severity: 0, positive: true, effects: {sympathy: 5, trust: 3, cooperation: 5}},
  gift: {severity: 0, positive: true, repair: true, effects: {sympathy: 3}},
  promise: {severity: 0, positive: true, effects: {cooperation: 2}},
  keep_promise: {severity: 0, positive: true, effects: {trust: 8, respect: 3}},
  defend: {severity: 0, positive: true, effects: {sympathy: 6, trust: 5, respect: 4}},
  apology: {severity: 0, positive: true, repair: true, effects: {}},
  make_amends: {severity: 0, positive: true, repair: true, effects: {}},
  persuade: {severity: 0, positive: true, repair: true, effects: {}},
  // Действия, которые описывают уход/игнор со стороны действующего.
  leave: {severity: 0, effects: {}},
  ignore: {severity: 1, effects: {irritation: 2}},
  // v3.6 (только lite-3.6, см. ACTS_V36). Для поступков effects — направление и предельная величина; сколько из этого
  // возникнет у конкретного NPC, решает оценка поступка (lite/deeds.js), а не сам факт акта.
  rescue: {severity: 0, positive: true, effects: {trust: 12, sympathy: 10, respect: 8, cooperation: 6}},
  care: {severity: 0, positive: true, effects: {sympathy: 6, trust: 4, cooperation: 3}},
  refuse_help: {severity: 0, effects: {}},
  state_intention: {severity: 0, effects: {}},
  state_assumption: {severity: 0, effects: {}},
  reschedule_promise: {severity: 0, effects: {}},
  explain_delay: {severity: 0, effects: {}},
  deliver_message: {severity: 0, effects: {}},
  // v3.6, группа C: чувства и близость. Влияние считает lite/hearts.js по конкретному человеку, поэтому effects пусты.
  confess_feelings: {severity: 0, effects: {}},
  propose_closeness: {severity: 0, effects: {}},
  answer_proposal: {severity: 0, effects: {}},
  withdraw_consent: {severity: 0, effects: {}},
  break_up: {severity: 0, effects: {}}
});
/** Виды актов, которые существуют только в правилах lite-3.6. */
export const ACTS_V36 = Object.freeze(new Set(['rescue', 'care', 'refuse_help', 'state_intention', 'state_assumption', 'reschedule_promise', 'explain_delay', 'deliver_message',
  'confess_feelings', 'propose_closeness', 'answer_proposal', 'withdraw_consent', 'break_up']));
export const ACT_KINDS = Object.freeze(Object.keys(ACTS));
export const HOSTILE = new Set(ACT_KINDS.filter(k => ACTS[k].severity >= 2));
export const PHYSICAL = new Set(ACT_KINDS.filter(k => ACTS[k].physical));
export const REPAIR = new Set(ACT_KINDS.filter(k => ACTS[k].repair));

// Реакции NPC. Первая группа — адресат действия; вторая — свидетели.
export const TARGET_REACTIONS = Object.freeze(['comply', 'refuse', 'warn', 'ignore', 'irritation', 'withdraw',
  'end_conversation', 'confront', 'physical_resistance', 'stop_cooperation', 'break_relationship']);
export const WITNESS_REACTIONS = Object.freeze(['ignore', 'disapprove', 'laugh', 'intervene', 'support_target',
  'support_actor', 'leave']);
export const ALL_REACTIONS = Object.freeze([...new Set([...TARGET_REACTIONS, ...WITNESS_REACTIONS])]);
// v3.2: реакции, которые доступны только при явных возможностях сцены (scene.help или присутствующий персонал).
// Склонность к ним в личности необязательна: прежние персонажи остаются корректными, при её отсутствии
// склонность выводится из темперамента (см. appraise.js, callHelpTendency), а не задаётся единым числом.
export const SCENE_REACTIONS = Object.freeze(['call_help']);

// Как свидетель «читает» реакцию адресата в терминах актов (для оценки по своим ценностям).
export const REACTION_AS_ACT = Object.freeze({
  physical_resistance: 'shove', confront: 'challenge', warn: 'threaten', laugh: 'mock', support_actor: 'mock'
});

export const RELATION_DIMS = Object.freeze(['trust', 'respect', 'sympathy', 'attraction', 'fear', 'irritation',
  'resentment', 'dislike', 'safety', 'cooperation']);

/** v3.6: отдельные чувства к человеку. Появляются только в lite-3.6; из других измерений (доверия, симпатии, влечения) не выводятся. */
export const HEART_DIMS = Object.freeze(['romance', 'attachment', 'love']);
/** v3.6: на что человек может согласиться. Каждое — отдельное решение; согласие на одно не распространяется на другое. */
export const STEPS = Object.freeze(['date', 'embrace', 'kiss', 'intimacy', 'relationship']);

export const GOAL_TRIGGERS = Object.freeze(['boundary_violated', 'humiliated_publicly', 'threatened', 'attacked',
  'betrayed', 'helped', 'apologized_to', 'witnessed_violence', 'witnessed_harm_to_attached', 'witnessed_humiliation',
  'heard_rumor']);
export const INTENTION_KINDS = Object.freeze(['avoid', 'warn_others', 'spread_rumor', 'complain_to_authority',
  'retaliate', 'seek_support', 'reconcile', 'protect', 'confront_later', 'investigate']);

export const REACTION_LABELS = Object.freeze({
  comply: 'соглашается', refuse: 'прямо отказывает', warn: 'предупреждает', ignore: 'не обращает внимания',
  irritation: 'раздражается', withdraw: 'уходит', end_conversation: 'прекращает разговор',
  confront: 'вступает в открытую конфронтацию', physical_resistance: 'оказывает физическое сопротивление',
  stop_cooperation: 'прекращает сотрудничество', break_relationship: 'разрывает отношения',
  disapprove: 'выражает неодобрение', laugh: 'смеётся', intervene: 'вмешивается',
  support_target: 'встаёт на сторону пострадавшего', support_actor: 'поддерживает зачинщика', leave: 'покидает место',
  call_help: 'зовёт на помощь'
});

// v3.2: исполняемые действия NPC — результат решения, который меняет сцену или дальнейшее взаимодействие.
export const ACTION_LABELS = Object.freeze({
  leave_scene: 'уходит из сцены', step_away: 'отходит в сторону', stop_service: 'перестаёт обслуживать',
  call_for_help: 'пытается позвать на помощь'
});
// Акты, требующие согласия адресата: у каждого свой ответ (служебная просьба и личная — разные вещи).
export const CONSENT_ACTS = Object.freeze({request: 'service', ask_personal: 'personal'});
