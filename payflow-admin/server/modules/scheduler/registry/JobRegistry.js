const ScheduledJob = require('../models/ScheduledJob');

/**
 * In-memory registry: handlerId → { handler: async fn, meta: { name, description } }
 */
class JobRegistry {
  constructor() {
    this._map = new Map();
  }

  /**
   * Register a handler function under a unique handlerId.
   * @param {string} handlerId - Unique identifier (used in ScheduledJob.handler field)
   * @param {Function} handler - async (payload, step) => void
   * @param {{ name?: string, description?: string }} [meta]
   */
  register(handlerId, handler, meta = {}) {
    this._map.set(handlerId, { handler, meta });
  }

  /**
   * Retrieve a registered handler function.
   * @param {string} handlerId
   * @returns {Function|undefined}
   */
  get(handlerId) {
    return this._map.get(handlerId)?.handler;
  }

  /**
   * List all registered handler IDs.
   * @returns {string[]}
   */
  list() {
    return Array.from(this._map.keys());
  }

  /**
   * List all registered handler metadata.
   * @returns {Array<{ handlerId: string, name: string, description: string }>}
   */
  listMeta() {
    return Array.from(this._map.entries()).map(([handlerId, { meta }]) => ({
      handlerId,
      name: meta.name || handlerId,
      description: meta.description || ''
    }));
  }

  /**
   * syncToDB — auto-insert a disabled stub row in the DB for every handler
   * that is not yet registered as a ScheduledJob. This lets admins see new
   * handlers in the UI and configure a schedule without manual DB seeding.
   */
  async syncToDB() {
    const handlerIds = this.list();
    for (const handlerId of handlerIds) {
      const meta = this._map.get(handlerId)?.meta || {};
      try {
        const exists = await ScheduledJob.exists({ handler: handlerId });
        if (!exists) {
          await ScheduledJob.create({
            jobId:        `auto-${handlerId}`,
            name:         meta.name || handlerId,
            description:  meta.description || `Auto-registered handler: ${handlerId}`,
            triggerType:  'cron',
            triggerConfig: { cron: { cronExpression: '0 0 * * *', timezone: 'Asia/Calcutta' } },
            handler:      handlerId,
            isEnabled:    false,
            retries:      0,
            timeoutMs:    300000
          });
        }
      } catch (err) {
        // Ignore duplicate key errors (E11000) — job already exists
        if (err.code !== 11000) {
          console.warn(`[JobRegistry] syncToDB error for '${handlerId}':`, err.message);
        }
      }
    }
  }
}

const registry = new JobRegistry();

module.exports = { registry, JobRegistry };
