const acquirer_model = require('../../database/models/acquirer');
const exchange_rates = require('../../database/models/exchange_rates');
const merchant_model = require('../../database/models/merchant');

module.exports.calculateMerchant_tdr = async (order_data) => { //NOSONAR
	if (order_data) {
		//Merchant Calcuations

		const merchant_data = await merchant_model.findById(order_data.merchant.id, { services: 1 });
		if (merchant_data) {
			let fees_details = { percent_fees: 0, fixed_fees: 0, total_tdr: 0, tax: 0 };
			try {
				if (order_data.payment_method_details?.type) {
					//if payment type exist

					let type = order_data.payment_method_details.type;
					if (type == 'UPI') {
						fees_details = checkUPITdr(merchant_data.services?.upis ?? {}, order_data.amount, fees_details);
					} else if (type == 'WL') {
						fees_details = checkWalletTdr(
							merchant_data.services?.wallets ?? {},
							order_data.amount,
							fees_details,
							order_data.payment_method_details
						);
					} else if (type == 'NETBANKING') {
						fees_details = checkNBTdr(
							merchant_data.services?.banks ?? {},
							order_data.amount,
							fees_details,
							order_data.payment_method_details
						);
					} else if (type == 'CARD') {
						fees_details = checkCardTdr(
							merchant_data.services ? merchant_data.services : {},
							order_data.amount,
							fees_details
						);
					}
				} else {
					//if payment type not exist checking for all

					let arr_fee_details = [];
					arr_fee_details.push(checkUPITdr(merchant_data.services?.upis ?? {}, order_data.amount, fees_details));
					arr_fee_details.push(checkWalletTdr(merchant_data.services?.wallets ?? {}, order_data.amount, fees_details));
					arr_fee_details.push(checkNBTdr(merchant_data.services?.banks ?? {}, order_data.amount, fees_details));
					arr_fee_details.push(
						checkCardTdr(merchant_data.services ? merchant_data.services : {}, order_data.amount, fees_details)
					);
					fees_details = getMax(arr_fee_details, 'total_tdr'); // get hightst value
				}
				return fees_details;
			} catch (e) {
				console.log('calculateMerchant_tdr_Calculation_Error ', e);
				return {};
			}
		} else {
			return {};
		}
	} else {
		return {};
	}
};
function checkUPITdr(fees_info, ord_amount, fees_details) {
	return calculateFees(ord_amount / 100, fees_info, fees_details);
}
function checkWalletTdr(arr_fees_info, ord_amount, fees_details, payment_method_details) {
	let final_fee = [];
	let maxTDRvalue = null;
	if (payment_method_details?.provider && arr_fees_info.methods?.[payment_method_details.provider]) {
		return calculateFees(ord_amount / 100, arr_fees_info.methods[payment_method_details.provider], fees_details);
	} else {
		if (arr_fees_info.methods) {
			for (const wallets in arr_fees_info.methods) {
				final_fee.push(calculateFees(ord_amount / 100, arr_fees_info.methods[wallets], fees_details));
			}
		}
		maxTDRvalue = getMax(final_fee, 'total_tdr'); // get hightst value
	}
	return maxTDRvalue;
}
function checkNBTdr(arr_fees_info, order, fees_details, payment_method_details) {
	let final_fee = [];
	let maxTDRvalue = null;
	if (arr_fees_info.methods?.[payment_method_details?.bank_code]) {
		maxTDRvalue = calculateFees(order / 100, arr_fees_info.methods[payment_method_details.bank_code], fees_details);
	} else {
		if (arr_fees_info.methods) {
			for (const banks in arr_fees_info.methods) {
				final_fee.push(calculateFees(order / 100, arr_fees_info.methods[banks], fees_details));
			}
		}
		maxTDRvalue = getMax(final_fee, 'total_tdr'); // get hightst value
	}

	return maxTDRvalue;
}
function checkCardTdr(arr_fees_info, order, fees_details) {
	let final_fee = [];
	if (arr_fees_info.creditcards?.methods) {
		for (const creditcards in arr_fees_info.creditcards.methods) {
			final_fee.push(calculateFees(order.amount / 100, arr_fees_info.creditcards.methods[creditcards], fees_details));
		}
	}
	if (arr_fees_info.debitcards?.methods) {
		for (const debitcards in arr_fees_info.debitcards.methods) {
			final_fee.push(calculateFees(order.amount / 100, arr_fees_info.debitcards.methods[debitcards], fees_details));
		}
	}

	let maxTDRvalue = getMax(final_fee, 'total_tdr'); // get hightst value

	return maxTDRvalue;
}

