const { loadModel, loadAllowedModel } = require("../utils/modelLoader");
const { parse } = require("json2csv");
const csv = require("csvtojson");
const path = require("path");
const uuid = require("uuid");
const fs = require("fs");
const csvparser = require('csv-parser');
const countries = require("../models/countries");

// Helper to ensure upload directory exists
function ensureUploadDir(dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

// Helper to read CSV file and return data
function readCsvFile(filepath) {
  return new Promise((resolve, reject) => {
    const filedata = [];
    if (!filepath) return resolve([]);
    fs.createReadStream(filepath)
      .pipe(csvparser())
      .on("data", (row) => filedata.push(row))
      .on("end", () => resolve(filedata))
      .on("error", reject);
  });
}

const UPLOAD_EXT_BY_MIME = {
  'text/csv': 'csv',
  'application/csv': 'csv',
  'text/plain': 'csv',               // some browsers label .csv this way
  'application/octet-stream': 'bin', // unknown type: stored, never served as HTML
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

// Helper to validate and process file upload
async function processFileUpload(req) {
  if (!req.files || !req.files.file) {
    throw new Error("No files were uploaded.");
  }
  // Extension from a fixed allow-list, never from the client's MIME string
  // (e.g. "text/html" would have produced a .html file served from our origin).
  const ext = UPLOAD_EXT_BY_MIME[req.files.file.mimetype];
  if (!ext) {
    throw new Error("Unsupported file type.");
  }
  const filename = `${uuid.v1()}.${ext}`;
  const uploadDir = path.join(__dirname, "../uploads/");
  ensureUploadDir(uploadDir);
  const filePath = path.join(uploadDir, filename);
  await req.files.file.mv(filePath);
  return filePath;
}

// Helper to validate CSV data
function validateCsvData(csvresult) {
  if (!csvresult.length) {
    throw new Error("CSV file is empty or invalid");
  }
  return true;
}

// Helper to map file data for rules
function rulesArrayFile(filedata, model) {
  const map = {
    whitelistipaddress: "ipaddress",
    restrictipaddress: "ipaddress",
    restrictemail: "email",
    restrictmobilenumber: "mobileno",
    restrictdomain: "domain",
    restrictupi: "vpa",
    restrictcard: "cardnumber"
  };
  return filedata.map(row => ({ value: row[map[model]] })).filter(obj => obj.value);
}

// Helper to map BIN file data
function BinFileArray(filedata) {
  return filedata.map(row => ({
    country: row["country"],
    bin_from: row["from"],
    bin_to: row["to"],
    bank: row["bank"],
    type: row["type"],
    status: row["status"],
  }));
}

// Helper to get country code mapping
function getCountry(arr1, arr2) {
  return arr1.reduce((result, item) => {
    if (arr2[item.country]?.name === item.country) {
      item.country = arr2[item.country].code;
      result.push(item);
    }
    return result;
  }, []);
}

module.exports.upload = async function (req, res) {
  try {
    const filePath = await processFileUpload(req);
    const csvresult = await readCsvFile(filePath);
    validateCsvData(csvresult);

    const userResult = await BinFileArray(csvresult);
    if (!userResult.length) return res.send({ status: false });

    const model = require("../models/binsmapping");
    const result_response = Object.fromEntries(countries.map(c => [c.name, c]));
    const result = await getCountry(userResult, result_response);

    if (result.length) {
      const m = await model.insertMany(result);
      return res.send(m);
    }
    res.send({ status: false });
  } catch (e) {
    console.log("Upload error:", e);
    const statusCode = e.message === "No files were uploaded." ? 400 : 500;
    res.status(statusCode).send({ status: false, error: e.message });
  }
};

module.exports.uploadmultiplerule = async function (req, res) {
  try {
    const filePath = await processFileUpload(req);
    const csvresult = await readCsvFile(filePath);
    validateCsvData(csvresult);

    const userResult = await rulesArrayFile(csvresult, req.params.model);
    if (!userResult.length) return res.send({ status: false });

    const model = loadModel(req.params.model);
    await model.insertMany(userResult);
    res.send({ status: true });
  } catch (e) {
    console.log("UploadMultipleRule error:", e);
    const statusCode = e.message === "No files were uploaded." ? 400 : 500;
    res.status(statusCode).send({ status: false, error: e.message });
  }
};