const mongoose = require('mongoose');
const configSettingsSchema = new mongoose.Schema({
	// Card_token_AES256_algo_key: { type: String,  maxlength: 100 },
	Card_token_AES256_algo_salt: { type: String, maxlength: 100 },
	card_token_cybs_AES256_algo_key: { type: String, maxlength: 100 },
	card_token_ni_AES256_algo_key: { type: String, maxlength: 100 },
	card_token_ni_AES256_algo_salt: { type: String, maxlength: 100 },
});

module.exports = mongoose.model('config_settings', configSettingsSchema);
