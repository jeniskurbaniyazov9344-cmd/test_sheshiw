'use strict';
/** Oddiy, vaqt tamg'ali log. Render loglarida o'qish qulay bo'lsin. */

function stamp() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

const log = {
  info: (...a) => console.log(`[${stamp()}] •`, ...a),
  warn: (...a) => console.warn(`[${stamp()}] ⚠`, ...a),
  error: (...a) => console.error(`[${stamp()}] ✖`, ...a),
  ok: (...a) => console.log(`[${stamp()}] ✓`, ...a)
};

module.exports = log;
