let mongoose = require('mongoose');
let supplierResponseSchema = new mongoose.Schema({
	name: String,
	desc: String,
});
module.exports = new mongoose.model('order_supplier_response', supplierResponseSchema);
