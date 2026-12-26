const mongoose = require("mongoose");
const { createEmailLogSchema } = require("./baseEmailLog");

const dailyEmailLogSchema = createEmailLogSchema("daily");

module.exports = mongoose.model("DailyEmailLog", dailyEmailLogSchema);
