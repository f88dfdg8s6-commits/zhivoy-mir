// Диагностика симуляций (tools/social-sim.mjs): счётчик этапов, на которых возможность становится или не становится событием.
// На состояние, журнал и случайность не влияет; без подписчика ничего не делает.
let sink = null;
export const traceTo = f => { sink = f; };
export const trace = (stage, n = 1) => { if (sink) sink(stage, n); };
