// v3.5: места для тестов живого окружения (репертуар — входные данные места, его описал бы рассказчик).
/** Двор жилого дома: репертуар задаёт рассказчик; числа — входные данные места, а не настройки движка. */
export const YARD = () => ({
  id: 'yard', title: 'Двор дома на Баумана', kind: 'двор жилого дома', noise_base: 0.3,
  rhythm: [{when: '00:00-06:00', busy: 0}, {when: '06:00-09:00', busy: 0.5}, {when: '09:00-17:00', busy: 0.3},
    {when: '17:00-22:00', busy: 0.9}, {when: '22:00-24:00', busy: 0.2}],
  figures: [
    {type: 'neighbor', label: 'соседка с сумками', activity: 'несёт продукты домой', when: ['18:00-20:00'], stay_min: 5, stay_max: 15, weight: 1, max: 1, regular: true},
    {type: 'grandpa', label: 'дед с газетой', activity: 'читает газету на лавочке', when: ['08:00-12:00'], stay_min: 60, stay_max: 120, weight: 1, max: 1, regular: true},
    {type: 'passerby', label: 'прохожий', activity: 'идёт через двор', when: ['06:00-23:00'], stay_min: 1, stay_max: 5, weight: 6, max: 6},
    {type: 'smokers', label: 'мужики у гаражей', activity: 'курят и спорят о футболе', when: ['17:00-23:00'], stay_min: 10, stay_max: 40, weight: 1, max: 2}
  ],
  happenings: [
    {type: 'dog', label: 'во дворе лает собака', tier: 'ambient', when: ['06:00-23:00'], per_hour: 1, lasts_min: 1, lasts_max: 3, cooldown_h: 1, reach: 'whole', cause: 'собака из соседнего подъезда'},
    {type: 'teens', label: 'подростки громко спорят у подъезда', tier: 'notable', when: ['18:00-23:00'], per_hour: 0.5, min_busy: 0.4, lasts_min: 5, lasts_max: 20,
      cooldown_h: 6, loud: true, reach: 'part', cause: 'компания подростков собирается у подъезда по вечерам'},
    {type: 'car', label: 'к магазину подъезжает машина с товаром', tier: 'notable', when: ['07:00-21:00'], per_hour: 0.3, lasts_min: 5, lasts_max: 15,
      cooldown_h: 3, reach: 'part', cause: 'завоз в магазин на углу'},
    {type: 'fight', label: 'ночная драка у гаражей', tier: 'critical', when: ['22:00-04:00'], per_hour: 0.08, lasts_min: 5, lasts_max: 15, cooldown_h: 48,
      loud: true, reach: 'part', offscreen: true, cause: 'пьяные компании у гаражей по ночам',
      effects: [{kind: 'condition', label: 'разбито стекло в двери подъезда', lasts_h: 72}, {kind: 'rumor'}]},
    {type: 'ambulance', label: 'деду с лавочки стало плохо, увезла скорая', tier: 'critical', when: ['08:00-12:00'], per_hour: 0.02, lasts_min: 10, lasts_max: 20,
      cooldown_h: 240, reach: 'whole', offscreen: true, cause: 'возраст и больное сердце',
      effects: [{kind: 'regular_absent', figure: 'grandpa', lasts_h: 120}, {kind: 'rumor'}]}
  ],
  associated_npcs: [{id: 'vera', role: 'lives', when: ['18:00-08:00']}, {id: 'nina', role: 'frequents', when: ['17:00-21:00']}]
});
export const SHOP = () => ({id: 'shop', title: 'Магазин «Продукты» на углу', kind: 'продуктовый магазин', noise_base: 0.2,
  rhythm: [{when: '08:00-21:00', busy: 0.6}],
  figures: [{type: 'cashier', label: 'кассирша', activity: 'пробивает покупки', when: ['08:00-21:00'], stay_min: 600, stay_max: 780, weight: 1, max: 1, regular: true}],
  happenings: []});

