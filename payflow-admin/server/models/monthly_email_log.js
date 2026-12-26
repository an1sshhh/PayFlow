const mongoose = require("mongoose");
const createEmailLogSchema = require("./schemas/emailLogSchema");

const monthlyEmailLogSchema = createEmailLogSchema("monthly");

module.exports = mongoose.model("MonthlyEmailLog", monthlyEmailLogSchema);