function calculateFees(amount, fees_info, fees_details) { //NOSONAR
	if (!fees_info.percentfees) {
		if (amount > Number.parseFloat(fees_info.above)) {
			if (fees_info.abovetype == 'percent') {
				fees_details.percent_fees =
					fees_details.percent_fees < (amount * fees_info.abovecharge) / 100
						? (amount * fees_info.abovecharge) / 100
						: fees_details.percent_fees;
			} else {
				fees_details.percent_fees =
					fees_details.percent_fees < fees_info.abovecharge ? fees_info.abovecharge : fees_details.percent_fees;
			}
		} else {
			if (fees_info.belowtype == 'percent') { //NOSONAR
				fees_details.percent_fees =
					fees_details.percent_fees < (amount * fees_info.belowcharge) / 100
						? (amount * fees_info.belowcharge) / 100
						: fees_details.percent_fees;
			} else {
				fees_details.percent_fees =
					fees_details.percent_fees < fees_info.belowcharge ? fees_info.belowcharge : fees_details.percent_fees;
			}
		}
		fees_details.fixed_fees =
			fees_details.fixed_fees < Number.parseFloat(fees_info.fixedfees)
				? Number.parseFloat(fees_info.fixedfees)
				: fees_details.fixed_fees;
		fees_details.total_tdr = fees_details.percent_fees + fees_details.fixed_fees;
		fees_details.tax =
			fees_details.tax < (fees_details.total_tdr * fees_info.gst) / 100
				? (fees_details.total_tdr * fees_info.gst) / 100
				: fees_details.tax;
	} else {
		fees_details.percent_fees = (amount * fees_info.percentfees) / 100;
		fees_details.fixed_fees = fees_info.fixedfees ? Number.parseFloat(fees_info.fixedfees) : 0;
		fees_details.total_tdr = fees_details.percent_fees + fees_details.fixed_fees;
		fees_details.tax = (fees_details.total_tdr * fees_info.gst) / 100;
	}

	return fees_details;
}
function getMax(arr, prop) {
	let max;
	for (const item of arr) {
		if (item) {
			if (max == null || max == undefined || parseInt(item[prop]) > parseInt(max[prop])) max = item;
		}
	}
	return max;
}

module.exports.calculateMerchant_surcharge = async (order_data, merchant_info) => {
	if (order_data) {
		let surcharge_fee_details;
		try {
			surcharge_fee_details = await checkSurcharge(order_data, merchant_info);
			return surcharge_fee_details;
		} catch (e) {
			console.log('Calculation Error ', e);
			return {};
		}
	}
};

async function checkSurcharge(order, merchant_info) {
	try {
		let fees_details = { percent_amount: 0, fixed_amount: 0, old_amount: 0 };

		let old_amount;
		if (
			merchant_info.surcharge_percentfees &&
			merchant_info.surcharge_percentfees != 0 &&
			merchant_info.surcharge_fixedfees == 0
		) {
			fees_details.old_amount = order.amount;
			fees_details.percent_amount = (order.amount * Number(merchant_info.surcharge_percentfees)) / 100;
			order.amount += (order.amount * Number(merchant_info.surcharge_percentfees)) / 100;
			order.surcharge_details = fees_details;
		} else if (
			merchant_info.surcharge_fixedfees &&
			merchant_info.surcharge_fixedfees != 0 &&
			merchant_info.surcharge_percentfees == 0
		) {
			fees_details.old_amount = order.amount;
			fees_details.fixed_amount = Number(merchant_info.surcharge_fixedfees * 100);
			order.amount += Number(merchant_info.surcharge_fixedfees * 100);
			order.surcharge_details = fees_details;
		} else if (
			merchant_info.surcharge_percentfees &&
			merchant_info.surcharge_percentfees != 0 &&
			merchant_info.surcharge_fixedfees &&
			merchant_info.surcharge_fixedfees != 0
		) {
			fees_details.percent_amount = (order.amount * Number(merchant_info.surcharge_percentfees)) / 100;
			fees_details.fixed_amount = Number(merchant_info.surcharge_fixedfees * 100);
			fees_details.old_amount = order.amount;

			old_amount =
				(order.amount * Number(merchant_info.surcharge_percentfees)) / 100 +
				Number(merchant_info.surcharge_fixedfees * 100);
			order.amount += old_amount;
			order.surcharge_details = fees_details;
		}
		return order;
	} catch (Err) {
		console.log('Error in checkSurcharge: ', Err);
		return '';
	}
}

