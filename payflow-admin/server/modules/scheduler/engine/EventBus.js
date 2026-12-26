const EventEmitter = require('events');

/**
 * Singleton EventBus — used by SchedulerEngine for 'event' trigger type
 * and by job handlers to emit named events.
 */
const eventBus = new EventEmitter();
eventBus.setMaxListeners(50); // accommodate many event-triggered jobs

module.exports = { eventBus };
