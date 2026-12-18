/* Built-in rule-based Coach adapter.
 *
 * Runs completely in-process without spawning a child process or calling any
 * paid external API, so every fresh GymOn instance has a working AI Coach
 * out of the box.
 */
import { ENGINE_VERSION, runBuiltin } from '../core/builtin-engine.js';

export default {
  id: 'builtin',
  spawns: false,
  async check() {
    return { ok: true, version: ENGINE_VERSION };
  },
  async invoke({ prompt }) {
    try {
      const result = runBuiltin(prompt);
      return {
        code: 0,
        text: JSON.stringify(result),
        stderr: '',
        timedOut: false,
        spawnError: false
      };
    } catch (e) {
      return {
        code: 1,
        text: '',
        stderr: String(e?.message || e || 'builtin engine error'),
        timedOut: false,
        spawnError: false
      };
    }
  }
};
