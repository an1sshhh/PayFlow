const mongoose = require("mongoose");
const { createEmailLogSchema } = require("./baseEmailLog");

const monthlyEmailLogSchema = createEmailLogSchema("monthly");

module.exports = mongoose.model("MonthlyEmailLog", monthlyEmailLogSchema);
