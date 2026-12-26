const JobRun = require('../models/JobRun');

/**
 * Returns the next sequential run number for a given jobId.
 * @param {string} jobId
 * @returns {Promise<number>}
 */
async function getNextRunNumber(jobId) {
  const last = await JobRun.findOne({ jobId }).sort({ runNumber: -1 }).select('runNumber').lean();
  return last ? last.runNumber + 1 : 1;
}

module.exports = { getNextRunNumber };
