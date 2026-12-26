const mongoose = require('mongoose');
const acquirer = require("../models/acquirer");
const cards = require("../models/cards");
const upis = require("../models/upi");
const banks = require("../models/banks");
const wallets = require("../models/wallets");
const businesstypes = require("../models/businesstypes");
const integration_types = require("./integration");
const payoutintegration_types = require("./payoutintegrationconfig");
const config_data = require("../config.js");
const order_model = require("../models/order_model");
const axios = require('axios');

module.exports.getIntegrationPayoutTypes = async function (req, res) {
};

module.exports.qrpaymentupdate = async function (req, res) {
  try {
    const { amount, utr, upi, orderid, id } = req.body;
    const data = JSON.stringify({
      data: `INR ${amount}.00 is credited to A/C No.XX9150 on 14-JUL-22 23:46:46 - UPI/${utr}/From:${upi}/To:7900132773@paytm/${orderid} .Tot avbl bal-177,475.18 on 14-Jul-22 23:46:51. Warm Regards, YES Bank`
    });

    const config = {
      method: 'post',
      url: `${config_data.hosted_page_url}/core/payment/confirmation`,
      headers: { 'Content-Type': 'application/json' },
      data
    };

    const response = await axios(config);
    console.log(JSON.stringify(response.data), { _id: id }, { status: 'CAPTURED' });

    if (response.data && response.data.status) {
      await order_model.updateOne({ _id: id }, { status: 'CAPTURED' });
      res.send(true);
    } else {
      res.send(false);
    }
  } catch (error) {
    console.log(error);
    res.send(false);
  }
};

module.exports.getIntegrationTypes = async function (req, res) {
  if (req.params.type) {
    const intgr = integration_types.filter(d => d.location === req.params.type);
    res.send(intgr.length > 0 ? intgr[0] : {});
  } else {
    res.send(integration_types);
  }
};

module.exports.acquirer_config = async function (req, res) {
  console.log("acquirer_config :", req.params);
  if (!req.params.id) {
    const outdata = await getconfig();
    res.send({ config: outdata });
  } else {
    const acquirerdata = await acquirer.findById(req.params.id);
    if (acquirerdata) {
      console.log("acquirer_config acquirerdata :", acquirerdata);
      const outdata = await getconfig();
      console.log("acquirer_config outdata :", outdata);
      if (acquirerdata.services) {
        acquirerdata.services = await updatedata(outdata, acquirerdata.services, acquirerdata.services);
      }
      console.log("acquirer_config acquirerdata services:", acquirerdata.services?.banks?.methods);
      res.send(acquirerdata);
    } else {
      res.send({});
    }
  }
};



async function updatedata(configdata, dbdata, rundata) {
    if (!rundata || typeof rundata !== 'object') {
        return configdata;
    }

    for (const key of Object.keys(configdata)) {
        if (rundata.hasOwnProperty(key)) {
            if (typeof configdata[key] === 'object' && configdata[key] !== null && typeof rundata[key] === 'object' && rundata[key] !== null) {
                // Recursively merge objects
                configdata[key] = await updatedata(configdata[key], dbdata, rundata[key]);
            } else {
                // Update primitive values
                configdata[key] = rundata[key];
            }
        }
    }

    // Add any additional properties from rundata that don't exist in configdata
    for (const key of Object.keys(rundata)) {
        if (!configdata.hasOwnProperty(key)) {
            configdata[key] = rundata[key];
        }
    }

    return configdata;
}

async function getconfig() {
  const outdata = {
    creditcards: { selected: true, methods: {} },
    debitcards: { selected: true, methods: {} },
    upis: { selected: true, methods: {} },
    banks: { selected: true, methods: {} },
    wallets: { selected: true, methods: {} },
  };

  const [carddetails, upisdetails, bankdetails, walletsdetails, businesstypesdetails] = await Promise.all([
    cards.find({ status: true }),
    upis.find({ status: true }),
    banks.find({ status: true }),
    wallets.find({ status: true }),
    businesstypes.find({ status: true })
  ]);

  for (const element of carddetails) {
    const method = {
      selected: true,
      name: element.name,
      type: element.type,
      id: element._id,
      fixedfees: 0,
      gst: 0,
      businesstypes: {}
    };
    if (element.type === "CC") {
      outdata.creditcards.methods[element.code] = method;
    }
    if (element.type === "DC") {
      outdata.debitcards.methods[element.code] = method;
    }
  }

  for (const element of upisdetails) {
    outdata.upis.methods[element.code] = {
      selected: true,
      name: element.name,
      fixedfees: 0,
      gst: 0,
      above: 1,
      abovecharge: 1,
      abovetype: 'percent',
      below: 1,
      belowcharge: 0,
      belowtype: 'percent'
    };
  }

  for (const element of bankdetails) {
    const method = {
      selected: true,
      name: element.name,
      fixedfees: 0,
      gst: 0,
      businesstypes: {}
    };
    for (const btelement of businesstypesdetails) {
      method.businesstypes[btelement.code] = { name: btelement.name, value: 0, type: 'percent' };
    }
    outdata.banks.methods[element.code] = method;
  }

  for (const element of walletsdetails) {
    outdata.wallets.methods[element.code] = {
      selected: true,
      name: element.name,
      fixedfees: 0,
      gst: 0,
      above: 1,
      abovecharge: 1,
      abovetype: 'percent',
      below: 1,
      belowcharge: 0,
      belowtype: 'percent'
    };
  }

  return outdata;
}
