/**
 * Saved scheduler jobs can name a handler this server no longer has. They must be
 * skipped, not run: every run would be recorded as failed.
 */
process.env.AES_SECRET = process.env.AES_SECRET || 'unit-test-aes-secret';
const { registry } = require('../modules/scheduler/registry');
const { canRun } = require('../modules/scheduler/engine/ExecutionRunner');
const { SchedulerEngine } = require('../modules/scheduler/engine/SchedulerEngine');
const triggerRouter = require('../modules/scheduler/routes/trigger.routes');
const ScheduledJob = require('../modules/scheduler/models/ScheduledJob');
const JobRun = require('../modules/scheduler/models/JobRun');
const SchedulerConfig = require('../models/scheduler_configuration');
const { executeScheduler } = require('../controllers/scheduler_handlers.controller');

const REMOVED = ['enbd-report', 'ENBD_REPORT', 'enbd_report', 'ENBD_DAILY_REPORT', 'EOD_REPORT', 'ENBD_EOD',
  'PGP_DECRYPTION', 'pgp-decryption', 'TXN_NOTIFICATION'];
const AVAILABLE = ['STATUS_CHECK'];
const job = (handler) => ({
  jobId: `job-${handler}`, handler, isEnabled: true, triggerType: 'cron',
  triggerConfig: { cron: { cronExpression: '0 3 * * *' } },
});
const fakeRes = () => {
  const res = { status: vi.fn(() => res), json: vi.fn(() => res) };
  return res;
};

let engine;
beforeEach(() => {
  engine = new SchedulerEngine();
  vi.spyOn(ScheduledJob, 'updateOne').mockResolvedValue({});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  engine.stopAll();
  vi.restoreAllMocks();
});

describe('jobs of a removed handler', () => {
  it('only the available handlers are registered', () => {
    expect(registry.list().sort()).toEqual([...AVAILABLE].sort());
    expect(REMOVED.filter(canRun)).toEqual([]);
  });

  it('are skipped on boot while the others are scheduled', async () => {
    vi.spyOn(ScheduledJob, 'find').mockReturnValue({ lean: async () => [...REMOVED, ...AVAILABLE].map(job) });
    await engine.boot();
    expect([...engine._active.keys()]).toEqual(AVAILABLE.map((h) => `job-${h}`));
  });

  it.each(REMOVED)('%s cannot be triggered by hand', async (handler) => {
    vi.spyOn(ScheduledJob, 'findOne').mockReturnValue({ lean: async () => job(handler) });
    const created = vi.spyOn(JobRun, 'create').mockResolvedValue({});
    const route = triggerRouter.stack.find((layer) => layer.route?.path === '/:jobId').route;
    const res = fakeRes();
    await route.stack.at(-1).handle({ params: { jobId: 'job-1' }, body: {} }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(created).not.toHaveBeenCalled();
  });

  it.each(['ENBD_REPORT', 'EOD_REPORT', 'PGP_DECRYPTION', 'TXN_NOTIFICATION'])('a scheduler_configuration row with %s answers 400', async (handler) => {
    vi.spyOn(SchedulerConfig, 'findById').mockResolvedValue({ handler, enabled: true });
    const res = fakeRes();
    await executeScheduler({ params: { configId: 'c1' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
  });
});
