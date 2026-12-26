
let mongoose = require('mongoose');
const smtp_config = require("../models/smtp_config");
const path = require("path");

module.exports.save_config = async function (req, res) {
    const smtp = await smtp_config.findOne();
    let result;
    let data = {
        Server: req.body.Server,
        PORT: req.body.PORT,
        User: req.body.User,
        Password: req.body.Password,
        from_email: req.body.from_email,
        Bcc: req.body.Bcc,
    }

    if (smtp) {
        result = await smtp_config.updateOne({ _id: smtp._id }, data);

    } else {
        result = await new smtp_config(data).save();
    }
    res.success(result);
};

