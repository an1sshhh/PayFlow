// sonarignore

const reseller = require("../models/reseller");
const banks = require("../models/banks");
const wallets = require("../models/wallets");

const RESELLER_PROJECTION = {
    mid: 1,
    rid: 1,
    name: 1,
    email: 1,
    website: 1,
    reseller_logo: 1,
    address: 1,
    contact: 1,
    password: 1,
    status: 1,
    services: 1,
    merchants: 1,
    payout_services: 1
};

async function getConfigData() {
    const [configData, payoutData] = await Promise.all([
        getConfig(),
        getPayoutConfig()
    ]);
    return { configData, payoutData };
}

module.exports.reseller_config = async function (req, res) {
    const { configData, payoutData } = await getConfigData();

    if (!req.params.id) {
        return res.send({ config: configData, payout_config: payoutData });
    }

    const resellerdata = await reseller.findById(req.params.id, RESELLER_PROJECTION);
    if (!resellerdata) {
        return res.send({});
    }

    resellerdata.services = resellerdata.services
        ? await updatedata(configData, resellerdata.services, resellerdata.services)
        : configData;
    resellerdata.payout_services = resellerdata.payout_services
        ? await updatedata(payoutData, resellerdata.payout_services, resellerdata.payout_services)
        : payoutData;

    res.send(resellerdata);
};

module.exports.getResellerList = async function (req, res) {
    try {
        const resellerList = await reseller.find({ status: "A" }, { _id: 1, name: 1 });
        res.success(resellerList);
    } catch (error) {
        res.error({ status: false, err: error.message });
    }
};

const CARD_CONFIG = {
    selected: true,
    percentfees: 1,
    fixedfees: 1,
    gst: 1
};

const UPI_BASE_CONFIG = {
    selected: true,
    fixedfees: 1,
    gst: 1,
    above: 1,
    abovecharge: 1,
    abovetype: 'percent',
    below: 1,
    belowcharge: 1,
    belowtype: 'percent'
};

function createBankMethod(element) {
    return {
        selected: true,
        name: element.name,
        mopcode: '',
        mopdesc: '',
        percentfees: 1,
        fixedfees: 1,
        gst: 1
    };
}

function createWalletMethod(element) {
    return {
        selected: true,
        name: element.name,
        mopcode: '',
        mopdesc: '',
        fixedfees: 1,
        gst: 1,
        above: 1,
        abovecharge: 1,
        abovetype: 'percent',
        below: 1,
        belowcharge: 1,
        belowtype: 'percent'
    };
}

function createPayoutWalletMethod(element) {
    return {
        selected: true,
        name: element.name,
        mopcode: '',
        mopdesc: ''
    };
}

function buildMethodsMap(details, methodBuilder) {
    const methods = {};
    details.forEach(element => {
        methods[element.code] = methodBuilder(element);
    });
    return methods;
}

async function getConfig() {
    const [bankdetails, walletsdetails] = await Promise.all([
        banks.find({ status: true }),
        wallets.find({ status: true })
    ]);

    return {
        creditcards: { ...CARD_CONFIG },
        debitcards: { ...CARD_CONFIG },
        upis: { ...UPI_BASE_CONFIG },
        banks: {
            selected: true,
            methods: buildMethodsMap(bankdetails, createBankMethod)
        },
        wallets: {
            selected: true,
            methods: buildMethodsMap(walletsdetails, createWalletMethod)
        }
    };
}

async function getPayoutConfig() {
    const walletsdetails = await wallets.find({ status: true });

    return {
        upis: { selected: true },
        banks: { selected: true },
        wallets: {
            selected: true,
            methods: buildMethodsMap(walletsdetails, createPayoutWalletMethod)
        }
    };
}

async function updatedata(configdata, dbdata, rundata) {
    if (!rundata || typeof rundata !== 'object') {
        return configdata;
    }
    for (const key of Object.keys(configdata)) {
        if (rundata.hasOwnProperty(key)) {
            if (typeof configdata[key] === 'object' && configdata[key] !== null && typeof rundata[key] === 'object' && rundata[key] !== null) {
                configdata[key] = await updatedata(configdata[key], dbdata, rundata[key]);
            } else {
                configdata[key] = rundata[key];
            }
        }
    }
    for (const key of Object.keys(rundata)) {
        if (!configdata.hasOwnProperty(key)) {
            configdata[key] = rundata[key];
        }
    }
    return configdata;
}