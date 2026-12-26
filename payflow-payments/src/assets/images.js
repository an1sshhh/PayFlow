const fs = require('fs');
const path = require('path');

module.exports.readimage = async (req, res) => {
	try {
		let imageName = req.params.name;
		const filePath = path.join(__dirname, '../../../uploads/');
		const img = fs.readFileSync(filePath + imageName);
		res.writeHead(200, { 'Content-Type': minetype(req.params.name) });
		res.end(img, 'binary');
	} catch (Err) {
		console.log(Err);
		res.send({
			status: false,
		});
	}
};
function minetype(name) {
	const mimeTypes = {
		gif: 'image/gif',
		peg: 'image/jpeg',
		png: 'image/png',
		jpg: 'image/jpg',
		mov: 'video/quicktime ',
		mp4: 'video/mp4',
		flv: 'video/x-flv',
		pdf: 'application/pdf',
		doc: 'application/vnd.ms-xpsdocument',
		docx: 'application/vnd.ms-xpsdocument',
		xls: 'application/vnd.ms-excel',
		csv: 'text/csv',
		css: 'text/css',
		svg: 'image/svg+xml',
		map: 'text/map',
		'.js': 'application/javascript',
		js: 'application/javascript',
	};

	const extension = name.substring(name.length - 3, name.length).toLowerCase();
	return mimeTypes[extension];
}
