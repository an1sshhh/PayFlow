let mongoose = require('mongoose');
const fs = require("fs");
const path = require('path');
const config  = require('../config.js');
const coupon_management = require("../models/coupons");
const cards = require("../models/cards");
const upis = require("../models/upi");
const banks = require("../models/banks");
const wallets = require("../models/wallets");
let bcrypt = require('bcryptjs');
const { logChange } = require("../utils/auditWrite");



module.exports.create = async function (req, res) { // NOSONAR
    let data = req.body;

    if(req.files){ // NOSONAR
        for await (let element of Object.keys(req.files)){ // NOSONAR
            if(element=="banner"){ // NOSONAR
                data.banner={}
                let logofile= await uploadfile(req.files[element])
                data.banner.data= fs.readFileSync(logofile)
                data.banner.contentType= req.files[element].mimetype
                console.log("contentType:",data.banner.contentType)

            }
    };
}
     
    console.log("data:::::ppppp",data.taget_audience)

   
    if (data) {
        if (data._id) {

            try{
                data.taget_audience=JSON.parse(data.taget_audience)
                data.rules=JSON.parse(data.rules)
                data.outcome=JSON.parse(data.outcome)

            }
            catch(e){
                console.log(e)
            }
    console.log("data:::::nnnn",data.taget_audience)



            const beforeCoupon = await coupon_management.findById(data._id).lean();
            let m = await coupon_management.findByIdAndUpdate(data._id, data, { new: true });
            if (m) {
                logChange({ req, action: "Update", fallbackName: "coupons", before: beforeCoupon || {}, after: m });
            }
            res.send(m)
        } else {

            try{
                data.taget_audience=JSON.parse(data.taget_audience)
                data.rules=JSON.parse(data.rules)
                data.outcome=JSON.parse(data.outcome)

            }
            catch(e){ //NOSONAR
                console.log(e)
            }

    console.log("data:::::nnnn",data.taget_audience)


            let m = await new coupon_management(data).save();
            logChange({ req, action: "Create", fallbackName: "coupons", before: {}, after: m });
            res.send(m)
        }
    } else {
        res.send({ status: false })
    }
};

function uploadfile(file){
    return new Promise((resolve,reject)=>{
        const filename=path.join(config.dirpath,"../"+file.name);
        file.mv(filename,function (err){
            if(err){
                console.log("----",err)
                resolve(null);
            }
            resolve(filename)
        });
    })
}


module.exports.fetchLogo = async function (req, res) {
    try {
        console.log("req.params.id",req.params.id)
        let coupndata = await coupon_management.findById(req.params.id, { banner: 1 });
        if (coupndata) {
            res.writeHead(200, { 'Content-Type': coupndata.banner.contentType });
            res.end(coupndata.banner.data, 'binary');
        } else {
            res.send('')
        }
    } catch (Err) { //NOSONAR
        res.send({
            status: false
        });
    }
};
