const mongoose = require("mongoose");
const { createEmailLogSchema } = require("./baseEmailLog");

const weeklyEmailLogSchema = createEmailLogSchema("weekly");

module.exports = mongoose.model("WeeklyEmailLog", weeklyEmailLogSchema);