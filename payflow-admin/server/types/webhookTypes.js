const WebhookTypes = Object.freeze({
	razwebhook: 'RAZORPAY_NONSEAMLESS',
	juspay: 'JUSPAY_NONSEAMLESS',
	epay: 'EPAY_NONSEAMLESS',
	urbanledgernsl: 'URBANLEDGER_NONSEAMLESS',
	urbanledgersl: 'URBANLEDGER_SEAMLESS',
	tap: 'TAP_NONSEAMLESS',
	ngenius: 'NGENIUS_NONSEAMLESS',
	paytabs: 'PAYTABS_NONSEAMLESS',
	knetotto: 'KNETOTTO_NONSEAMLESS', // Add this line
});

module.exports = WebhookTypes;
