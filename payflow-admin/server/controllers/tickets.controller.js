const { loadModel, loadAllowedModel } = require("../utils/modelLoader");


const fs = require('fs');
const path = require('path');

function getModel(modelName) {
    try {
        return loadModel(modelName);
    } catch {
        return null;
    }
}


module.exports.create = async function (req, res) {
    const model = getModel(req.params.model);
    if (!model || !req.body) return res.send({ status: false, error: 'Invalid model or body' });
    const formdata = { ...req.body };
    if (req.files) {
        await Promise.all(Object.keys(req.files).map(async key => {
            const fileData = await processFile(req.files[key]);
            if (fileData) formdata[key] = fileData;
        }));
    }
    try {
        let result;
        let isUpdate = !!formdata._id;
        if (isUpdate) {
            const oldDoc = await model.findById(formdata._id).lean();
            result = await model.findByIdAndUpdate(formdata._id, formdata, { new: true });
            if (result && typeof result.logs === "function") {
                result._original = oldDoc || {};
                result.newDocData = formdata;
            }
        } else {
            result = await new model(formdata).save();
            if (result && typeof result.logs === "function") {
                result._original = {};
                result.newDocData = result.toObject();
            }
        }

        if (result && typeof result.logs === "function") {
            result.logs({
                req,
                module_label: req.params.model,
                action: isUpdate ? "Update" : "Create",
                action_description: `${isUpdate ? "Updated" : "Created"} ${req.params.model}`,
                created_by_id: req.user && req.user.id,
                created_by_name: req.user && req.user.first_name,
                user_role: req.user && req.user.role,
            }).catch(err => console.error("Ticket audit log failed:", err.message));
        }

        res.send(result);
    } catch (err) {
        res.send({ status: false, error: err.message });
    }
};


module.exports.findByTicket = async function (req, res) {
    const model = getModel(req.body.model);
    if (!model) return res.send({ status: false, error: 'Invalid model' });
    try {
        const result = await model.find({ ticket_num: req.body.id }, req.body.fields);
        res.send(result);
    } catch (err) {
        res.send({ status: false, error: err.message });
    }
};


async function processFile(file) {
    const filePath = path.join(__dirname, '../', file.name);
    return new Promise((resolve) => {
        file.mv(filePath, err => {
            if (err) return resolve(null);
            fs.readFile(filePath, (readErr, data) => {
                if (readErr) return resolve(null);
                resolve({ data, contentType: file.mimetype });
            });
        });
    });
}