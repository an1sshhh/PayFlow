const mongoose = require("mongoose");
const createEmailLogSchema = require("./schemas/emailLogSchema");

const weeklyEmailLogSchema = createEmailLogSchema("weekly");

module.exports = mongoose.model("WeeklyEmailLog", weeklyEmailLogSchema);