module.exports.calculateAcquirer_tdr = async (order_data) => { //NOSONAR
	if (order_data) {
		//Merchant Calcuations
		const acquirer_data = await acquirer_model.findById(order_data.acquirer_id, { services: 1 });
		if (acquirer_data) {
			let fees_details = { percent_fees: 0, fixed_fees: 0, total_tdr: 0, tax: 0 };
			try {
				if (order_data.payment_method_details?.type) {
					//if payment type exist
					let type = order_data.payment_method_details.type;
					if (type == 'UPI') {
						fees_details = checkUPITdr(acquirer_data.services?.upis ?? {}, order_data.amount, fees_details);
					} else if (type == 'WL') {
						fees_details = checkWalletTdr(
							acquirer_data.services?.wallets ?? {},
							order_data.amount,
							fees_details,
							order_data.payment_method_details
						);
					} else if (type == 'NETBANKING') {
						fees_details = checkNBTdr(
							acquirer_data.services?.banks ?? {},
							order_data.amount,
							fees_details,
							order_data.payment_method_details
						);
					} else if (type == 'CARD') {
						fees_details = checkCardTdr(
							acquirer_data.services ? acquirer_data.services : {},
							order_data.amount,
							fees_details
						);
					}
				} else {
					//if payment type not exist checking for all
					let arr_fee_details = [];
					arr_fee_details.push(checkUPITdr(acquirer_data.services?.upis ?? {}, order_data.amount, fees_details));
					arr_fee_details.push(checkWalletTdr(acquirer_data.services?.wallets ?? {}, order_data.amount, fees_details));
					arr_fee_details.push(checkNBTdr(acquirer_data.services?.banks ?? {}, order_data.amount, fees_details));
					arr_fee_details.push(
						checkCardTdr(acquirer_data.services ? acquirer_data.services : {}, order_data.amount, fees_details)
					);
					fees_details = getMax(arr_fee_details, 'total_tdr'); // get hightst value
				}
				return fees_details;
			} catch (e) {
				console.log('Acquirer Calculation Error ', e);
				return {};
			}
		} else {
			return {};
		}
	} else {
		return {};
	}
};

module.exports.settlementAmount = async (order_data, fees_details) => { //NOSONAR
	let settlementData = { settlement_amount: 0, settlement_currency: '', net_amount: 0 };

	if (order_data) {
		const merchant_data = await merchant_model.findById(order_data.merchant.id, { settelement_currency: 1 });
		if (merchant_data) {
			try {
				let tdr = 0;
				if (fees_details) {
					tdr = !isNaN(fees_details.total_tdr) ? Number(fees_details.total_tdr) : 0;
				}
				let tax = 0;
				if (fees_details) {
					tax = !isNaN(fees_details.tax) ? Number(fees_details.tax) : 0;
				}

				const settlement_amount = Number(order_data.amount / 100 - tdr - tax).toFixed(2);

				let exchange_rate;

				//if the settlement currency and target currency are same then no need to take exchange rate
				if (order_data.curr_code == merchant_data.settelement_currency) {
					exchange_rate = 1;
				} else {
					// find exchange rate for the settlement currency
					let exchange_rate_detail = await exchange_rates.findOne({
						base_currency: order_data.curr_code,
						target_currency: merchant_data.settelement_currency ? merchant_data.settelement_currency : 'INR',
					});
					if (exchange_rate_detail == null) {
						exchange_rate_detail = { sell_rate: 1 };
					}
					exchange_rate = Number(exchange_rate_detail.sell_rate);
				}

				const net_amount = settlement_amount * exchange_rate;
				settlementData.settlement_amount = settlement_amount;
				settlementData.settlement_currency =
					merchant_data.settelement_currency && merchant_data.settelement_currency != undefined
						? merchant_data.settelement_currency
						: 'INR';
				settlementData.net_amount = net_amount;

				return settlementData;
			} catch (e) {
				console.log('settlementAmount Error ', e);
				return {};
			}
		} else {
			return {};
		}
	} else {
		return {};
	}
};
