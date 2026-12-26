const mongoose = require("mongoose");
const createEmailLogSchema = require("./schemas/emailLogSchema");

const dailyEmailLogSchema = createEmailLogSchema("daily");

module.exports = mongoose.model("DailyEmailLog", dailyEmailLogSchema);
